import { readFileSync } from 'node:fs'
import { unpack } from '../src/vision/analyse'
import { track } from '../src/core/tracker'
import { autoCamera, buildAgents, estimateSpeedup } from '../src/core/scene'
import { Sim } from '../src/core/sim'
import { EV_STRIDE } from '../src/core/types'
const f = unpack(JSON.parse(readFileSync(`public/samples/${process.argv[2]}.json`, 'utf8'))), ts = track(f), { cam } = autoCamera(ts, f.w / f.h), { agents } = buildAgents(ts, cam, estimateSpeedup(ts, cam))
const F = process.argv[4] ? process.argv[4].split(',') : null
const base = new Sim(agents, [], { care: 1 })
const s = F ? new Sim(agents, [{ id: 'x', kind: F[0] as any, x: +F[1], y: +F[2], angle: +F[3], size: 9 }], { care: 1 }, [...base.excluded]) : base, why = new Map<string, number>(); let shown = 0, tot = 0
for (let r = 1; r < (+process.argv[3] || 600); r++) { const e = s.run(r); for (let i = 0; i < e.length; i += EV_STRIDE) {
  const a = e[i + 2], b = e[i + 3]; tot++
  const ex = s.explain(r, a, b); for (const x of ex) { const k = agents[x.who].cls + ' ' + x.what; why.set(k, (why.get(k) ?? 0) + 1) }
  if (!ex.length) why.set('none', (why.get('none') ?? 0) + 1)
  if (shown++ < 5) { const T: any = {}; s.run(r, false, T); const tr = T.out, k1 = Math.round((e[i + 1] - tr.t0) / 0.1)
    console.log('run', r, agents[a].cls, agents[a].id, agents[b].cls, agents[b].id, 'speed', e[i + 10].toFixed(1), ex.map(x => agents[x.who].cls + ':' + x.what + ':' + x.amount.toFixed(2)).join(' '))
    for (let k = k1 - 40; k <= k1; k += 4) { const g = (z: number) => { const o = (k * agents.length + z) * 4, p = o - agents.length * 4, d = tr.data; return `(${d[o].toFixed(1)},${d[o + 1].toFixed(1)}) ${(Math.hypot(d[o] - d[p], d[o + 1] - d[p + 1]) * 36).toFixed(0)}km/h s${d[o + 3]}` }; console.log('  ', ((k - k1) / 10).toFixed(1), g(a), ' | ', g(b)) } }
} }
console.log(tot, Object.fromEntries(why))
