import { gauss, hash } from './rng'
import { Agent, DS, DT, EV_STRIDE, Fix, SimParams, isExposed } from './types'

/** Chance that someone outside a car is seriously hurt, by impact speed in m/s.
 *  Logistic through Tefft (2013): 10% at 16 mph, 50% at 31 mph, 90% at 46 mph. */
export const harmAt = (v: number) => 1 / (1 + Math.exp(-0.1465 * (v * 2.23694 - 31)))

const LOOK = 2.8 // seconds ahead that people notice trouble

interface Cross { s: number; fix: number; v: number }

export interface Luck {
  /** Seconds early or late, pace multiplier, sideways drift in metres, reaction time. */
  shift: number; pace: number; side: number; react: number
  /** Moment of inattention: from program time `la` for `ll` seconds. ll = 0 means none. */
  la: number; ll: number; atBrake: boolean
  brake: number
}

export interface Trace { t0: number; steps: number; /** x,y,h,state per agent per step. state 0 absent, 1 moving, 2 distracted, 3 braking hard, 4 crashed */ data: Float32Array }

export class Sim {
  readonly n: number
  readonly tEnd: number
  private pairs: Int32Array[] = []
  /** Where on my own path each of those stops mattering. */
  private ends: Float32Array[] = []
  private last!: Float64Array
  /** Pairs whose recorded tracks already overlap. Measurement error, so never counted. */
  readonly excluded = new Set<number>()
  private cross: Cross[][]
  private zones: Fix[]
  private fixes: Fix[]
  private luck: Luck[]
  private st: Float64Array[]
  private armed: Uint8Array
  /** Stretch of each path that was really filmed. Beyond it, positions are guesses, so contacts there do not count. */
  private from!: Float64Array; private to!: Float64Array
  /** Who has to enter the scene before me, and how long before, so queues keep their order. */
  private after!: { j: number; gap: number }[][]
  private cosP!: Float32Array[]; private sinP!: Float32Array[]
  private nearBy!: Int32Array[]; private nearN!: Int32Array
  private L: Float64Array; private W: Float64Array
  readonly kinds: string[]

  constructor(readonly agents: Agent[], fixes: Fix[], readonly params: SimParams, excluded?: number[], like?: Sim) {
    const n = (this.n = agents.length)
    this.fixes = fixes
    this.kinds = agents.map(a => a.cls)
    this.tEnd = agents.reduce((m, a) => Math.max(m, a.t0 + a.s.length * DT), 0)
    this.L = Float64Array.from(agents, a => a.L); this.W = Float64Array.from(agents, a => a.W)
    this.st = Array.from({ length: 15 }, () => new Float64Array(n))
    this.armed = new Uint8Array(n * n)
    this.luck = agents.map(() => ({ shift: 0, pace: 1, side: 0, react: 1, la: 0, ll: 0, atBrake: false, brake: 6 }))
    this.zones = fixes.filter(f => f.kind === 'sight')
    this.cross = agents.map(a => this.crossings(a, fixes))
    if (like) { // same people on a changed road: everything about the paths carries over
      const { from, to, cosP, sinP, pairs, ends, last, after, nearBy, nearN } = like
      Object.assign(this, { from, to, cosP, sinP, pairs, ends, last, after, nearBy, nearN })
      for (const k of like.excluded) this.excluded.add(k)
      return
    }
    const at0 = (a: Agent, t: number) => a.s[Math.min(a.s.length - 1, Math.max(0, Math.round((t - a.t0) / DT)))]
    this.from = Float64Array.from(agents, a => at0(a, a.seen0) - 2)
    this.to = Float64Array.from(agents, a => at0(a, a.seen1) + 3)
    this.cosP = agents.map(a => a.ph.map(Math.cos)); this.sinP = agents.map(a => a.ph.map(Math.sin))
    this.buildPairs()
    this.after = agents.map((_, i) => this.queueBefore(i))
    this.last = new Float64Array(n)
    this.nearBy = this.pairs.map(l => new Int32Array(l.length)); this.nearN = new Int32Array(n)
    if (excluded) { for (const k of excluded) this.excluded.add(k); this.prune() }
    else this.findOverlaps()
  }

  private crossings(a: Agent, fixes: Fix[]): Cross[] {
    if (a.cls === 'person') return []
    const out: Cross[] = []
    fixes.forEach((f, fi) => {
      if (f.kind === 'sight') return
      const ux = Math.cos(f.angle), uy = Math.sin(f.angle)
      let prev = 0
      for (let i = 0; i < a.px.length; i++) {
        const dx = a.px[i] - f.x, dy = a.py[i] - f.y
        const across = -dx * uy + dy * ux, along = dx * ux + dy * uy
        if (i && prev * across <= 0 && Math.abs(along) < f.size / 2 + a.W / 2 && Math.abs(across - prev) < 2) {
          const v = f.kind === 'breaker' ? (a.cls === 'bus' || a.cls === 'truck' ? 2.8 : 3.3) : f.kind === 'stop' ? 0 : 99
          out.push({ s: i * DS, fix: fi, v })
          break
        }
        prev = across
      }
    })
    return out.sort((p, q) => p.s - q.s)
  }

  private buildPairs() {
    const { agents, n } = this
    const box = agents.map(a => {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9
      for (let i = 0; i < a.px.length; i += 4) { x0 = Math.min(x0, a.px[i]); x1 = Math.max(x1, a.px[i]); y0 = Math.min(y0, a.py[i]); y1 = Math.max(y1, a.py[i]) }
      return [x0, x1, y0, y1]
    })
    const lists: number[][] = agents.map(() => []), ends: number[][] = agents.map(() => [])
    // First and last moment each path point was occupied.
    const when = agents.map(a => {
      const m = a.px.length, first = new Float32Array(m).fill(1e9), last = new Float32Array(m).fill(-1e9)
      let c = 0
      for (let i = 0; i < a.s.length; i++) {
        const q = Math.min(m - 1, Math.round(a.s[i] / DS)), t = a.t0 + i * DT
        for (; c <= q; c++) { first[c] = t; last[c] = t }
        last[q] = t
      }
      for (; c < m; c++) first[c] = last[c] = a.t0 + a.s.length * DT
      return [first, last]
    })
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = agents[i], b = agents[j]
      if (a.cls === 'person' && b.cls === 'person') continue
      const ea = a.t0 + a.s.length * DT, eb = b.t0 + b.s.length * DT
      if (a.t0 > eb + 5 || b.t0 > ea + 5) continue
      const r = (a.L + b.L) / 2 + 2, A = box[i], B = box[j]
      if (A[0] > B[1] + r || B[0] > A[1] + r || A[2] > B[3] + r || B[2] > A[3] + r) continue
      // Close in space, and at that place within a few seconds of each other. Remember up to where that lasts.
      const ti = when[i], tj = when[j]
      let li = -1, lj = -1
      for (let p = 0; p < a.px.length; p += 6) for (let q = 0; q < b.px.length; q += 6) {
        const dx = a.px[p] - b.px[q], dy = a.py[p] - b.py[q]
        if (dx * dx + dy * dy > r * r) continue
        if (ti[0][p] > tj[1][q] + 6 || tj[0][q] > ti[1][p] + 6) continue
        if (p > li) li = p
        if (q > lj) lj = q
      }
      if (li >= 0) { lists[i].push(j); lists[j].push(i); ends[i].push((li + 8) * DS + r); ends[j].push((lj + 8) * DS + r) }
    }
    this.pairs = lists.map(l => Int32Array.from(l))
    this.ends = ends.map(l => Float32Array.from(l))
  }

  /** Drops excluded pairs from the lists, so they cost nothing. */
  private prune() {
    const ok = (i: number, j: number) => !this.excluded.has(i < j ? i * this.n + j : j * this.n + i)
    this.ends = this.ends.map((l, i) => l.filter((_, m) => ok(i, this.pairs[i][m])))
    this.pairs = this.pairs.map((l, i) => l.filter(j => ok(i, j)))
    this.last.set(this.ends.map(l => l.reduce((a, b) => Math.max(a, b), 0)))
  }

  private queueBefore(i: number) {
    const a = this.agents[i], out: { j: number; gap: number }[] = []
    for (const j of this.pairs[i]) {
      const b = this.agents[j], gap = a.t0 - b.t0
      if (a.cls === 'person' || b.cls === 'person' || gap < 0 || gap > 8) continue
      const p = at(b, a.t0), dx = p[0] - a.px[0], dy = p[1] - a.py[0], c = this.cosP[i][0], s = this.sinP[i][0]
      const ahead = dx * c + dy * s
      if (ahead > 0 && ahead < 40 && Math.abs(-dx * s + dy * c) < 2.2 && Math.cos(p[2] - a.ph[0]) > 0.7) out.push({ j, gap: gap * 0.7 })
    }
    return out
  }

  private findOverlaps() {
    // Replay exactly what was filmed. Nobody crashed, so any contact here is a tracking error.
    const ghosts = this.pairs
    for (let i = 0; i < this.n; i++) for (const j of ghosts[i]) {
      if (j < i) continue
      const a = this.agents[i], b = this.agents[j]
      const t0 = Math.max(a.seen0, b.seen0) - 0.3, t1 = Math.min(a.seen1, b.seen1) + 0.3
      for (let t = t0; t < t1; t += DT) {
        const p = at(a, t), q = at(b, t)
        // Side by side in neighbouring lanes, or nose to tail in a queue, the gap is smaller than the error in measuring it.
        // The same goes for walkers and cyclists in one group.
        const m = isExposed(a.cls) && isExposed(b.cls) ? 0.7 : Math.abs(Math.cos(p[2] - q[2])) > 0.85 && a.cls !== 'person' && b.cls !== 'person' ? 0.6 : 0
        if (hit(p[0], p[1], p[2], a.L + m, a.W + m, q[0], q[1], q[2], b.L + m, b.W + m)) { this.excluded.add(i * this.n + j); break }
      }
    }
    // Then let everyone also react, still with nothing changed. This must be crash free as well.
    this.prune()
    for (let k = 0; k < 8; k++) {
      const ev = this.run(0, true)
      if (!ev.length) break
      for (let e = 0; e < ev.length; e += EV_STRIDE) this.excluded.add(ev[e + 2] * this.n + ev[e + 3])
      this.prune()
    }
  }

  /** The small ways in which one replay differs from what was filmed. */
  draw(run: number, i: number, still = false, out: Luck = this.luck[i]): Luck {
    const a = this.agents[i], id = a.id, c = still ? 0 : this.params.care
    const ped = a.cls === 'person'
    out.shift = clamp(gauss(run, id, 1), 2.5) * (ped ? 0.7 : 0.45) * c
    out.pace = 1 + clamp(gauss(run, id, 2), 2.5) * (ped ? 0.1 : 0.07) * c
    out.side = clamp(gauss(run, id, 3), 2.5) * (ped ? 0.25 : 0.18) * c
    out.react = still ? 0.6 : Math.exp(Math.log(1.2) + 0.28 * clamp(gauss(run, id, 4), 3)) * (0.7 + 0.3 * c)
    out.brake = clampTo((a.cls === 'person' ? 3 : a.cls === 'bicycle' ? 4 : a.cls === 'bus' || a.cls === 'truck' ? 5 : 6.3) + gauss(run, id, 5) * 0.7, 2, 8)
    out.ll = 0; out.la = 0; out.atBrake = false
    if (hash(run, id, 6) < 0.3 * c) {
      out.ll = clampTo(0.85 * Math.exp(0.55 * gauss(run, id, 7)) * Math.sqrt(c), 0.2, 3.2)
      const r = hash(run, id, 8)
      if (a.brakes.length && hash(run, id, 9) < 0.6) {
        out.la = a.brakes[(r * a.brakes.length) | 0] * DT; out.atBrake = true
      } else out.la = r * a.s.length * DT
    }
    return out
  }

  /** Everyone queues up in the order they were filmed. */
  private clear(i: number, t: number, ON: Float64Array, IN: Float64Array): boolean {
    for (const q of this.after[i]) if (ON[q.j] === 0 || (ON[q.j] === 1 && t - IN[q.j] < q.gap)) return false
    return true
  }

  /** Plays one alternative version of the clip. Returns flat events, see EV. */
  run(run: number, still = false, trace?: { out?: Trace }, tweak?: (i: number, l: Luck) => void): number[] {
    const { n, agents, st, armed, luck, params, nearBy, nearN, from, to } = this
    const [S, V, U, X, Y, H, HZ, ON, AGE, STOP, NR, HELD, CH, SH, IN] = st
    const live: number[] = []
    armed.fill(0)
    const events: number[] = []
    for (let i = 0; i < n; i++) {
      const l = this.draw(run, i, still)
      tweak?.(i, l)
      S[i] = 0; U[i] = 0; HZ[i] = 0; ON[i] = 0; AGE[i] = 0; STOP[i] = 0; NR[i] = 0; HELD[i] = 0; V[i] = agents[i].v[0]
    }
    const tStart = -3, steps = Math.ceil((this.tEnd + 6 - tStart) / DT)
    let tr: Trace | undefined
    if (trace) tr = trace.out = { t0: tStart, steps, data: new Float32Array(steps * n * 4) }
    let left = n
    // People who never come near anyone cannot crash, so they only take part when the replay is being watched.
    if (!tr) for (let i = 0; i < n; i++) if (!this.pairs[i].length) { ON[i] = 2; left-- }
    for (let k = 0; k < steps && left > 0; k++) {
      const t = tStart + k * DT
      // Enter, and place everyone.
      if (!tr && !live.length && k) { // empty road: skip to the next arrival
        let next = 1e9
        for (let i = 0; i < n; i++) if (ON[i] === 0) next = Math.min(next, agents[i].t0 + luck[i].shift)
        const skip = Math.floor((next - t) / DT) - 1
        if (skip > 0) { k += skip; continue }
      }
      live.length = 0
      for (let i = 0; i < n; i++) {
        if (ON[i] > 1) continue
        if (ON[i] === 0 && t >= agents[i].t0 + luck[i].shift && this.clear(i, t, ON, IN)) {
          IN[i] = t; ON[i] = 1; V[i] = agents[i].v[0] * luck[i].pace }
        if (ON[i] !== 1) continue
        const a = agents[i], q = Math.min(a.px.length - 1.001, S[i] / DS), c = q | 0, f = q - c
        H[i] = a.ph[c]
        const w = luck[i].side, ch = (CH[i] = this.cosP[i][c]), sh = (SH[i] = this.sinP[i][c])
        X[i] = a.px[c] + f * (a.px[c + 1] - a.px[c]) - sh * w
        Y[i] = a.py[c] + f * (a.py[c + 1] - a.py[c]) + ch * w
        live.push(i)
      }
      // Twice a second, note who is close enough to matter.
      if (k % 5 === 0) for (const i of live) {
        const list = this.pairs[i], end = this.ends[i], near = nearBy[i]
        let c = 0
        for (let m = 0; m < list.length; m++) {
          if (S[i] > end[m]) continue
          const j = list[m]
          if (ON[j] !== 1 && ON[j] !== 3 && !(ON[j] === 0 && t + 0.6 >= agents[j].t0 + luck[j].shift)) continue
          if (ON[j] === 0) { near[c++] = j; continue }
          const dx = X[j] - X[i], dy = Y[j] - Y[i], ax = dx * CH[i] + dy * SH[i]
          // Well behind me is their business. Ahead, traffic going my way closes in slower than traffic coming at me.
          if (ax < -(this.L[i] + this.L[j]) / 2 - 4 - V[j] * 0.7) continue
          const reach = (V[i] + (CH[i] * CH[j] + SH[i] * SH[j] > 0.7 ? 0 : V[j]) + 3) * 3 + 14
          if (dx * dx + dy * dy < reach * reach) near[c++] = j
        }
        nearN[i] = c
      }
      // Contacts.
      for (const i of live) {
        if (ON[i] !== 1) continue
        const list = nearBy[i]
        for (let m = 0; m < nearN[i]; m++) {
          const j = list[m]
          if (j < i || ON[j] !== 1) continue
          const dx = X[j] - X[i], dy = Y[j] - Y[i], r = (this.L[i] + this.L[j]) / 2 + 0.6
          const near = dx * dx + dy * dy < r * r
          const id = i * n + j
          const touch = near && hit(X[i], Y[i], H[i], this.L[i], this.W[i], X[j], Y[j], H[j], this.L[j], this.W[j])
          if (!touch) { armed[id] = 1; continue }
          // Nobody can avoid someone who has only just come into view.
          if (!armed[id] || AGE[i] < 1.5 || AGE[j] < 1.5 || S[i] < from[i] || S[j] < from[j]) continue
          const rvx = V[i] * CH[i] - V[j] * CH[j], rvy = V[i] * SH[i] - V[j] * SH[j]
          const speed = Math.hypot(rvx, rvy)
          // Walking up against a car that is standing still is not a crash.
          const still = (agents[i].cls === 'person' && V[j] < 0.8) || (agents[j].cls === 'person' && V[i] < 0.8)
          // Nor is a nudge between two vehicles at walking pace.
          const least = isExposed(agents[i].cls) || isExposed(agents[j].cls) ? 0.7 : 1.5
          // Paths are not accurate enough to tell a sideswipe from two cars keeping to neighbouring lanes.
          const along = CH[i] * CH[j] + SH[i] * SH[j], aside = Math.abs(-dx * SH[i] + dy * CH[i])
          if (least > 1 && along > 0.94 && aside > (this.W[i] + this.W[j]) * 0.3) { armed[id] = 0; continue }
          if (speed < least || still) { armed[id] = 0; continue }
          const ei = isExposed(agents[i].cls), ej = isExposed(agents[j].cls)
          const harm = ei || ej ? harmAt(speed) : 0
          events.push(run, t, i, j, X[i], Y[i], H[i], X[j], Y[j], H[j], speed, harm, 0)
          ON[i] = ON[j] = 3; left -= 2
          if (tr) for (const z of [i, j]) for (let q = k; q < steps; q++) { const o = (q * n + z) * 4; tr.data[o] = X[z]; tr.data[o + 1] = Y[z]; tr.data[o + 2] = H[z]; tr.data[o + 3] = 4 }
          break
        }
      }
      // Decide and move.
      for (const i of live) {
        if (ON[i] !== 1) continue
        const a = agents[i], l = luck[i], v = V[i], ped = a.cls === 'person'
        // What this person did in the film, at this point of their own story.
        const uq = Math.min(a.s.length - 1.001, U[i] / DT), ui = uq | 0, uf = uq - ui
        const so = a.s[ui] + uf * (a.s[ui + 1] - a.s[ui]) 
        // Pace matters over a stretch of road, but nobody ends up far off the rhythm of the lights.
        const drift = U[i] - AGE[i] + HELD[i], pace = Math.abs(drift) > 1.2 && drift * (l.pace - 1) > 0 ? 1 : l.pace
        const lag = so - S[i]
        // Held up by a hump or a hazard: carry on from here rather than racing to catch up.
        const keep = lag > 0.4 ? Math.max(0, 1 - (lag - 0.4) / 0.8) : 1
        const vo = (a.v[ui] + uf * (a.v[ui + 1] - a.v[ui])) * pace
        U[i] += DT * pace * keep; HELD[i] += DT * pace * (1 - keep)
        let want = Math.max(0, Math.min(vo + (ped ? 0.25 : 0.5), vo + 0.9 * lag))
        const u = U[i]
        let away = l.ll > 0 && u >= l.la && u < l.la + l.ll
        // Road changes.
        let react = v < 4 ? l.react * 0.6 : l.react, look = LOOK // creeping drivers are already looking
        const cr = this.cross[i]
        for (let c = 0; c < cr.length; c++) {
          const d = cr[c].s - S[i], kind = this.fixes[cr[c].fix].kind
          if (kind === 'rumble') {
            if (d < 0 && d > -Math.max(8, v * 4)) { away = false; react *= 0.8; want = Math.min(want, Math.max(3, vo * 0.93)) }
          } else if (kind === 'breaker') {
            if (d < 0 && d > -Math.max(8, v * 3)) { away = false; react *= 0.75 } // the jolt brings people back
            if (d > -1.2 && !away) want = Math.min(want, Math.sqrt(cr[c].v * cr[c].v + 2 * 1.9 * Math.max(0, d - 0.5)))
          } else if (d < 0 && d > -18) { away = false; react *= 0.6 // having stopped, people look before they go
          } else if (d > -0.3 && !(STOP[i] & (1 << c)) && !away) {
            const stopAt = d - a.L / 2
            want = Math.min(want, Math.sqrt(2 * 1.9 * Math.max(0, stopAt - 0.2)))
            if (stopAt < 0.8 && v < 0.35) { NR[i] += DT; want = 0; if (NR[i] > 1) { STOP[i] |= 1 << c; NR[i] = 0 } }
          }
        }
        for (const z of this.zones) if ((X[i] - z.x) ** 2 + (Y[i] - z.y) ** 2 < z.size * z.size) { react *= 0.8; look += 0.6 }

        // Look ahead: sweep the others through a box around me and find the first contact.
        let ttc = 99, room = 0, broadside = false, follow = 99, loom = false, nose = false
        // Look along the road I am about to take, not just straight out of the windscreen.
        const aim = Math.min(a.px.length - 1, ((S[i] + clampTo(v * 1.4, 2.5, 12)) / DS) | 0), now = Math.min(aim, (S[i] / DS) | 0)
        let ch = CH[i], sh = SH[i]
        const cx = a.px[aim] - a.px[now], cy = a.py[aim] - a.py[now], cl = Math.sqrt(cx * cx + cy * cy)
        if (!ped && cl > 1) { ch = cx / cl; sh = cy / cl }
        const hl = this.L[i] / 2, hw = this.W[i] / 2, list = nearBy[i]
        for (let m = 0; m < nearN[i]; m++) {
          const j = list[m]
          if (ON[j] !== 1 && ON[j] !== 3) continue
          const dx = X[j] - X[i], dy = Y[j] - Y[i], ax = dx * ch + dy * sh
          if (ax < 0) continue
          const vj = ON[j] === 1 ? V[j] : 0, reach = (v + vj) * look + 14
          if (dx * dx + dy * dy > reach * reach) continue
          const ay = -dx * sh + dy * ch, cs = ch * CH[j] + sh * SH[j], sn = ch * SH[j] - sh * CH[j], cd = cs < 0 ? -cs : cs, sd = sn < 0 ? -sn : sn
          const ex = hl + (cd * this.L[j] + sd * this.W[j]) / 2, ey = hw * 0.95 + (!ped && agents[j].cls === 'person' ? (v < 5 ? 0.8 : 0.45) : 0) + (sd * this.L[j] + cd * this.W[j]) / 2
          if (cs > 0.8 && !ped && (ay < 0 ? -ay : ay) < ey * 0.9) {
            // Same lane, same way: keep a gap from which I could still stop if they brake hard (Krauss 1998).
            const gap = ax - ex - 0.8, b = 4, tau = 0.55 + 0.35 * react
            const safe = gap <= 0 ? 0 : -b * tau + Math.sqrt(b * b * tau * tau + vj * vj + 2 * b * gap)
            if (safe < follow) { follow = safe < 0 ? 0 : safe; if (v - vj > 1 && gap / (v - vj) < 2) loom = true }
          }
          // A vehicle right in front of a walker's nose, even one that is about to be gone.
          if (ped && agents[j].cls !== 'person' && ax > ex - 0.1 && ax - ex < 0.5 + v * 0.35 && (ay < 0 ? -ay : ay) < ey + 0.2) nose = true
          const rx = vj * cs - v, ry = vj * sn
          // Slab test in time.
          let t0 = 0, t1 = look, side = false
          if (rx < 1e-4 && rx > -1e-4) { if (ax > ex) continue }
          else { let p = (-ex - ax) / rx, q = (ex - ax) / rx; if (p > q) { const z = p; p = q; q = z } if (p > t0) t0 = p; if (q < t1) t1 = q }
          if (ry < 1e-4 && ry > -1e-4) { if ((ay < 0 ? -ay : ay) > ey) continue }
          else { let p = (-ey - ay) / ry, q = (ey - ay) / ry; if (p > q) { const z = p; p = q; q = z } if (p > t0) { t0 = p; side = true }; if (q < t1) t1 = q }
          if (t0 >= t1) continue
          if (t0 < ttc) { ttc = t0; broadside = side; room = v * t0 + (vj > 0 && cd > 0.8 ? (vj * vj) / 12 * (cs > 0 ? 0.5 : -0.5) : 0) }
        }
        // Brake lights growing in the windscreen pull a wandering eye back to the road.
        if (away && loom) { away = false; HZ[i] = Math.max(HZ[i], react * 0.4) }
        if (!away && follow < want) want = follow
        // Nobody pulls away into someone they can see in front of them.
        if (!ped && v < 2.5 && !away && ttc < look) want = Math.min(want, v * 0.5)
        let hard = false
        if (ttc < look && !away) HZ[i] += DT
        else if (!away) HZ[i] = Math.max(0, HZ[i] - DT * 3)
        let acc = clampTo((want - v) / 0.35, ped ? -3 : follow < v - 2 ? -l.brake : -4.5, ped ? 1.5 : 1.8)
        if (!ped && !away && ttc < look && acc > 0) acc = 0 // no one speeds up towards trouble they can see
        if (away) acc = 0
        else if (nose) acc = -6 // a walker can stop within a step
        else if (ped && broadside && ttc < look && v > 0.3) {
          // Already in its way: stopping would not help, so hurry across.
          if (HZ[i] > react * 0.7) acc = v < 2.2 ? 1.5 : 0
        } else if (HZ[i] > react && ttc < look) {
          const need = (v * v) / (2 * Math.max(0.3, room - 0.6))
          acc = Math.min(acc, -Math.min(l.brake, Math.max(1.5, need * 1.25))); hard = acc < -2.5
        }
        V[i] = Math.max(0, v + acc * DT)
        S[i] += V[i] * DT
        AGE[i] += DT
        if (tr) { const o = (k * n + i) * 4; tr.data[o] = X[i]; tr.data[o + 1] = Y[i]; tr.data[o + 2] = H[i]; tr.data[o + 3] = away ? 2 : hard ? 3 : 1 }
        if (uq >= a.s.length - 1.5 || S[i] >= to[i] || (!tr && S[i] > this.last[i]) || S[i] >= (a.px.length - 2) * DS) { ON[i] = 2; left-- }
      }
    }
    void params
    return events
  }

  /** Which single slip made this crash happen? Undo each one and see whether the crash goes away. */
  explain(run: number, a: number, b: number): { who: number; what: 'late' | 'attention' | 'pace' | 'timing' | 'reaction' | 'drift'; amount: number }[] {
    const same = (ev: number[]) => { for (let e = 0; e < ev.length; e += EV_STRIDE) if (ev[e + 2] === a && ev[e + 3] === b) return true; return false }
    const out: ReturnType<Sim['explain']> = []
    for (const who of [a, b]) {
      const l = this.draw(run, who, false, { ...this.luck[who] })
      const tests: [ReturnType<Sim['explain']>[0]['what'], number, (l: Luck) => void][] = []
      if (l.ll > 0) tests.push([l.atBrake ? 'late' : 'attention', l.ll, q => { q.ll = 0 }])
      tests.push(['timing', l.shift, q => { q.shift = 0 }], ['pace', l.pace - 1, q => { q.pace = 1 }],
        ['reaction', l.react, q => { q.react = Math.min(q.react, 0.6) }], ['drift', l.side, q => { q.side = 0 }])
      for (const [what, amount, undo] of tests)
        if (!same(this.run(run, false, undefined, (i, q) => { if (i === who) undo(q) }))) out.push({ who, what, amount })
    }
    return out
  }
}

const clamp = (v: number, m: number) => (v < -m ? -m : v > m ? m : v)
const clampTo = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v)

function at(a: Agent, t: number): [number, number, number] {
  const q = Math.min(a.s.length - 1.001, Math.max(0, (t - a.t0) / DT)), i = q | 0
  const s = a.s[i] + (q - i) * (a.s[i + 1] - a.s[i])
  const p = Math.min(a.px.length - 1.001, s / DS), c = p | 0, f = p - c
  return [a.px[c] + f * (a.px[c + 1] - a.px[c]), a.py[c] + f * (a.py[c + 1] - a.py[c]), a.ph[c]]
}

/** Do two rectangles on the road overlap? */
export function hit(ax: number, ay: number, ah: number, al: number, aw: number, bx: number, by: number, bh: number, bl: number, bw: number): boolean {
  const dx = bx - ax, dy = by - ay
  const ca = Math.cos(ah), sa = Math.sin(ah), cb = Math.cos(bh), sb = Math.sin(bh)
  const c = Math.abs(ca * cb + sa * sb), s = Math.abs(ca * sb - sa * cb)
  if (Math.abs(dx * ca + dy * sa) > (al + bl * c + bw * s) / 2) return false
  if (Math.abs(-dx * sa + dy * ca) > (aw + bl * s + bw * c) / 2) return false
  if (Math.abs(dx * cb + dy * sb) > (bl + al * c + aw * s) / 2) return false
  if (Math.abs(-dx * sb + dy * cb) > (bw + al * s + aw * c) / 2) return false
  return true
}
