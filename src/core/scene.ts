import { CalSample, calibrate, Queue, groundCentre, toGround } from './camera'
import { Agent, Cam, Cls, DIMS, DS, DT, Footage, Track, isMotor } from './types'

const EDGE = 0.012
const touches = (p: { x: number; y: number; w: number; h: number }) =>
  p.x - p.w / 2 < EDGE || p.x + p.w / 2 > 1 - EDGE || p.y - p.h / 2 < EDGE || p.y + p.h / 2 > 1 - EDGE

/** Picks clear, unclipped views of people and cars to work out the camera from. */
export function calibrationSamples(tracks: Track[]): CalSample[] {
  const out: CalSample[] = []
  for (const t of tracks) {
    if (t.cls !== 'person' && t.cls !== 'car' && t.cls !== 'motorcycle') continue
    const ps = t.pts, n = ps.length, stride = Math.max(1, Math.floor(n / 12))
    const mine: CalSample[] = []
    for (let i = 0; i < n; i += stride) {
      const p = ps[i]
      if (touches(p) || p.s < 0.5) continue
      const a = ps[Math.max(0, i - 5)], b = ps[Math.min(n - 1, i + 5)]
      // Cars only help while moving, because their size on screen depends on which way they face.
      if (t.cls !== 'person' && Math.hypot(b.x - a.x, b.y - a.y) < 0.25 * Math.max(p.w, p.h)) continue
      mine.push({ cls: t.cls, cx: p.x, top: p.y - p.h / 2, bottom: p.y + p.h / 2, w: p.w, h: p.h,
        u0: a.x, v0: a.y + a.h / 2, u1: b.x, v1: b.y + b.h / 2, weight: t.cls === 'motorcycle' ? 0.4 : 1 })
    }
    // Each road user counts about once, however long they stayed in view.
    for (const m of mine) { m.weight /= Math.sqrt(mine.length); out.push(m) }
  }
  if (out.length > 260) { const k = out.length / 260; return Array.from({ length: 260 }, (_, i) => out[Math.floor(i * k)]) }
  return out
}

/** Finds cars standing in a queue: both still, one straight behind the other. */
export function findQueues(tracks: Track[], aspect: number): Queue[] {
  const cars = tracks.filter(t => t.cls === 'car' && t.pts.length > 10)
  const out: Queue[] = [], end = Math.max(0, ...cars.map(c => c.pts[c.pts.length - 1].t))
  const near = (t: Track, at: number) => {
    let a = 0, b = t.pts.length - 1
    while (a < b) { const m = (a + b) >> 1; t.pts[m].t < at ? (a = m + 1) : (b = m) }
    return Math.abs(t.pts[a].t - at) < 0.3 ? a : -1
  }
  for (let at = 1; at < end; at += Math.max(2, end / 25)) {
    const still = cars.flatMap(t => {
      const i = near(t, at), a = near(t, at - 0.8), b = near(t, at + 0.8)
      if (i < 0 || a < 0 || b < 0 || touches(t.pts[i])) return []
      const p = t.pts[i], size = Math.sqrt(p.w * p.h / aspect)
      if (Math.hypot(t.pts[b].x - t.pts[a].x, (t.pts[b].y - t.pts[a].y) / aspect) > 0.12 * size) return []
      // Which way it faces, from where it came from or went to.
      const from = t.pts.slice(0, i).reverse().find(q => Math.hypot(q.x - p.x, (q.y - p.y) / aspect) > 1.2 * size), to = t.pts.slice(i).find(q => Math.hypot(q.x - p.x, (q.y - p.y) / aspect) > 1.2 * size)
      if (!from && !to) return []
      const dx = to ? to.x - p.x : p.x - from!.x, dy = (to ? to.y - p.y : p.y - from!.y) / aspect, L = Math.hypot(dx, dy)
      return [{ x: p.x, y: (p.y + p.h / 2), dx: dx / L, dy: dy / L, w: p.w }]
    })
    for (const a of still) {
      let best: (typeof still)[0] | null = null, bd = 1e9
      for (const b of still) {
        if (a === b) continue
        const x = b.x - a.x, y = (b.y - a.y) / aspect, ahead = x * a.dx + y * a.dy, side = Math.abs(-x * a.dy + y * a.dx)
        if (ahead > 0 && side < 0.45 * a.w && ahead < bd) { bd = ahead; best = b }
      }
      if (best && bd < 6 * a.w) out.push({ u0: a.x, v0: a.y, u1: best.x, v1: best.y })
    }
  }
  return out
}

export const defaultCam = (aspect: number): Cam => ({ pitch: 0.45, roll: 0, height: 9, f: 0.95, aspect })

export function autoCamera(tracks: Track[], aspect: number): { cam: Cam; error: number; samples: number } {
  const s = calibrationSamples(tracks)
  if (s.length < 8) return { cam: defaultCam(aspect), error: 1, samples: s.length }
  return { ...calibrate(s, aspect, findQueues(tracks, aspect)), samples: s.length }
}

interface Raw { track: Track; t: number[]; x: number[]; y: number[]; cls: Cls }

/** Local quadratic fit: smooth position and speed from uneven, noisy samples. */
function fit(T: number[], X: number[], t: number, half: number): [number, number] {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, b0 = 0, b1 = 0, b2 = 0
  for (let i = 0; i < T.length; i++) {
    const d = T[i] - t, r = Math.abs(d) / half
    if (r >= 1) continue
    const w = (1 - r * r) ** 2, d2 = d * d
    s0 += w; s1 += w * d; s2 += w * d2; s3 += w * d2 * d; s4 += w * d2 * d2
    b0 += w * X[i]; b1 += w * d * X[i]; b2 += w * d2 * X[i]
  }
  s4 += 1e-4 * s0 + 1e-9 // leans towards a straight line when samples are few
  s2 += 1e-9
  const det = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2)
  if (Math.abs(det) < 1e-12) return [b0 / Math.max(s0, 1e-9), 0]
  const x = (b0 * (s2 * s4 - s3 * s3) - s1 * (b1 * s4 - s3 * b2) + s2 * (b1 * s3 - s2 * b2)) / det
  const v = (s0 * (b1 * s4 - b2 * s3) - b0 * (s1 * s4 - s2 * s3) + s2 * (s1 * b2 - b1 * s2)) / det
  return [x, v]
}

function project(track: Track, cam: Cam, speedup: number): Raw {
  const r: Raw = { track, t: [], x: [], y: [], cls: track.cls }
  const good = track.pts.filter(p => !touches(p))
  if (good.length < 4) return r
  // First pass by the bottom of the box gives the direction, second pass places the whole body.
  const rough = good.map(p => toGround(cam, p.x, p.y + p.h / 2))
  for (let i = 0; i < good.length; i++) {
    let h = Math.PI / 2
    for (let k = 3; k < 40; k++) {
      const a = rough[Math.max(0, i - k)], b = rough[Math.min(good.length - 1, i + k)]
      if (a && b && Math.hypot(b.x - a.x, b.y - a.y) > 1.2) { h = Math.atan2(b.y - a.y, b.x - a.x); break }
    }
    const p = good[i], g = groundCentre(cam, p.x, p.y + p.h / 2, h, track.cls)
    if (!g || Math.hypot(g.x, g.y) > 500) continue
    r.t.push(p.t * speedup); r.x.push(g.x); r.y.push(g.y)
  }
  return r
}

/** People walk at about 1.35 m/s everywhere, so walking pace reveals whether a clip is sped up. */
export function estimateSpeedup(tracks: Track[], cam: Cam): number {
  const v: number[] = []
  for (const t of tracks) {
    if (t.cls !== 'person') continue
    const r = project(t, cam, 1)
    if (r.t.length < 5) continue
    const n = r.t.length - 1, d = Math.hypot(r.x[n] - r.x[0], r.y[n] - r.y[0]), dt = r.t[n] - r.t[0]
    if (d > 3 && dt > 0.3) v.push(d / dt)
  }
  if (v.length < 2) return 1
  v.sort((a, b) => a - b)
  const k = v[v.length >> 1] / 1.35
  return k < 1.6 ? 1 : Math.min(30, Math.round(k * 2) / 2)
}

const LEAD = 2.4 // seconds of straight run-up and run-out added beyond what the camera saw

export function buildAgents(tracks: Track[], cam: Cam, speedup: number, colors?: Map<number, string>): { agents: Agent[]; parked: number; dropped: number } {
  const agents: Agent[] = []
  const scores: number[] = []
  let parked = 0, dropped = 0
  for (const track of tracks) {
    const r = project(track, cam, speedup)
    const n = r.t.length
    if (n < 7 || r.t[n - 1] - r.t[0] < 0.7) { dropped++; continue }
    const half = track.cls === 'person' ? 1.1 : 0.9
    const span = r.t[n - 1] - r.t[0], count = Math.floor(span / DT) + 1
    const X: number[] = [], Y: number[] = []
    // Widen the window where samples are sparse, as they are in a sped-up clip.
    const sparse = Math.max(half, (span / n) * 4.5)
    for (let i = 0; i < count; i++) {
      const t = r.t[0] + i * DT
      X.push(fit(r.t, r.x, t, sparse)[0]); Y.push(fit(r.t, r.y, t, sparse)[0])
    }
    let far = 0
    for (let i = 0; i < count; i++) far = Math.max(far, Math.hypot(X[i] - X[0], Y[i] - Y[0]))
    if (far < (track.cls === 'person' ? 1.5 : 2.5)) { parked++; continue }
    const a = assemble(track.id, track.cls, r.t[0], X, Y)
    if (!a) { dropped++; continue }
    a.color = colors?.get(track.id) ?? ''
    const score = track.pts.reduce((m, p) => m + p.s, 0) / track.pts.length
    if (!believable(a, score)) { dropped++; continue }
    agents.push(a); scores.push(score)
  }
  const kept = consistent(agents, scores)
  return { agents: kept, parked, dropped: dropped + agents.length - kept.length }
}

const TOP: Record<Cls, number> = { person: 4.5, bicycle: 12, motorcycle: 28, car: 32, bus: 22, truck: 26 } // m/s

/** Rejects tracks that no real road user could have driven or walked: usually two mixed up, or a sign seen as a person. */
function believable(a: Agent, score: number): boolean {
  if (score < 0.36) return false
  const n = a.v.length, sorted = Float32Array.from(a.v).sort()
  if (sorted[Math.floor(n * 0.95)] > TOP[a.cls]) return false
  // Doubling back: far more road covered than ground gained, turning more than a half circle.
  const i0 = Math.round((a.seen0 - a.t0) / DT), i1 = Math.min(n - 1, Math.round((a.seen1 - a.t0) / DT))
  const p = poseAt(a, a.s[i0]), q = poseAt(a, a.s[i1]), len = a.s[i1] - a.s[i0]
  if (len > 2.2 * Math.hypot(q[0] - p[0], q[1] - p[1]) + 4) return false
  return true
}

/** Two solid things cannot share a place. Where tracks run through several others, the odd one out is the mistake. */
function consistent(agents: Agent[], scores: number[]): Agent[] {
  const clash = agents.map(() => new Map<number, number>())
  for (let i = 0; i < agents.length; i++) for (let j = i + 1; j < agents.length; j++) {
    const a = agents[i], b = agents[j]
    if (a.cls === 'person' && b.cls === 'person') continue
    let c = 0
    for (let t = Math.max(a.seen0, b.seen0); t < Math.min(a.seen1, b.seen1); t += 0.2) {
      const p = observed(a, t)!, q = observed(b, t)!
      if (!p || !q) continue
      const dx = q[0] - p[0], dy = q[1] - p[1], x = Math.abs(dx * Math.cos(p[2]) + dy * Math.sin(p[2])), y = Math.abs(-dx * Math.sin(p[2]) + dy * Math.cos(p[2]))
      const k = Math.abs(Math.cos(p[2] - q[2])), m = Math.sqrt(1 - k * k)
      if (x < (a.L + b.L * k + b.W * m) * 0.4 && y < (a.W + b.W * k + b.L * m) * 0.4) c++
    }
    if (c >= 2) { clash[i].set(j, c); clash[j].set(i, c) }
  }
  const gone = new Set<number>()
  // Someone gliding along with a bicycle at riding speed is its rider, not a second road user.
  agents.forEach((a, i) => {
    if (a.cls !== 'person') return
    for (const b of agents) {
      if (b.cls !== 'bicycle' && b.cls !== 'motorcycle') continue
      let both = 0, close = 0
      for (let t = Math.max(a.seen0, b.seen0); t < Math.min(a.seen1, b.seen1); t += 0.2) {
        const p = observed(a, t), q = observed(b, t), r = observed(a, t + 0.5)
        if (!p || !q || !r) continue
        both++
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 2.2 && Math.hypot(r[0] - p[0], r[1] - p[1]) > 0.95) close++
      }
      if (both > 4 && close > both * 0.4) { gone.add(i); break }
    }
  })
  for (const g of gone) clash[g].forEach((_, j) => clash[j].delete(g))
  for (;;) {
    let worst = -1, w = 0
    clash.forEach((m, i) => {
      if (gone.has(i) || !m.size) return
      let long = 0
      m.forEach(c => { long += Math.min(1, c / 5) })
      const v = long / scores[i]
      if (long >= 1 && v > w) { w = v; worst = i }
    })
    if (worst < 0) break
    gone.add(worst)
    clash[worst].forEach((_, j) => clash[j].delete(worst))
  }
  return agents.filter((_, i) => !gone.has(i))
}

/** Builds a driveable path with arc length, heading and run-up from 10 Hz positions. */
export function assemble(id: number, cls: Cls, t0: number, X: number[], Y: number[]): Agent | null {
  // Geometry first: keep only points that make real progress, so jitter while standing still adds no distance.
  const gx = [X[0]], gy = [Y[0]], gi = [0]
  for (let i = 1; i < X.length; i++)
    if (Math.hypot(X[i] - gx[gx.length - 1], Y[i] - gy[gy.length - 1]) > (cls === 'person' ? 0.35 : 0.6)) { gx.push(X[i]); gy.push(Y[i]); gi.push(i) }
  if (gx.length < 3) return null
  for (let k = 0; k < 2; k++) { // light corner rounding
    const ax = gx.slice(), ay = gy.slice()
    for (let i = 1; i < gx.length - 1; i++) { gx[i] = (ax[i - 1] + 2 * ax[i] + ax[i + 1]) / 4; gy[i] = (ay[i - 1] + 2 * ay[i] + ay[i + 1]) / 4 }
  }
  const cum = [0]
  for (let i = 1; i < gx.length; i++) cum.push(cum[i - 1] + Math.hypot(gx[i] - gx[i - 1], gy[i] - gy[i - 1]))
  const len = cum[cum.length - 1]
  // Arc length over time.
  const s: number[] = []
  let seg = 0
  for (let i = 0; i < X.length; i++) {
    while (seg < gi.length - 2 && i >= gi[seg + 1]) seg++
    const a = gi[seg], b = gi[seg + 1]
    // Project onto the current segment, never moving backwards.
    const dx = gx[seg + 1] - gx[seg], dy = gy[seg + 1] - gy[seg], L = Math.max(1e-6, dx * dx + dy * dy)
    let f = ((X[i] - gx[seg]) * dx + (Y[i] - gy[seg]) * dy) / L
    if (i <= a) f = 0
    if (i > b) f = 1
    s.push(Math.max(s.length ? s[s.length - 1] : 0, cum[seg] + Math.min(1, Math.max(0, f)) * (cum[seg + 1] - cum[seg])))
  }
  const sm = smooth(s, cls === 'person' ? 4 : 3)
  const v = sm.map((_, i) => Math.max(0, (sm[Math.min(sm.length - 1, i + 1)] - sm[Math.max(0, i - 1)]) / (DT * (Math.min(sm.length - 1, i + 1) - Math.max(0, i - 1)))))
  const vs = smooth(v, 2)
  const mean = (q: number[]) => q.reduce((a, b) => a + b, 0) / q.length
  const vin = mean(vs.slice(1, 7)), vout = mean(vs.slice(-7, -1))
  const nl = Math.round(LEAD / DT), pre = vin * LEAD, post = Math.max(vout * LEAD, 0) + 12
  const S: number[] = [], V: number[] = []
  for (let i = nl; i > 0; i--) { S.push(pre - i * DT * vin); V.push(vin) }
  for (let i = 0; i < sm.length; i++) { S.push(pre + sm[i]); V.push(vs[i]) }
  for (let i = 1; i <= nl; i++) { S.push(pre + sm[sm.length - 1] + i * DT * vout); V.push(vout) }
  // Path resampled evenly, with straight ends.
  const total = pre + len + post, m = Math.ceil(total / DS) + 2
  const px = new Float32Array(m), py = new Float32Array(m), ph = new Float32Array(m)
  const e = Math.min(gx.length - 1, 3)
  const h0 = Math.atan2(gy[e] - gy[0], gx[e] - gx[0]), z = gx.length - 1
  const h1 = Math.atan2(gy[z] - gy[z - e], gx[z] - gx[z - e])
  seg = 0
  for (let i = 0; i < m; i++) {
    const q = i * DS - pre
    if (q < 0) { px[i] = gx[0] + Math.cos(h0) * q; py[i] = gy[0] + Math.sin(h0) * q }
    else if (q > len) { px[i] = gx[z] + Math.cos(h1) * (q - len); py[i] = gy[z] + Math.sin(h1) * (q - len) }
    else {
      while (seg < z - 1 && cum[seg + 1] < q) seg++
      const f = (q - cum[seg]) / Math.max(1e-6, cum[seg + 1] - cum[seg])
      px[i] = gx[seg] + f * (gx[seg + 1] - gx[seg]); py[i] = gy[seg] + f * (gy[seg + 1] - gy[seg])
    }
  }
  const w = cls === 'person' ? 2 : 4
  for (let i = 0; i < m; i++) {
    const a = Math.max(0, i - w), b = Math.min(m - 1, i + w)
    ph[i] = Math.atan2(py[b] - py[a], px[b] - px[a])
  }
  const brakes: number[] = []
  if (isMotor(cls) || cls === 'bicycle')
    for (let i = nl; i < S.length - 10; i++) {
      if (V[i] > 2 && V[i] - V[i + 8] > 0.9 && (!brakes.length || i - brakes[brakes.length - 1] > 20)) brakes.push(i)
    }
  const [L, W, H] = DIMS[cls]
  return { id, cls, L, W, H, t0: t0 - LEAD, seen0: t0, seen1: t0 + (X.length - 1) * DT,
    s: Float32Array.from(S), v: Float32Array.from(V), px, py, ph, brakes, color: '' }
}

function smooth(a: number[], r: number): number[] {
  return a.map((_, i) => {
    const k = Math.min(r, i, a.length - 1 - i)
    let q = 0
    for (let j = -k; j <= k; j++) q += a[i + j]
    return q / (2 * k + 1)
  })
}

export function poseAt(a: Agent, s: number): [number, number, number] {
  const q = Math.min(a.px.length - 1.001, Math.max(0, s / DS)), i = q | 0, f = q - i
  return [a.px[i] + f * (a.px[i + 1] - a.px[i]), a.py[i] + f * (a.py[i + 1] - a.py[i]), a.ph[i]]
}
/** Where a road user really was at a moment of the clip. Null when out of view. */
export function observed(a: Agent, t: number): [number, number, number] | null {
  if (t < a.seen0 - 0.05 || t > a.seen1 + 0.05) return null
  const q = Math.min(a.s.length - 1.001, Math.max(0, (t - a.t0) / DT)), i = q | 0
  return poseAt(a, a.s[i] + (q - i) * (a.s[i + 1] - a.s[i]))
}
