import { Sim } from './sim'
import type { Agent, Fix, SimParams } from './types'

let sim: Sim | null = null
onmessage = (e: MessageEvent<{ setup: { agents: Agent[] | null; fixes: Fix[]; params: SimParams; excluded: number[] } | null; from: number; to: number }>) => {
  const { setup, from, to } = e.data
  // Without new agents, only the road or the mood changed, so the last simulation's groundwork still holds.
  if (setup) sim = setup.agents ? new Sim(setup.agents, setup.fixes, setup.params, setup.excluded) : new Sim(sim!.agents, setup.fixes, setup.params, undefined, sim!)
  const out: number[] = []
  for (let r = from; r < to; r++) for (const v of sim!.run(r)) out.push(v)
  const f = Float32Array.from(out)
  postMessage(f, { transfer: [f.buffer] })
}
