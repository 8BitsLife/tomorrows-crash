import { readFileSync } from 'node:fs'
import { unpack } from '../src/vision/analyse'
import { track } from '../src/core/tracker'
import { autoCamera, buildAgents, estimateSpeedup } from '../src/core/scene'
import { Sim } from '../src/core/sim'
import { EV_STRIDE } from '../src/core/types'
const f = unpack(JSON.parse(readFileSync(`public/samples/${process.argv[2]}.json`, 'utf8')))
const ts = track(f); const { cam } = autoCamera(ts, f.w / f.h)
const { agents } = buildAgents(ts, cam, +(process.argv[3] ?? 0) || estimateSpeedup(ts, cam))
const s = new Sim(agents, [], { care: 1 }), kind = new Map<string, number>()
const N = 150, seen = new Set<string>()
for (let r = 1; r <= N; r++) { const e = s.run(r); for (let i = 0; i < e.length; i += EV_STRIDE) {
  const [, t, a, b, ax, ay, ah, bx, by, bh, sp] = e.slice(i, i + 13), A = agents[a], B = agents[b], d = Math.abs(Math.cos(ah - bh)), side = Math.abs(-(bx - ax) * Math.sin(ah) + (by - ay) * Math.cos(ah))
  const k = (A.cls === 'person' || B.cls === 'person' ? 'ped' : 'veh') + (d > .85 ? (Math.cos(ah - bh) > 0 ? (side < 1.2 ? ' rear' : ' sideswipe') : ' headon') : ' cross')
  kind.set(k, (kind.get(k) ?? 0) + 1); const p = a + '-' + b
  if (!seen.has(p) && seen.size < 45) { seen.add(p); const w = (z: typeof A) => `${z.cls}${z.id}[${z.seen0.toFixed(0)}-${z.seen1.toFixed(0)}s n${ts.find(q => q.id === z.id)!.pts.length} s${(ts.find(q => q.id === z.id)!.pts.reduce((m, q) => m + q.s, 0) / ts.find(q => q.id === z.id)!.pts.length).toFixed(2)} len${(z.s.at(-1)! - z.s[0]).toFixed(0)}]`
    console.log(k.padEnd(14), 't', t.toFixed(1), 'v', sp.toFixed(1), w(A), w(B), 'at', ax.toFixed(0), ay.toFixed(0)) }
} }
console.log(Object.fromEntries([...kind].map(([k, v]) => [k, +(v / N).toFixed(2)])))
