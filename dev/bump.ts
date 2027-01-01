// Tries a speed breaker at many spots across the busiest car paths of a sample.
import { readFileSync } from 'node:fs'
import { unpack } from '../src/vision/analyse'
import { track } from '../src/core/tracker'
import { autoCamera, buildAgents, estimateSpeedup } from '../src/core/scene'
import { Sim } from '../src/core/sim'
import { EV_STRIDE, Fix } from '../src/core/types'
const f = unpack(JSON.parse(readFileSync(`public/samples/${process.argv[2]}.json`, 'utf8'))), ts = track(f), { cam } = autoCamera(ts, f.w / f.h), { agents } = buildAgents(ts, cam, estimateSpeedup(ts, cam))
const base = new Sim(agents, [], { care: 1 }), N = 1500
const go = (s: Sim) => { let n = 0, h = 0; for (let r = 1; r <= N; r++) { const e = s.run(r); for (let i = 0; i < e.length; i += EV_STRIDE) { n++; h += e[i + 11] } } return [n / N * 1e4 | 0, h / N * 1e4 | 0] }
console.log('none', go(base))
const cars = agents.filter(a => a.cls === 'car')
for (const c of cars.filter((_, i) => i % Math.ceil(cars.length / 3) === 0)) for (let q = 0.2; q < 0.85; q += 0.1) {
  const i = Math.floor(c.px.length * q), o = []
  for (const kind of ['breaker', 'rumble', 'stop'] as const) o.push(kind, go(new Sim(agents, [{ id: 'x', kind, x: c.px[i], y: c.py[i], angle: c.ph[i] + Math.PI / 2, size: 9 }], { care: 1 }, [...base.excluded])).join('/'))
  console.log('car', c.id, q.toFixed(1), c.px[i].toFixed(0), c.py[i].toFixed(0), o.join(' '))
}
