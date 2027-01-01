import { readFileSync } from 'node:fs'
import { unpack } from '../src/vision/analyse'
import { track } from '../src/core/tracker'
import { autoCamera, calibrationSamples } from '../src/core/scene'
import { calError, groundCentre, boxOf, toGround } from '../src/core/camera'
import { DIMS } from '../src/core/types'
const f = unpack(JSON.parse(readFileSync(`public/samples/${process.argv[2]}.json`, 'utf8')))
const ts = track(f), asp = f.w / f.h
for (const t of ts.slice(0, 40)) console.log(t.id, t.cls, t.pts.length, 't', t.pts[0].t.toFixed(1), t.pts.at(-1)!.t.toFixed(1), 'from', t.pts[0].x.toFixed(2), t.pts[0].y.toFixed(2), 'to', t.pts.at(-1)!.x.toFixed(2), t.pts.at(-1)!.y.toFixed(2), 'wh', t.pts[t.pts.length >> 1].w.toFixed(3), t.pts[t.pts.length >> 1].h.toFixed(3))
const { cam } = autoCamera(ts, asp), S = calibrationSamples(ts)
for (const s of S.filter((_, i) => i % Math.ceil(S.length / 25) === 0)) {
  const a = toGround(cam, s.u0, s.v0)!, b = toGround(cam, s.u1, s.v1)!; const h = Math.hypot(b.x - a.x, b.y - a.y) > .2 ? Math.atan2(b.y - a.y, b.x - a.x) : Math.PI / 2
  const g = groundCentre(cam, s.cx, s.bottom, h, s.cls)!, B = boxOf(cam, g.x, g.y, h, s.cls)
  console.log(s.cls, 'at', s.cx.toFixed(2), s.bottom.toFixed(2), 'g', g.x.toFixed(1), g.y.toFixed(1), 'hd', (h * 57.3 | 0), 'h', s.h.toFixed(3), '→', (B[3] - B[1]).toFixed(3), 'w', s.w.toFixed(3), '→', (B[2] - B[0]).toFixed(3))
}
for (const p of [4, 7, 10, 13, 16, 20, 30, 40]) { let best = 9, bc: any; for (let h = 5; h < 90; h *= 1.06) for (let ff = .6; ff < 14; ff *= 1.06) { const c = { pitch: p / 57.3, roll: 0, height: h, f: ff, aspect: asp }, e = calError(c, S); if (e < best) { best = e; bc = c } } console.log('pitch', p, best.toFixed(4), 'h', bc.height.toFixed(1), 'f', bc.f.toFixed(2)) }
import { findQueues } from '../src/core/scene'
const Q = findQueues(ts, asp), ds = Q.map(q => { const a = toGround(cam, q.u0, q.v0)!, b = toGround(cam, q.u1, q.v1)!; return Math.hypot(a.x - b.x, a.y - b.y) }).sort((a, b) => a - b)
console.log('queues', Q.length, 'spacing', ds.filter((_, i) => i % Math.ceil(ds.length / 12) === 0).map(d => d.toFixed(1)).join(' '))
console.log('ped speeds'); 
