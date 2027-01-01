import { Cam, Cls, DIMS } from './types'

export interface Vec2 { x: number; y: number }

/** Normalised image point (0..1, 0..1) to road position in metres. Null when it is above the horizon. */
export function toGround(cam: Cam, u: number, v: number): Vec2 | null {
  let xc = (u - 0.5) / cam.f
  let yc = ((v - 0.5) / cam.aspect) / cam.f
  if (cam.roll) {
    const c = Math.cos(cam.roll), s = Math.sin(cam.roll)
    const x = xc * c + yc * s, y = -xc * s + yc * c
    xc = x; yc = y
  }
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  const dz = -yc * cp - sp
  if (dz > -0.004) return null
  const t = cam.height / -dz
  return { x: xc * t, y: (cp - yc * sp) * t }
}

/** World point (metres, z up) to normalised image point. */
export function toImage(cam: Cam, x: number, y: number, z: number): { u: number; v: number; d: number } {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
  const dz = z - cam.height
  const d = y * cp - dz * sp
  const down = -y * sp - dz * cp
  let xc = x / d, yc = down / d
  if (cam.roll) {
    const c = Math.cos(cam.roll), s = Math.sin(cam.roll)
    const a = xc * c - yc * s, b = xc * s + yc * c
    xc = a; yc = b
  }
  return { u: 0.5 + xc * cam.f, v: 0.5 + yc * cam.f * cam.aspect, d }
}

/** Outline points per class as [along, across, up] in metres. A real car has a short roof set back
 *  from its nose and mirrors wider than its body, and that decides how tall and wide it looks. */
const SHAPES = {} as Record<Cls, number[][]>
const mirror = (p: number[][]) => p.flatMap(([a, w, z]) => (w ? [[a, w, z], [a, -w, z]] : [[a, w, z]]))
SHAPES.car = mirror([[-2.1, 0.8, 0], [2.0, 0.8, 0], [-2.2, 0.85, 0.5], [2.2, 0.8, 0.5], [-2.1, 0.8, 0.95], [1.9, 0.75, 0.75], [0.75, 0.98, 1.0], [-1.2, 0.6, 1.47], [0.2, 0.6, 1.47]])
SHAPES.person = mirror([[-0.2, 0.2, 0], [0.25, 0.2, 0], [0, 0.26, 1.35], [0, 0.1, 1.72]])
SHAPES.bicycle = mirror([[-0.9, 0.05, 0], [0.9, 0.05, 0], [0.4, 0.3, 1.05], [0, 0.25, 1.4], [0, 0.1, 1.72]])
SHAPES.motorcycle = mirror([[-0.9, 0.1, 0], [0.95, 0.1, 0], [0.5, 0.38, 1.05], [-0.2, 0.28, 1.35], [-0.1, 0.12, 1.65]])
for (const c of ['bus', 'truck'] as const) { const [L, W, H] = DIMS[c]; SHAPES[c] = mirror([[-L / 2, W / 2, 0], [L / 2, W / 2, 0], [-L / 2, W / 2, H], [L / 2, W / 2, H]]) }

/** Image box (left, top, right, bottom) of a road user standing on the road. */
export function boxOf(cam: Cam, x: number, y: number, heading: number, cls: Cls): [number, number, number, number] {
  const c = Math.cos(heading), s = Math.sin(heading)
  // Same sums as toImage, written out because calibration calls this millions of times.
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cr = Math.cos(cam.roll), sr = Math.sin(cam.roll), fv = cam.f * cam.aspect, S = SHAPES[cls]
  let l = 1e9, t = 1e9, r = -1e9, b = -1e9
  for (let i = 0; i < S.length; i++) {
    const q = S[i], px = x + q[0] * c - q[1] * s, py = y + q[0] * s + q[1] * c, dz = q[2] - cam.height
    const d = py * cp - dz * sp
    if (d < 0.1) return [0, 0, 1, 1]
    const xc = px / d, yc = (-py * sp - dz * cp) / d, u = 0.5 + (xc * cr - yc * sr) * cam.f, v = 0.5 + (xc * sr + yc * cr) * fv
    if (u < l) l = u
    if (u > r) r = u
    if (v < t) t = v
    if (v > b) b = v
  }
  return [l, t, r, b]
}

/** Road position whose solid block best explains a detection box. */
export function groundCentre(cam: Cam, cx: number, bottom: number, heading: number, cls: Cls): Vec2 | null {
  let u = cx, v = bottom
  let g = toGround(cam, u, v)
  if (!g) return null
  for (let i = 0; i < 5; i++) {
    const b = boxOf(cam, g.x, g.y, heading, cls)
    u += cx - (b[0] + b[2]) / 2
    v += bottom - b[3]
    const n = toGround(cam, u, v)
    if (!n) return g
    g = n
  }
  return g
}

export interface CalSample { cls: Cls; cx: number; top: number; bottom: number; w: number; h: number
  /** Image position of the same road user shortly before and after, for its direction of travel. */
  u0: number; v0: number; u1: number; v1: number; weight: number }

/** Two cars waiting one behind the other, as image points where they touch the road. */
export interface Queue { u0: number; v0: number; u1: number; v1: number }
const HEADWAY = 7 // metres from nose to nose in a stopped queue

function queueError(cam: Cam, qs: Queue[]): number {
  let e = 0
  for (const q of qs) {
    const a = toGround(cam, q.u0, q.v0), b = toGround(cam, q.u1, q.v1)
    if (!a || !b) { e += 1; continue }
    const r = Math.log(Math.max(0.1, Math.hypot(a.x - b.x, a.y - b.y)) / HEADWAY)
    e += (r * r) / (r * r + 0.08)
  }
  return e / qs.length
}

/** How badly a camera explains the sizes of everyday things. Lower is better. */
export function calError(cam: Cam, samples: CalSample[]): number {
  let e = 0, n = 0
  for (const s of samples) {
    const a = toGround(cam, s.u0, s.v0), b = toGround(cam, s.u1, s.v1)
    if (!a || !b) { e += 2 * s.weight; n += s.weight; continue }
    const dx = b.x - a.x, dy = b.y - a.y
    const heading = Math.hypot(dx, dy) > 0.2 ? Math.atan2(dy, dx) : Math.PI / 2
    const g = groundCentre(cam, s.cx, s.bottom, heading, s.cls)
    if (!g) { e += 2 * s.weight; n += s.weight; continue }
    const box = boxOf(cam, g.x, g.y, heading, s.cls)
    const eh = Math.log(Math.max(1e-4, box[3] - box[1]) / s.h)
    const ew = Math.log(Math.max(1e-4, box[2] - box[0]) / s.w)
    // People swing their arms and legs, so their box width says little.
    const kw = s.cls === 'person' ? 0.05 : 1
    // Half-hidden road users look far too small. Beyond about 25% off, a sample stops pulling.
    const hub = (r: number) => (r * r) / (r * r + 0.03)
    e += s.weight * (hub(eh) + kw * hub(ew)); n += s.weight * (1 + kw)
  }
  const pf = Math.log(cam.f / 1.1), pr = cam.roll
  return e / Math.max(1e-6, n) + 0.006 * pf * pf + 4 * pr * pr
}

/** Finds the camera from the traffic itself: nobody has to mark anything on the road. */
export function calibrate(samples: CalSample[], aspect: number, queues: Queue[] = []): { cam: Cam; error: number } {
  const unpack = (p: number[]): Cam => ({
    pitch: Math.min(1.5, Math.max(0.03, p[0])),
    height: Math.exp(Math.min(5, Math.max(0.3, p[1]))),
    f: Math.exp(Math.min(2.4, Math.max(-0.7, p[2]))),
    roll: Math.max(-0.3, Math.min(0.3, p[3])), aspect,
  })
  const wq = queues.length >= 4 ? 0.45 : 0
  const cost = (p: number[]) => calError(unpack(p), samples) + (wq && wq * queueError(unpack(p), queues))
    + 10 * (Math.max(0, 0.03 - p[0]) + Math.max(0, p[0] - 1.5) + Math.max(0, p[1] - 5) + Math.max(0, 0.3 - p[1]))
  let best: number[] = [0.4, 2.3, 0, 0], bestE = Infinity
  for (const pitch of [0.12, 0.3, 0.55, 0.85])
    for (const h of [1.6, 2.3, 3, 3.7, 4.3])
      for (const f of [-0.1, 0.5, 1.1, 1.7]) {
        const p = [pitch, h, f, 0], e = cost(p)
        if (e < bestE) { bestE = e; best = p }
      }
  for (const step of [[0.15, 0.4, 0.3, 0.03], [0.05, 0.15, 0.15, 0.04], [0.02, 0.05, 0.05, 0.01]]) {
    const r = nelderMead(cost, best, step, 220)
    best = r.x; bestE = r.f
  }
  return { cam: unpack(best), error: calError(unpack(best), samples) }
}

function nelderMead(fn: (p: number[]) => number, x0: number[], step: number[], iters: number) {
  const n = x0.length
  let S = [x0, ...step.map((d, i) => x0.map((v, j) => (i === j ? v + d : v)))].map(x => ({ x, f: fn(x) }))
  for (let k = 0; k < iters; k++) {
    S.sort((a, b) => a.f - b.f)
    const w = S[n]
    const c = x0.map((_, j) => S.slice(0, n).reduce((q, p) => q + p.x[j], 0) / n)
    const at = (a: number) => { const x = c.map((v, j) => v + a * (w.x[j] - v)); return { x, f: fn(x) } }
    const r = at(-1)
    if (r.f < S[0].f) { const e = at(-2); S[n] = e.f < r.f ? e : r }
    else if (r.f < S[n - 1].f) S[n] = r
    else {
      const q = at(0.5)
      if (q.f < w.f) S[n] = q
      else S = S.map((p, i) => { if (!i) return p; const x = p.x.map((v, j) => S[0].x[j] + 0.5 * (v - S[0].x[j])); return { x, f: fn(x) } })
    }
  }
  S.sort((a, b) => a.f - b.f)
  return S[0]
}
