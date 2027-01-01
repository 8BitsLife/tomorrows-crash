import * as THREE from 'three'
import { Cls, DIMS } from '../core/types'

/** Extrudes a side profile (x along travel, y up) across the width, tapering towards the roof. */
function body(profile: [number, number][], width: number, taper: number, top: number): THREE.BufferGeometry {
  const pos: number[] = [], n = profile.length
  const half = (y: number) => (width / 2) * (1 - taper * Math.max(0, (y - top) / (1.0001 - top)))
  const maxY = Math.max(...profile.map(p => p[1]))
  const P = (i: number, side: number): [number, number, number] => { const [x, y] = profile[i % n]; return [x, y, side * half(y / maxY)] }
  const tri = (...v: [number, number, number][]) => v.forEach(p => pos.push(...p))
  // Every face is wound so that it points outwards, which depends on the direction the profile was drawn in.
  const ccw = profile.reduce((q, [x, y], i) => { const [x1, y1] = profile[(i + 1) % n]; return q + x * y1 - x1 * y }, 0) > 0
  const face = (out: THREE.Vector3, p: [number, number, number], q: [number, number, number], r: [number, number, number]) => {
    const A = new THREE.Vector3(...p), N = new THREE.Vector3(...q).sub(A).cross(new THREE.Vector3(...r).sub(A))
    N.dot(out) < 0 ? tri(p, r, q) : tri(p, q, r)
  }
  for (let i = 0; i < n; i++) {
    const a = P(i, -1), b = P(i + 1, -1), c = P(i + 1, 1), d = P(i, 1), k = ccw ? 1 : -1
    const out = new THREE.Vector3((b[1] - a[1]) * k, -(b[0] - a[0]) * k, 0)
    face(out, a, b, c); face(out, a, c, d)
  }
  const flat = THREE.ShapeUtils.triangulateShape(profile.map(p => new THREE.Vector2(...p)), [])
  for (const [a, b, c] of flat) for (const side of [1, -1]) face(new THREE.Vector3(0, 0, side), P(a, side), P(b, side), P(c, side))
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  return g
}
function join(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = []
  for (let p of parts) {
    if (p.index) p = p.toNonIndexed()
    p.computeVertexNormals()
    pos.push(...(p.attributes.position.array as any)); nor.push(...(p.attributes.normal.array as any))
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  return g
}
const wheel = (r: number, w: number, x: number, z: number) => new THREE.CylinderGeometry(r, r, w, 14).rotateX(Math.PI / 2).translate(x, r, z)

function rider(x: number, seat: number) {
  return [
    new THREE.CapsuleGeometry(0.17, 0.42, 4, 8).rotateZ(-0.25).translate(x, seat + 0.36, 0),
    new THREE.SphereGeometry(0.14, 10, 8).translate(x + 0.12, seat + 0.86, 0),
    new THREE.CapsuleGeometry(0.07, 0.42, 3, 6).rotateZ(0.9).translate(x + 0.2, seat, 0.13),
    new THREE.CapsuleGeometry(0.07, 0.42, 3, 6).rotateZ(0.9).translate(x + 0.2, seat, -0.13),
  ]
}

/** Low, simple shapes in metres. Forward is +x, up is +y. */
export function model(cls: Cls): THREE.BufferGeometry {
  const [L, W, H] = DIMS[cls], h = L / 2
  if (cls === 'car') return join([
    body([[-h, 0.32], [-h, 0.82], [-h + 0.35, 0.95], [-h + 0.85, 1.42], [0.35, 1.48], [1.1, 0.98], [h - 0.12, 0.8], [h, 0.55], [h, 0.32]], W, 0.24, 0.62),
    ...[-1.35, 1.35].flatMap(x => [wheel(0.33, 0.2, x, W / 2 - 0.1), wheel(0.33, 0.2, x, -W / 2 + 0.1)]),
  ])
  if (cls === 'bus') return join([
    body([[-h, 0.4], [-h, H], [h - 0.3, H], [h, H - 0.7], [h, 0.4]], W, 0.04, 0.8),
    ...[-3.2, 3.6].flatMap(x => [wheel(0.5, 0.3, x, W / 2 - 0.15), wheel(0.5, 0.3, x, -W / 2 + 0.15)]),
  ])
  if (cls === 'truck') return join([
    body([[-h, 0.7], [-h, H], [h - 2.1, H], [h - 2.1, 0.7]], W, 0, 0.9),
    body([[h - 1.95, 0.5], [h - 1.95, 2.3], [h - 0.7, 2.3], [h, 1.4], [h, 0.5]], W * 0.94, 0.08, 0.6),
    ...[-2.2, 2.4].flatMap(x => [wheel(0.48, 0.3, x, W / 2 - 0.15), wheel(0.48, 0.3, x, -W / 2 + 0.15)]),
  ])
  if (cls === 'motorcycle') return join([
    body([[-0.75, 0.55], [-0.8, 0.82], [0.1, 0.78], [0.35, 1.0], [0.55, 0.95], [0.4, 0.4], [-0.4, 0.35]], 0.34, 0.2, 0.5),
    wheel(0.3, 0.12, -0.66, 0), wheel(0.3, 0.12, 0.68, 0), ...rider(-0.2, 0.82),
  ])
  if (cls === 'bicycle') return join([
    new THREE.TorusGeometry(0.33, 0.035, 6, 20).translate(-0.52, 0.34, 0), new THREE.TorusGeometry(0.33, 0.035, 6, 20).translate(0.52, 0.34, 0),
    new THREE.CapsuleGeometry(0.03, 0.62, 3, 6).rotateZ(Math.PI / 2 + 0.3).translate(0.1, 0.72, 0),
    new THREE.CapsuleGeometry(0.03, 0.55, 3, 6).rotateZ(0.7).translate(-0.05, 0.55, 0), ...rider(-0.15, 0.9),
  ])
  return join([
    new THREE.CapsuleGeometry(0.19, 0.42, 4, 10).translate(0, 1.13, 0), new THREE.SphereGeometry(0.135, 12, 10).translate(0.02, 1.62, 0),
    new THREE.CapsuleGeometry(0.075, 0.66, 3, 8).rotateZ(0.24).translate(0.1, 0.42, 0.08), new THREE.CapsuleGeometry(0.075, 0.66, 3, 8).rotateZ(-0.24).translate(-0.1, 0.42, -0.08),
  ])
}

const stripes = (a: string, b: string, n: number) => {
  const c = document.createElement('canvas'); c.width = 512; c.height = 64
  const g = c.getContext('2d')!; g.fillStyle = a; g.fillRect(0, 0, 512, 64); g.fillStyle = b
  const w = 512 / n
  for (let i = 0; i < n; i += 1) { g.beginPath(); g.moveTo(i * w, 0); g.lineTo(i * w + w / 2, 0); g.lineTo(i * w + w, 64); g.lineTo(i * w + w / 2, 64); g.fill() }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 8; return t
}

/** Road furniture. Local +x runs across the road for `size` metres. */
export function fixMesh(kind: string, size: number): THREE.Group {
  const g = new THREE.Group()
  const flat = (w: number, d: number, m: THREE.Material, z = 0, y = 0.03) => { const p = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), m); p.position.set(0, y, z); g.add(p); return p }
  // Everything joins the transparent pass so it is painted after the video.
  if (kind === 'breaker') {
    const seg = 16, depth = 1.6, pos: number[] = [], uv: number[] = [], idx: number[] = []
    for (let i = 0; i <= seg; i++) for (const s of [0, 1]) {
      const q = i / seg
      pos.push((s - 0.5) * size, 0.02 + 0.2 * Math.sin(Math.PI * q) ** 1.3, (q - 0.5) * depth); uv.push(s * Math.round(size / 1.5) / Math.round(size / 1.5), q)
    }
    for (let i = 0; i < seg; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3) }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx); geo.computeVertexNormals()
    const mat = new THREE.MeshLambertMaterial({ map: stripes('#FFC72C', '#1B1D20', Math.max(3, Math.round(size / 1.1))), side: THREE.DoubleSide, transparent: true })
    const hump = new THREE.Mesh(geo, mat); hump.renderOrder = 2; g.add(hump)
    flat(size + 0.3, depth + 0.7, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }), 0, 0.012)
  } else if (kind === 'rumble') {
    for (let i = -2; i <= 2; i++) flat(size, 0.28, new THREE.MeshBasicMaterial({ color: 0xffc72c, transparent: true }), i * 0.75)
  } else if (kind === 'stop') {
    flat(size, 0.55, new THREE.MeshBasicMaterial({ color: 0xf6f8fb, transparent: true }))
    const c = document.createElement('canvas'); c.width = 512; c.height = 256
    const x = c.getContext('2d')!; x.fillStyle = '#f6f8fb'; x.font = '700 220px "Overpass Variable", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('STOP', 256, 140)
    const t = new THREE.CanvasTexture(c); t.anisotropy = 8
    flat(3, 3, new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }), 2.4)
  } else {
    const ring = new THREE.Mesh(new THREE.RingGeometry(size - 0.25, size, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffc72c, side: THREE.DoubleSide, transparent: true }))
    ring.position.y = 0.04; g.add(ring)
    const disc = new THREE.Mesh(new THREE.CircleGeometry(size, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0.2, depthWrite: false }))
    disc.position.y = 0.03; g.add(disc)
  }
  return g
}
