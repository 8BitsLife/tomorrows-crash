/** Deterministic noise addressed by (run, agent, channel), so a replay is fully described by its number
 *  and adding a speed breaker never reshuffles anyone else's luck. */
export function hash(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 0x165667b1, 0x27d4eb2f)
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d)
  h ^= h >>> 12; h = Math.imul(h, 0x297a2d39)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}
export function gauss(a: number, b: number, c: number): number {
  const u = Math.max(1e-9, hash(a, b, c)), v = hash(a, b, c + 0x1000)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307 * v)
}
