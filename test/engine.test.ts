import { describe, expect, it } from 'vitest'
import { calibrate, CalSample, boxOf, toGround, toImage } from '../src/core/camera'
import { assemble } from '../src/core/scene'
import { harmAt, Sim } from '../src/core/sim'
import { Agent, Cam, Cls, EV_STRIDE, Fix } from '../src/core/types'

const drive = (id: number, cls: Cls, t0: number, T: number, pos: (t: number) => [number, number]): Agent => {
  const X: number[] = [], Y: number[] = []
  for (let t = 0; t <= T; t += 0.1) { const p = pos(t); X.push(p[0]); Y.push(p[1]) }
  return assemble(id, cls, t0, X, Y)!
}
/** A car brakes for someone on a crossing, waits, then goes. */
const yielding = () => {
  const s: number[] = [0]; let v = 11
  for (let t = 0; t < 14; t += 0.1) {
    const p = s[s.length - 1]
    if (t < 9 ) { const d = Math.max(0, 40 - p); v = Math.min(v, Math.sqrt(2 * 2.4 * d)) } else v = Math.min(11, v + 0.2)
    s.push(p + v * 0.1)
  }
  return [
    drive(1, 'car', 0, 13, t => [s[Math.round(t * 10)] - 43, 0]),
    drive(2, 'person', 0, 9, t => [0.5, -7 + 1.35 * t]),
  ]
}
const rate = (sim: Sim, n = 3000) => { let c = 0; for (let r = 1; r <= n; r++) c += sim.run(r).length / EV_STRIDE; return c / n }

describe('camera', () => {
  const cam: Cam = { pitch: 0.5, roll: 0.04, height: 12, f: 1.4, aspect: 16 / 9 }
  it('projects to the road and back', () => {
    const g = toGround(cam, 0.3, 0.7)!, p = toImage(cam, g.x, g.y, 0)
    expect(p.u).toBeCloseTo(0.3, 5); expect(p.v).toBeCloseTo(0.7, 5)
  })
  it('recovers the camera from the traffic alone', () => {
    const samples: CalSample[] = []
    for (let i = 0; i < 60; i++) {
      const cls: Cls = i % 2 ? 'car' : 'person', g = toGround(cam, 0.15 + 0.7 * ((i * 0.618) % 1), 0.3 + 0.6 * ((i * 0.37) % 1))!
      const h = i * 0.7, b = boxOf(cam, g.x, g.y, h, cls)
      const q0 = toImage(cam, g.x - Math.cos(h), g.y - Math.sin(h), 0), q1 = toImage(cam, g.x + Math.cos(h), g.y + Math.sin(h), 0)
      samples.push({ cls, cx: (b[0] + b[2]) / 2, top: b[1], bottom: b[3], w: b[2] - b[0], h: b[3] - b[1], u0: q0.u, v0: q0.v, u1: q1.u, v1: q1.v, weight: 1 })
    }
    const r = calibrate(samples, cam.aspect)
    const a = toGround(r.cam, 0.3, 0.8)!, b = toGround(r.cam, 0.7, 0.4)!, A = toGround(cam, 0.3, 0.8)!, B = toGround(cam, 0.7, 0.4)!
    const got = Math.hypot(a.x - b.x, a.y - b.y), want = Math.hypot(A.x - B.x, A.y - B.y)
    expect(Math.abs(got / want - 1)).toBeLessThan(0.08)
  })
})

describe('replays', () => {
  it('matches the published injury curve', () => {
    expect(harmAt(31 / 2.23694)).toBeCloseTo(0.5, 2); expect(harmAt(46 / 2.23694)).toBeCloseTo(0.9, 2)
  })
  it('is crash free when nothing is changed', () => {
    const sim = new Sim(yielding(), [], { care: 1 })
    expect(sim.excluded.size).toBe(0)
    expect(sim.run(0, true).length).toBe(0)
  })
  it('stays close to the film when nothing is changed', () => {
    const ag = yielding(), sim = new Sim(ag, [], { care: 1 }), tr: any = {}
    sim.run(0, true, tr)
    let worst = 0
    for (let k = 40; k < 120; k++) { const o = k * 2 * 4, t = -3 + k * 0.1, a = ag[0], q = Math.round((t - a.t0) * 10); if (tr.out.data[o + 3]) worst = Math.max(worst, Math.abs(tr.out.data[o] - (a.px[0] + a.s[q]))) }
    expect(worst).toBeLessThan(1.6)
  })
  it('gives the same answer for the same replay number', () => {
    const a = new Sim(yielding(), [], { care: 1 }), b = new Sim(yielding(), [], { care: 1 })
    for (const r of [5, 77, 901]) expect(a.run(r)).toEqual(b.run(r))
  })
  it('crashes sometimes, more when careless, less with a speed breaker', () => {
    const ag = yielding(), bump: Fix = { id: 'b', kind: 'breaker', x: -14, y: 0, angle: Math.PI / 2, size: 8 }
    const base = rate(new Sim(ag, [], { care: 1 })), wild = rate(new Sim(ag, [], { care: 2 })), fixed = rate(new Sim(ag, [bump], { care: 1 }))
    console.log({ base, wild, fixed })
    expect(base).toBeGreaterThan(0.003); expect(base).toBeLessThan(0.4)
    expect(wild).toBeGreaterThan(base); expect(fixed).toBeLessThan(base * 0.7)
  })
  it('ignores a speed breaker that nobody drives over', () => {
    const ag = yielding(), far: Fix = { id: 'b', kind: 'breaker', x: 0, y: 60, angle: 0, size: 8 }
    expect(rate(new Sim(ag, [far], { care: 1 }), 800)).toBe(rate(new Sim(ag, [], { care: 1 }), 800))
  })
  it('can say which slip caused a crash', () => {
    const sim = new Sim(yielding(), [], { care: 1 })
    let explained = 0, total = 0
    for (let r = 1; r < 3000 && total < 30; r++) { const e = sim.run(r); if (e.length) { total++; if (sim.explain(r, e[2], e[3]).length) explained++ } }
    console.log({ explained, total })
    expect(explained / total).toBeGreaterThan(0.7)
  })
})
