// dev/grid.ts sample kind angle size x,y x,y ...   tries one road change at exact places
import { readFileSync } from 'node:fs'
import { unpack } from '../src/vision/analyse'
import { track } from '../src/core/tracker'
import { autoCamera, buildAgents, estimateSpeedup } from '../src/core/scene'
import { Sim } from '../src/core/sim'
import { EV_STRIDE } from '../src/core/types'
const [name, kind, angle, size, ...pts] = process.argv.slice(2)
const f = unpack(JSON.parse(readFileSync(`public/samples/${name}.json`, 'utf8'))), ts = track(f), { cam } = autoCamera(ts, f.w / f.h), { agents } = buildAgents(ts, cam, estimateSpeedup(ts, cam))
const base = new Sim(agents, [], { care: 1 }), N = 3000
const go = (s: Sim) => { let n = 0, h = 0, ped = 0, v = 0; for (let r = 1; r <= N; r++) { const e = s.run(r); for (let i = 0; i < e.length; i += EV_STRIDE) { n++; h += e[i + 11]; if (e[i + 11]) { ped++; v += e[i + 10] } } } return `all ${n / N * 1e4 | 0} exposed ${ped / N * 1e4 | 0} harm ${h / N * 1e4 | 0} mean ${(v / ped * 3.6).toFixed(0)}km/h` }
console.log('none', go(base))
for (const p of pts) { const [x, y] = p.split(',').map(Number); const s = new Sim(agents, [{ id: 'x', kind: kind as any, x, y, angle: +angle, size: +size }], { care: 1 }, [...base.excluded]); console.log(p, go(s), 'crossed by', (s as any).cross.filter((c: any[]) => c.length).length) }
