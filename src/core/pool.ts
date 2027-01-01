import type { Agent, Fix, SimParams } from './types'

interface Task { key: number; agents: Agent[]; fixes: Fix[]; params: SimParams; excluded: number[]; from: number; to: number; live: () => boolean; done: (ev: Float32Array) => void; skip: () => void }

/** Spreads replays over every spare processor core. */
export class Pool {
  readonly size = Math.max(2, Math.min(12, (navigator.hardwareConcurrency || 4) - 2))
  private idle: Worker[] = []
  private queue: Task[] = []
  private busy = new Map<Worker, Task>()
  private known = new Map<Worker, number>()
  private has = new Map<Worker, Agent[]>()
  private keys = 0

  constructor() {
    for (let i = 0; i < this.size; i++) {
      const w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = e => { const t = this.busy.get(w)!; this.busy.delete(w); this.idle.push(w); t.live() ? t.done(e.data) : t.skip(); this.pump() }
      this.idle.push(w)
    }
  }
  private pump() {
    while (this.idle.length && this.queue.length) {
      const t = this.queue.shift()!
      if (!t.live()) { t.skip(); continue }
      const w = this.idle.pop()!
      this.busy.set(w, t)
      const setup = this.known.get(w) === t.key ? null : { agents: this.has.get(w) === t.agents ? null : t.agents, fixes: t.fixes, params: t.params, excluded: t.excluded }
      this.known.set(w, t.key); this.has.set(w, t.agents)
      w.postMessage({ setup, from: t.from, to: t.to })
    }
  }
  /** Makes every worker rebuild from scratch, for when the list of ignored pairs changes. */
  forget() { this.has.clear() }
  /** Runs replays from..to and hands back crashes as they come in. Resolves false if it was superseded. */
  run(o: { agents: Agent[]; fixes: Fix[]; params: SimParams; excluded: number[]; from: number; to: number; chunk?: number; live?: () => boolean; onChunk?: (ev: Float32Array, runs: number) => void }): Promise<boolean> {
    const key = ++this.keys, chunk = o.chunk ?? 200, live = o.live ?? (() => true)
    return new Promise(ok => {
      let open = 0
      const close = () => { if (--open === 0) ok(live()) }
      for (let a = o.from; a < o.to; a += chunk) {
        const b = Math.min(o.to, a + chunk); open++
        this.queue.push({ key, agents: o.agents, fixes: o.fixes, params: o.params, excluded: o.excluded, from: a, to: b, live, done: ev => { o.onChunk?.(ev, b - a); close() }, skip: close })
      }
      this.pump()
    })
  }
}
