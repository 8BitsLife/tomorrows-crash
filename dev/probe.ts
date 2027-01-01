import { readFileSync } from 'node:fs'
import { unpack } from '../src/vision/analyse'
import { track } from '../src/core/tracker'
import { autoCamera, buildAgents, estimateSpeedup } from '../src/core/scene'
import { Sim } from '../src/core/sim'
import { EV_STRIDE } from '../src/core/types'
const f = unpack(JSON.parse(readFileSync(`public/samples/${process.argv[2]}.json`, 'utf8')))
const ts = track(f)
console.log('frames', f.frames.length, 'dets', f.frames.reduce((a, b) => a + b.dets.length, 0), 'tracks', ts.length)
let q = performance.now()
const { cam, error, samples } = autoCamera(ts, f.w / f.h)
console.log('cam', { pitch: +(cam.pitch * 57.3).toFixed(1), roll: +(cam.roll * 57.3).toFixed(1), h: +cam.height.toFixed(1), f: +cam.f.toFixed(2) }, 'err', error.toFixed(4), 'n', samples, (performance.now() - q | 0) + 'ms')
const sp = +(process.argv[3] ?? 0) || estimateSpeedup(ts, cam)
const { agents, parked, dropped } = buildAgents(ts, cam, sp)
console.log('speedup', sp, 'agents', agents.length, 'parked', parked, 'dropped', dropped)
if (process.argv[4]) for (const a of agents) { const v = [...a.v]; console.log(a.id, a.cls.padEnd(10), 't', a.seen0.toFixed(1), '-', a.seen1.toFixed(1), 'len', (a.s.at(-1)! - a.s[0]).toFixed(1), 'vmax', (Math.max(...v) * 3.6).toFixed(0), 'vmean', (v.reduce((x, y) => x + y, 0) / v.length * 3.6).toFixed(0), 'brk', a.brakes.length, 'from', a.px[0].toFixed(0), a.py[0].toFixed(0)) }
q = performance.now()
const sim = new Sim(agents, [], { care: 1 })
console.log('excluded pairs', sim.excluded.size, [...sim.excluded].map(k => agents[Math.floor(k / agents.length)].id + '-' + agents[k % agents.length].id).slice(0, 60).join(' '), (performance.now() - q | 0) + 'ms')
q = performance.now(); let c = 0, runs = 0, harm = 0; const pair = new Map<string, number>(), N = +(process.argv[5] ?? 300)
for (let r = 1; r <= N; r++) { const e = sim.run(r); if (e.length) runs++; for (let i = 0; i < e.length; i += EV_STRIDE) { c++; harm += e[i + 11]; const k = agents[e[i + 2]].cls + agents[e[i + 2]].id + '×' + agents[e[i + 3]].cls + agents[e[i + 3]].id; pair.set(k, (pair.get(k) ?? 0) + 1) } }
console.log('per 10k:', Math.round(c / N * 1e4), 'runs', Math.round(runs / N * 1e4), 'harm', Math.round(harm / N * 1e4), ((performance.now() - q) / N).toFixed(2) + 'ms/run')
console.log([...pair].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => k + ':' + v).join('  '))
