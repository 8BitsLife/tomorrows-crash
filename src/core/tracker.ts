import { CLASSES, Cls, Det, Footage, Track, TrackPoint } from './types'

interface Live {
  id: number; x: number; y: number; w: number; h: number
  vx: number; vy: number; last: number; hits: number
  votes: number[]; pts: TrackPoint[]
}

const iou = (a: Det | Live, b: Det | Live) => {
  const l = Math.max(a.x - a.w / 2, b.x - b.w / 2), r = Math.min(a.x + a.w / 2, b.x + b.w / 2)
  const t = Math.max(a.y - a.h / 2, b.y - b.h / 2), m = Math.min(a.y + a.h / 2, b.y + b.h / 2)
  const i = Math.max(0, r - l) * Math.max(0, m - t)
  return i / (a.w * a.h + b.w * b.h - i + 1e-9)
}
const group = (c: number) => (c === 0 ? 0 : c <= 2 ? 1 : 2)

/** Links boxes over time. Confident boxes claim tracks first, faint ones only extend existing tracks. */
export function track(footage: Footage): Track[] {
  const aspect = footage.w / footage.h
  const live: Live[] = [], done: Live[] = []
  const gaps = footage.frames.slice(1).map((f, i) => f.t - footage.frames[i].t).sort((a, b) => a - b)
  const step = gaps[gaps.length >> 1] || 0.1
  const maxGap = step * 9
  let nextId = 1

  const cost = (k: Live, d: Det, dt: number) => {
    const best = k.votes.indexOf(Math.max(...k.votes))
    if (group(best) !== group(d.c)) return 9
    const px = { ...k, x: k.x + k.vx * dt, y: k.y + k.vy * dt }
    const size = Math.max(Math.sqrt(k.w * k.h / aspect), Math.sqrt(d.w * d.h / aspect))
    const dist = Math.hypot(d.x - px.x, (d.y - px.y) / aspect) / size
    const grow = Math.abs(Math.log((d.w * d.h) / (k.w * k.h)))
    const reach = 0.9 + (k.hits < 3 ? 0.9 : 0) + Math.min(0.8, dt / step * 0.08)
    if (dist > reach || grow > 1.1) return 9
    return 1 - iou(px as Live, d) + dist * 0.6 + grow * 0.3
  }
  const assign = (tracks: Live[], dets: Det[], t: number) => {
    const pairs: [number, Live, Det][] = []
    for (const k of tracks) for (const d of dets) {
      const c = cost(k, d, t - k.last)
      if (c < 2.4) pairs.push([c, k, d])
    }
    pairs.sort((a, b) => a[0] - b[0])
    const uk = new Set<Live>(), ud = new Set<Det>()
    for (const [, k, d] of pairs) {
      if (uk.has(k) || ud.has(d)) continue
      uk.add(k); ud.add(d)
      const dt = Math.max(1e-3, t - k.last)
      const mx = (d.x - k.x) / dt, my = (d.y - k.y) / dt
      const g = k.hits < 2 ? 1 : 0.35
      k.vx += g * (mx - k.vx); k.vy += g * (my - k.vy)
      k.x = d.x; k.y = d.y
      k.w += 0.5 * (d.w - k.w); k.h += 0.5 * (d.h - k.h)
      k.votes[d.c] += d.s; k.last = t; k.hits++
      k.pts.push({ t, x: d.x, y: d.y, w: d.w, h: d.h, s: d.s })
    }
    return { freeT: tracks.filter(k => !uk.has(k)), freeD: dets.filter(d => !ud.has(d)) }
  }

  for (const f of footage.frames) {
    const dets = suppress(f.dets)
    const a = assign(live, dets.filter(d => d.s >= 0.45), f.t)
    assign(a.freeT, dets.filter(d => d.s < 0.45 && d.s >= 0.2), f.t)
    for (const d of a.freeD) {
      const votes = CLASSES.map(() => 0); votes[d.c] = d.s
      live.push({ id: nextId++, x: d.x, y: d.y, w: d.w, h: d.h, vx: 0, vy: 0, last: f.t, hits: 1, votes, pts: [{ t: f.t, x: d.x, y: d.y, w: d.w, h: d.h, s: d.s }] })
    }
    for (let i = live.length - 1; i >= 0; i--)
      if (f.t - live[i].last > maxGap) done.push(...live.splice(i, 1))
  }
  done.push(...live)
  const kept = done.filter(k => k.hits >= 4)
  return mergeRiders(stitch(kept, step, aspect).map(k => ({
    id: k.id, cls: CLASSES[k.votes.indexOf(Math.max(...k.votes))] as Cls, pts: k.pts,
  })))
}

/** Drops near-duplicate boxes, including the same vehicle reported as both car and truck. */
function suppress(dets: Det[]): Det[] {
  const out: Det[] = []
  for (const d of [...dets].sort((a, b) => b.s * Math.sqrt(b.h) - a.s * Math.sqrt(a.h)))
    if (!out.some(o => group(o.c) === group(d.c) && (iou(o, d) > (d.c === 0 ? 0.6 : 0.5) || nested(o, d) > 0.85))) out.push(d)
  return out
}
/** Share of the smaller box that lies inside the larger: a torso inside a person, a bonnet inside a car. */
function nested(a: Det, b: Det): number {
  const w = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2)
  const h = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2)
  return w <= 0 || h <= 0 ? 0 : (w * h) / Math.min(a.w * a.h, b.w * b.h)
}

/** Rejoins a road user who was hidden for a moment, for example behind a lamp post. */
function stitch(ts: Live[], step: number, aspect: number): Live[] {
  ts.sort((a, b) => a.pts[0].t - b.pts[0].t)
  const vel = (p: TrackPoint[], end: boolean) => {
    const q = end ? p.slice(-6) : p.slice(0, 6), a = q[0], b = q[q.length - 1], dt = Math.max(1e-3, b.t - a.t)
    return [(b.x - a.x) / dt, (b.y - a.y) / dt]
  }
  for (let i = 0; i < ts.length; i++) {
    for (let again = true; again;) {
      again = false
      const a = ts[i], e = a.pts[a.pts.length - 1], [vx, vy] = vel(a.pts, true)
      let bj = -1, bc = 1.4
      for (let j = i + 1; j < ts.length; j++) {
        const b = ts[j], s = b.pts[0], dt = s.t - e.t
        if (dt <= 0 || dt > step * 24) continue
        if (group(a.votes.indexOf(Math.max(...a.votes))) !== group(b.votes.indexOf(Math.max(...b.votes)))) continue
        const [wx, wy] = vel(b.pts, false)
        const size = Math.sqrt(Math.max(e.w * e.h, s.w * s.h) / aspect)
        // Meet in the middle: run one forwards and the other backwards.
        const d = Math.hypot(e.x + vx * dt / 2 - (s.x - wx * dt / 2), (e.y + vy * dt / 2 - (s.y - wy * dt / 2)) / aspect) / size
        const c = d + Math.abs(Math.log((e.w * e.h) / (s.w * s.h))) * 0.5
        if (c < bc) { bc = c; bj = j }
      }
      if (bj >= 0) {
        const b = ts.splice(bj, 1)[0]
        a.pts.push(...b.pts); a.hits += b.hits; b.votes.forEach((v, k) => (a.votes[k] += v)); again = true
      }
    }
  }
  return ts
}

/** A person sitting on a bike is one road user, not two. */
function mergeRiders(ts: Track[]): Track[] {
  const bikes = ts.filter(t => t.cls === 'bicycle' || t.cls === 'motorcycle')
  const drop = new Set<number>()
  for (const b of bikes) {
    const at = new Map(b.pts.map(p => [p.t, p]))
    for (const p of ts) {
      if (p.cls !== 'person' || drop.has(p.id)) continue
      let n = 0, on = 0
      for (const q of p.pts) {
        const k = at.get(q.t)
        if (!k) continue
        n++
        const feet = q.y + q.h / 2
        if (Math.abs(q.x - k.x) < k.w * 0.6 && feet > k.y - k.h * 0.7 && feet < k.y + k.h * 0.75) on++
      }
      if (n >= 3 && on / n > 0.6 && n > p.pts.length * 0.4) {
        drop.add(p.id)
        // Grow the bike box upwards to include its rider, so height-based reasoning stays right.
        const m = new Map(p.pts.map(q => [q.t, q]))
        for (const k of b.pts) {
          const q = m.get(k.t)
          if (!q) continue
          const top = Math.min(k.y - k.h / 2, q.y - q.h / 2), bot = Math.max(k.y + k.h / 2, q.y + q.h / 2)
          k.y = (top + bot) / 2; k.h = bot - top
        }
      }
    }
  }
  return ts.filter(t => !drop.has(t.id))
}
