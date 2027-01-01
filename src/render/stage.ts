import * as THREE from 'three'
import { toGround } from '../core/camera'
import { observed } from '../core/scene'
import type { Trace } from '../core/sim'
import { Agent, Cam, CLASSES, DT, EV_STRIDE, Fix, FixKind, isExposed } from '../core/types'
import { hash } from '../core/rng'
import { fixMesh, model } from './models'

export type View = 'video' | 'orbit' | 'top'
export interface Inset { l: number; r: number; t: number; b: number }
export interface ReplayShow { trace: Trace; a: number; b: number; tCrash: number; x: number; y: number }
interface GhostKey { cls: number; slot: number }

const MAX_EVENTS = 520, PER_PAIR = 70
const CAMU = `
  uniform vec4 uCam; uniform vec4 uCamB; uniform float uAspect;
  // Road position to image position, matching core/camera.ts
  vec3 toImage(vec3 p){
    float cp=cos(uCam.x), sp=sin(uCam.x); float X=p.x, Y=-p.z, dz=p.y-uCam.y;
    float d=Y*cp-dz*sp; float down=-Y*sp-dz*cp; float x=X/d, y=down/d;
    float c=cos(uCam.w), s=sin(uCam.w);
    return vec3(.5+(x*c-y*s)*uCam.z, .5+(x*s+y*c)*uCam.z*uAspect, d);
  }`

const ghostVert = `
  attribute vec4 aInfo; // birth, death, clip time, strength
  uniform float uNow, uClip, uAll, uScale, uSpan;
  varying float vA; varying vec3 vN; varying vec3 vV; varying float vUp;
  void main(){
    float age=uNow-aInfo.x, dying=aInfo.y>0. ? clamp((uNow-aInfo.y)/1.1,0.,1.) : 0.;
    float born=smoothstep(0.,.35,age);
    float dt=(uClip-aInfo.z)/uSpan;
    float near=exp(-dt*dt*(dt<0.?9.:1.6));
    float pop=1.+1.8*exp(-max(age,0.)*5.)*step(0.,age);
    vA=aInfo.w*born*(1.-dying)*mix(near, max(uAll*.6, near), step(.001,uAll))*uScale*pop;
    vec3 p=position; p.y*=1.+dying*.4;
    vec4 w=modelMatrix*instanceMatrix*vec4(p,1.); w.y+=dying*dying*5.;
    vec4 mv=viewMatrix*w; vV=normalize(-mv.xyz);
    vN=normalize(mat3(viewMatrix)*mat3(modelMatrix)*mat3(instanceMatrix)*normal);
    vUp=position.y;
    gl_Position = vA<.004 ? vec4(2.,2.,2.,1.) : projectionMatrix*mv;
  }`
const ghostFrag = `
  uniform vec3 uCore, uRim; varying float vA; varying vec3 vN; varying vec3 vV; varying float vUp;
  void main(){
    float f=1.-abs(dot(normalize(vN),normalize(vV)));
    float rim=pow(f,2.4);
    gl_FragColor=vec4(mix(uCore,uRim,rim)*(.05+1.15*rim)*vA, 1.);
  }`

/** Draws the video, the road rebuilt from it, and everything that might have happened there. */
export class Stage {
  readonly renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(50, 1, 0.3, 1500)
  private videoTex?: THREE.VideoTexture
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private ground: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private heat: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private heatTex: THREE.DataTexture
  private heatBox = [0, 0, 1, 1]
  private geos = CLASSES.map(model)
  private ghosts: { mesh: THREE.InstancedMesh; info: THREE.InstancedBufferAttribute; used: number; free: number[] }[] = []
  private ghostMats: THREE.ShaderMaterial[] = []
  private shown = new Map<string, { a: GhostKey; b: GhostKey; t: number; x: number; y: number; ev: number[] }>()
  private real: { mesh: THREE.Mesh; agent: Agent }[] = []
  private paths = new THREE.Group()
  private fixGroup = new THREE.Group()
  private fixes: Fix[] = []
  private hints = new THREE.Group()
  private actors: { a: THREE.Mesh; b: THREE.Mesh; trailA: THREE.Line; trailB: THREE.Line; ring: THREE.Mesh } | null = null
  private others: { mesh: THREE.Mesh; i: number }[] = []
  private replay: ReplayShow | null = null
  private cam: Cam = { pitch: 0.5, roll: 0, height: 10, f: 1, aspect: 16 / 9 }
  private agents: Agent[] = []
  private speedup = 1
  private inset: Inset = { l: 0, r: 0, t: 0, b: 0 }
  private blend = 0; private blendTo = 0
  private orbit = { az: 0, pol: 0.9, dist: 40, x: 0, z: -20 }
  private orbitTo = { ...this.orbit }
  private uniforms = {
    uNow: { value: 0 }, uClip: { value: 0 }, uAll: { value: 1 }, uScale: { value: 1 }, uSpan: { value: 0.7 },
    uCam: { value: new THREE.Vector4() }, uCamB: { value: new THREE.Vector4() }, uAspect: { value: 1 },
  }
  /** Ghosts are summed in high range first, then squeezed, so a pile of 70 still shows its outlines. */
  private ghostScene = new THREE.Scene()
  private sum = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: false, samples: 4 })
  private mix = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { map: { value: this.sum.texture }, uPeak: { value: 8 } }, transparent: true, depthTest: false, depthWrite: false, premultipliedAlpha: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader: `uniform sampler2D map; uniform float uPeak; varying vec2 vUv;
      void main(){ vec3 c=texture2D(map,vUv).rgb; float l=max(c.r,max(c.g,c.b)); if(l<.002) discard;
        float m=log(1.+2.2*l)/log(1.+2.2*max(uPeak,1.4)); m=min(m,1.);
        vec3 hue=c/l; hue=mix(hue*hue,hue,.35); hue=mix(hue,vec3(1.),smoothstep(.72,1.,m)*.75);
        gl_FragColor=vec4(hue*m, m*.62); }`,
  }))
  private mixScene = new THREE.Scene()
  private peak = 4
  private raf = 0
  private lost = false
  video: HTMLVideoElement | null = null
  showHeat = true
  showGrid = false
  reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  onPick?: (ev: number[]) => void
  onFixMove?: (id: string, x: number, y: number, done: boolean) => void
  onFixPick?: (id: string | null) => void
  onFrame?: () => void

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' })
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace // everything here is already display colour
    THREE.ColorManagement.enabled = false
    this.renderer.setClearColor(0x2b2f35)
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75))
    this.renderer.sortObjects = true
    const U = this.uniforms
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { map: { value: null }, uRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uA: { value: 1 } }, transparent: true, depthTest: false, depthWrite: false,
      vertexShader: 'uniform vec4 uRect; varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(uRect.xy+uv*uRect.zw,0.,1.); }',
      fragmentShader: 'uniform sampler2D map; uniform float uA; varying vec2 vUv; void main(){ gl_FragColor=vec4(texture2D(map,vUv).rgb*.86,uA); }',
    }))
    this.quad.frustumCulled = false; this.quad.renderOrder = -10; this.quad.visible = false
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400, 1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: { plate: { value: null }, uHas: { value: 0 }, uMid: { value: new THREE.Vector3(0, -25, 1) }, uCam: U.uCam, uCamB: U.uCamB, uAspect: U.uAspect },
      vertexShader: 'varying vec3 vP; void main(){ vec4 w=modelMatrix*vec4(position,1.); vP=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: `uniform sampler2D plate; uniform float uHas; uniform vec3 uMid; varying vec3 vP; ${CAMU}
        float line(vec2 p,float s){ vec2 q=abs(fract(p/s-.5)-.5)*s/fwidth(p); return 1.-min(min(q.x,q.y),1.); }
        void main(){
          float r=length(vP.xz-uMid.xy)/uMid.z;
          vec3 col=mix(vec3(.205,.225,.255),vec3(.168,.184,.208),smoothstep(20.,160.,r));
          col+=.05*line(vP.xz,5.)*(1.-smoothstep(40.,140.,r));
          vec3 q=toImage(vP);
          vec2 e=smoothstep(vec2(0.),vec2(.035),q.xy)*smoothstep(vec2(0.),vec2(.035),1.-q.xy);
          float k=uHas*step(.1,q.z)*e.x*e.y*(1.-smoothstep(75.,135.,q.z/uMid.z));
          if(k>0.) col=mix(col,texture2D(plate,vec2(q.x,1.-q.y)).rgb*.92,k);
          gl_FragColor=vec4(col,1.);
        }`,
    }))
    this.ground.renderOrder = -20
    this.heatTex = new THREE.DataTexture(new Uint8Array(128 * 128), 128, 128, THREE.RedFormat, THREE.UnsignedByteType)
    this.heatTex.minFilter = this.heatTex.magFilter = THREE.LinearFilter; this.heatTex.needsUpdate = true
    this.heat = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      uniforms: { map: { value: this.heatTex }, uA: { value: 0 } }, transparent: true, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `uniform sampler2D map; uniform float uA; varying vec2 vUv;
        void main(){ float h=texture2D(map,vUv).r; float a=smoothstep(.03,.5,h)*.72*uA;
          vec3 c=mix(vec3(.62,.05,.09),vec3(.93,.16,.17),smoothstep(.1,.5,h)); c=mix(c,vec3(1.,.62,.52),smoothstep(.55,1.,h));
          // Contour edges read as survey lines, even on a bright road.
          float b=fract(h*5.); float l=(1.-smoothstep(0.,fwidth(h*5.)*1.6,min(b,1.-b)))*step(.08,h);
          gl_FragColor=vec4(mix(c,vec3(1.,.86,.8),l*.55), max(a,l*.6*uA)); }`,
    }))
    this.heat.position.y = 0.02; this.heat.renderOrder = -5
    for (let i = 0; i < CLASSES.length; i++) {
      const ex = isExposed(CLASSES[i])
      const mat = new THREE.ShaderMaterial({
        uniforms: { uNow: U.uNow, uClip: U.uClip, uAll: U.uAll, uScale: U.uScale, uSpan: U.uSpan, uCore: { value: new THREE.Color(...(ex ? [1, 0.2, 0.18] : [0.55, 0.72, 1]) as [number, number, number]) }, uRim: { value: new THREE.Color(...(ex ? [1, 0.5, 0.42] : [0.9, 0.96, 1]) as [number, number, number]) } },
        vertexShader: ghostVert, fragmentShader: ghostFrag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      })
      const geo = this.geos[i].clone(), cap = MAX_EVENTS * 2
      const info = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage)
      geo.setAttribute('aInfo', info)
      const mesh = new THREE.InstancedMesh(geo, mat, cap)
      mesh.count = 0; mesh.frustumCulled = false; mesh.renderOrder = 5
      this.ghosts.push({ mesh, info, used: 0, free: [] }); this.ghostMats.push(mat); this.ghostScene.add(mesh)
    }
    this.mix.frustumCulled = false; this.mixScene.add(this.mix)
    this.scene.add(this.quad, this.ground, this.heat, this.paths, this.fixGroup, this.hints)
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xa4adba, 2.0))
    const sun = new THREE.DirectionalLight(0xffffff, 1.1); sun.position.set(-25, 30, 28); this.scene.add(sun)
    this.bind()
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true })
    canvas.addEventListener('webglcontextrestored', () => (this.lost = false))
    const loop = () => { this.raf = requestAnimationFrame(loop); if (!this.lost) this.draw() }
    loop()
  }
  dispose() { cancelAnimationFrame(this.raf); this.off.forEach(f => f()); this.renderer.dispose() }

  /* ---------- content ---------- */

  setVideo(v: HTMLVideoElement | null) {
    this.videoTex?.dispose(); this.video = v; this.quad.visible = !!v
    if (v) { this.videoTex = new THREE.VideoTexture(v); this.videoTex.colorSpace = THREE.NoColorSpace; this.quad.material.uniforms.map.value = this.videoTex }
  }
  setPlate(c: HTMLCanvasElement | null) {
    const u = this.ground.material.uniforms
    u.plate.value?.dispose?.(); u.uHas.value = c ? 1 : 0
    if (c) { const t = new THREE.CanvasTexture(c); t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; u.plate.value = t }
  }
  setCam(cam: Cam) {
    this.cam = cam
    this.uniforms.uCam.value.set(cam.pitch, cam.height, cam.f, cam.roll); this.uniforms.uAspect.value = cam.aspect
    const c = toGround(cam, 0.5, 0.55) ?? { x: 0, y: 30 }
    const away = Math.hypot(c.x, c.y, cam.height), y = Math.min(450, c.y)
    this.ground.material.uniforms.uMid.value.set(c.x, -y, Math.max(1, away / 45))
    this.orbitTo = { az: 0.55, pol: 0.82, dist: Math.min(140, Math.max(16, (away / cam.f) * 1.9)), x: c.x, z: -y }
    this.orbit = { ...this.orbitTo }
  }
  setAgents(agents: Agent[], speedup: number) {
    this.agents = agents; this.speedup = speedup
    this.uniforms.uSpan.value = 0.55 * Math.max(1, Math.sqrt(speedup))
    for (const r of this.real) { this.scene.remove(r.mesh); (r.mesh.material as THREE.Material).dispose() }
    this.real = agents.map(agent => {
      const m = new THREE.Mesh(this.geos[CLASSES.indexOf(agent.cls)], new THREE.MeshLambertMaterial({ color: isExposed(agent.cls) ? 0xffd9cc : 0xe3e8ef, transparent: true }))
      m.visible = false; this.scene.add(m); return { mesh: m, agent }
    })
    this.paths.clear()
    for (const a of agents) {
      const pts: THREE.Vector3[] = [], i0 = Math.round((a.seen0 - a.t0) / DT), i1 = Math.round((a.seen1 - a.t0) / DT)
      const p0 = Math.floor(a.s[Math.max(0, i0)] / 0.25), p1 = Math.ceil(a.s[Math.min(a.s.length - 1, i1)] / 0.25)
      for (let p = Math.max(0, p0); p < Math.min(a.px.length, p1); p += 3) pts.push(new THREE.Vector3(a.px[p], 0.05, -a.py[p]))
      if (pts.length < 2) continue
      this.paths.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: isExposed(a.cls) ? 0xff8a78 : 0xcfe0ff, transparent: true, opacity: 0.35, depthWrite: false })))
    }
    this.clearGhosts(); this.setReplay(null)
  }

  clearGhosts() { this.shown.clear(); this.share.clear(); for (const g of this.ghosts) { g.used = 0; g.free = []; g.mesh.count = 0 }; this.heatNow.fill(0); this.heatGoal.fill(0) }

  private slot(cls: number): number {
    const g = this.ghosts[cls]
    if (g.free.length) return g.free.pop()!
    if (g.used >= MAX_EVENTS * 2) return -1
    g.mesh.count = g.used + 1
    return g.used++
  }
  private m4 = new THREE.Matrix4()
  private place(cls: number, x: number, y: number, h: number, birth: number, t: number, k: number): GhostKey {
    const slot = this.slot(cls), g = this.ghosts[cls]
    if (slot >= 0) {
      this.m4.makeRotationY(h).setPosition(x, 0.02, -y); g.mesh.setMatrixAt(slot, this.m4)
      g.info.setXYZW(slot, birth, 0, t, k * (isExposed(CLASSES[cls]) ? 2.6 : 1)); g.mesh.instanceMatrix.needsUpdate = g.info.needsUpdate = true
    }
    return { cls, slot }
  }
  /** Shows a fresh set of crashes. Ones that still happen stay put, avoided ones rise and fade away. */
  setEvents(ev: Float32Array, runs: number, settle: boolean) {
    const now = this.uniforms.uNow.value, count = ev.length / EV_STRIDE
    // Which crashes are drawn depends only on their replay number, so a survivor is never swapped for another.
    const each = new Map<number, number>()
    for (let e = 0; e < ev.length; e += EV_STRIDE) { const k = ev[e + 2] * 4096 + ev[e + 3]; each.set(k, (each.get(k) ?? 0) + 1) }
    const fit = Math.min(1, MAX_EVENTS / Math.max(1, [...each.values()].reduce((a, n) => a + Math.min(n, PER_PAIR), 0)))
    const share = this.share
    if (!share.size || !settle) for (const [k, n] of each) share.set(k, Math.min(1, (PER_PAIR * fit) / n))
    const want = new Map<string, number>()
    for (let q = 0; q < count; q++) {
      const e = q * EV_STRIDE, k = ev[e + 2] * 4096 + ev[e + 3]
      if (hash(ev[e], k, 77) < (share.get(k) ?? 1)) want.set(`${ev[e]}:${ev[e + 2]}:${ev[e + 3]}`, e)
    }
    if (settle) for (const [k, s] of [...this.shown]) if (!want.has(k)) {
      for (const g of [s.a, s.b]) if (g.slot >= 0) {
        const G = this.ghosts[g.cls]; G.info.setY(g.slot, now + Math.random() * 0.5); G.info.needsUpdate = true
        setTimeout(() => { if (this.shown.size) G.free.push(g.slot) }, 1900)
      }
      this.shown.delete(k)
    }
    for (const [k, e] of want) {
      if (this.shown.has(k) || this.shown.size >= MAX_EVENTS) continue
      const a = this.agents[ev[e + 2]], b = this.agents[ev[e + 3]]
      if (!a || !b) continue
      const birth = now + Math.random() * 0.45, harm = ev[e + 11], ks = 0.55 + 0.45 * Math.min(1, ev[e + 10] / 9)
      this.shown.set(k, {
        a: this.place(CLASSES.indexOf(a.cls), ev[e + 4], ev[e + 5], ev[e + 6], birth, ev[e + 1], ks), b: this.place(CLASSES.indexOf(b.cls), ev[e + 7], ev[e + 8], ev[e + 9], birth, ev[e + 1], Math.max(ks, harm)),
        t: ev[e + 1], x: (ev[e + 4] + ev[e + 7]) / 2, y: (ev[e + 5] + ev[e + 8]) / 2, ev: Array.from(ev.subarray(e, e + EV_STRIDE)),
      })
    }
    const tall = new Map<string, number>()
    for (const q of this.shown.values()) { const k = `${Math.round(q.x / 3)}:${Math.round(q.y / 3)}`; tall.set(k, (tall.get(k) ?? 0) + 1) }
    // The pile as filmed sets the exposure, so fewer ghosts later really do look fainter.
    if (!settle || !this.heatRef) this.peak = Math.max(1.5, Math.max(0, ...tall.values()) * 0.55)
    this.buildHeat(ev, runs)
  }
  private scaleTo = 0.8
  private share = new Map<number, number>()
  private heatNow = new Float32Array(128 * 128); private heatGoal = new Float32Array(128 * 128); private heatMax = 1e-6
  /** The colour scale is set by the road as filmed, so changes to the road show up as real change. */
  heatRef = 0
  private buildHeat(ev: Float32Array, runs: number) {
    const N = 128, g = this.heatGoal; g.fill(0)
    if (!this.agents.length) return
    const [x0, y0, x1, y1] = this.heatBox, sx = N / (x1 - x0), sy = N / (y1 - y0), sig = 1.25, R = Math.ceil(3 * sig * Math.max(sx, sy))
    const step = Math.max(1, Math.floor(ev.length / EV_STRIDE / 6000))
    for (let e = 0; e < ev.length; e += EV_STRIDE * step) {
      const cx = ((ev[e + 4] + ev[e + 7]) / 2 - x0) * sx, cy = ((ev[e + 5] + ev[e + 8]) / 2 - y0) * sy
      for (let j = Math.max(0, cy - R | 0); j < Math.min(N, cy + R); j++) for (let i = Math.max(0, cx - R | 0); i < Math.min(N, cx + R); i++) {
        const dx = (i + 0.5 - cx) / sx, dy = (j + 0.5 - cy) / sy
        g[j * N + i] += Math.exp(-(dx * dx + dy * dy) / (2 * sig * sig)) * step
      }
    }
    let m = 0
    for (let i = 0; i < g.length; i++) { g[i] /= Math.max(1, runs); if (g[i] > m) m = g[i] }
    this.heatMax = this.heatRef || m || 1e-6
    this.heatPeak = m
  }
  heatPeak = 0
  frameHeat() {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9
    for (const a of this.agents) for (let i = 0; i < a.px.length; i += 6) { x0 = Math.min(x0, a.px[i]); x1 = Math.max(x1, a.px[i]); y0 = Math.min(y0, a.py[i]); y1 = Math.max(y1, a.py[i]) }
    if (x1 < x0) return
    x0 = Math.max(x0, -60); x1 = Math.min(x1, 60); y0 = Math.max(y0, -10); y1 = Math.min(y1, 110)
    this.heatBox = [x0, y0, x1, y1]
    this.heat.scale.set(x1 - x0, 1, y1 - y0); this.heat.position.set((x0 + x1) / 2, 0.02, -(y0 + y1) / 2)
  }

  setFixes(fixes: Fix[], selected: string | null) {
    this.fixes = fixes; this.fixGroup.clear()
    for (const f of fixes) {
      const m = fixMesh(f.kind, f.size); m.position.set(f.x, 0, -f.y); m.rotation.y = f.angle; m.userData.id = f.id
      if (f.id === selected && f.kind !== 'sight') {
        const o = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector3(a * (f.size / 2 + 0.5), 0.05, b * 1.6))), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true }))
        m.add(o)
      }
      this.fixGroup.add(m)
    }
  }
  /** Marks tried locations by how many crashes each one prevented. */
  setHints(h: { x: number; y: number; angle: number; gain: number; best: boolean }[]) {
    this.hints.clear()
    for (const p of h) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(p.best ? 7 : 5, p.best ? 0.9 : 0.5).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: p.gain > 0 ? 0xffc72c : 0xdfe6ee, transparent: true, opacity: 0.15 + 0.8 * Math.max(0, p.gain), depthWrite: false }))
      m.position.set(p.x, 0.06, -p.y); m.rotation.y = p.angle; this.hints.add(m)
    }
  }

  setReplay(r: ReplayShow | null) {
    if (this.actors) { const { a, b, trailA, trailB, ring } = this.actors; this.scene.remove(a, b, trailA, trailB, ring); this.actors = null }
    for (const o of this.others) this.scene.remove(o.mesh)
    this.others = []; this.replay = r
    if (!r) return
    const n = this.agents.length
    const make = (i: number) => {
      const c = CLASSES.indexOf(this.agents[i].cls), ex = isExposed(this.agents[i].cls)
      const mat = new THREE.ShaderMaterial({
        uniforms: { uCore: { value: new THREE.Color(...(ex ? [1, 0.16, 0.14] : [0.45, 0.66, 1]) as [number, number, number]) }, uRim: { value: new THREE.Color(1, 1, 1) } }, transparent: true, depthWrite: true,
        vertexShader: 'varying vec3 vN; varying vec3 vV; void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); vV=normalize(-mv.xyz); vN=normalize(normalMatrix*normal); gl_Position=projectionMatrix*mv; }',
        fragmentShader: 'uniform vec3 uCore,uRim; varying vec3 vN; varying vec3 vV; void main(){ float f=1.-abs(dot(normalize(vN),normalize(vV))); float r=pow(f,1.6); gl_FragColor=vec4(mix(uCore,uRim,r)*(.7+.5*r), .5+.5*r); }',
      })
      const m = new THREE.Mesh(this.geos[c], mat); m.renderOrder = 8; m.visible = false; this.scene.add(m); return m
    }
    const trail = (i: number) => {
      const pts: THREE.Vector3[] = []
      for (let k = 0; k < r.trace.steps; k++) { const o = (k * n + i) * 4; const tk = r.trace.t0 + k * DT; if (r.trace.data[o + 3] && tk <= r.tCrash && tk > r.tCrash - 4.5) pts.push(new THREE.Vector3(r.trace.data[o], 0.07, -r.trace.data[o + 1])) }
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: isExposed(this.agents[i].cls) ? 0xff5a4d : 0xffffff, transparent: true, opacity: 0.85 }))
      l.renderOrder = 7; this.scene.add(l); return l
    }
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide }))
    ring.position.set(r.x, 0.08, -r.y); ring.renderOrder = 9; this.scene.add(ring)
    this.actors = { a: make(r.a), b: make(r.b), trailA: trail(r.a), trailB: trail(r.b), ring }
  }

  /* ---------- view ---------- */

  setInset(i: Inset) { this.inset = i }
  setView(v: View) {
    this.blendTo = v === 'video' ? 0 : 1
    if (v === 'top') this.orbitTo = { ...this.orbitTo, az: 0, pol: 0.02, dist: this.orbitTo.dist * (this.orbitTo.pol > 0.1 ? 1.45 : 1) }
    if (v === 'orbit' && this.orbitTo.pol < 0.1) this.orbitTo = { ...this.orbitTo, az: 0.55, pol: 0.82, dist: this.orbitTo.dist / 1.45 }
    if (this.reduced) { this.blend = this.blendTo; this.orbit = { ...this.orbitTo } }
  }
  /** Video rectangle inside the canvas, in CSS pixels. */
  rect() {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight, { l, r, t, b } = this.inset
    const aw = Math.max(50, W - l - r), ah = Math.max(50, H - t - b), k = Math.min(aw, ah * this.cam.aspect)
    return { x: l + (aw - k) / 2, y: t + (ah - k / this.cam.aspect) / 2, w: k, h: k / this.cam.aspect, W, H }
  }
  screenToGround(px: number, py: number): { x: number; y: number } | null {
    const c = this.canvas.getBoundingClientRect()
    const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2(((px - c.left) / c.width) * 2 - 1, 1 - ((py - c.top) / c.height) * 2), this.camera)
    const o = ray.ray.origin, d = ray.ray.direction
    if (d.y > -0.01) return null
    const t = -o.y / d.y, x = o.x + d.x * t, z = o.z + d.z * t
    return Math.hypot(x - o.x, z - o.z) > 160 ? null : { x, y: -z }
  }
  groundToScreen(x: number, y: number, z = 0): { x: number; y: number } | null {
    const v = new THREE.Vector3(x, z, -y).project(this.camera)
    if (v.z > 1) return null
    return { x: ((v.x + 1) / 2) * this.canvas.clientWidth, y: ((1 - v.y) / 2) * this.canvas.clientHeight }
  }

  private aim(dt: number) {
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight
    if (this.canvas.width !== Math.round(W * this.renderer.getPixelRatio()) || this.canvas.height !== Math.round(H * this.renderer.getPixelRatio())) this.renderer.setSize(W, H, false)
    const r = this.rect(), k = 1 - Math.exp(-dt * 7)
    const step = dt / 1.5
    this.blend += Math.max(-step, Math.min(step, this.blendTo - this.blend))
    for (const q of ['az', 'pol', 'dist', 'x', 'z'] as const) this.orbit[q] += (this.orbitTo[q] - this.orbit[q]) * k
    const e = this.blend < 0.5 ? 4 * this.blend ** 3 : 1 - (-2 * this.blend + 2) ** 3 / 2
    const o = this.orbit, sp = Math.sin(o.pol)
    const P1 = new THREE.Vector3(o.x + o.dist * sp * Math.sin(o.az), o.dist * Math.cos(o.pol), o.z + o.dist * sp * Math.cos(o.az))
    const M = new THREE.Matrix4().lookAt(P1, new THREE.Vector3(o.x, 0, o.z), new THREE.Vector3(-Math.sin(o.az) * Math.cos(o.pol), sp + 1e-3, -Math.cos(o.az) * Math.cos(o.pol)))
    const Q1 = new THREE.Quaternion().setFromRotationMatrix(M)
    const P0 = new THREE.Vector3(0, this.cam.height, 0)
    const Q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -this.cam.pitch).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), this.cam.roll))
    const f0 = 2 * Math.atan(H / 2 / (this.cam.f * r.w)), f1 = 0.75
    this.camera.position.lerpVectors(P0, P1, e); this.camera.quaternion.slerpQuaternions(Q0, Q1, e)
    // Blend the focal length, not the angle, so the picture does not lurch.
    const fl = Math.exp((1 - e) * Math.log(1 / Math.tan(f0 / 2)) + e * Math.log(1 / Math.tan(f1 / 2)))
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(1 / fl)); this.camera.aspect = W / H
    this.camera.setViewOffset(W, H, W / 2 - (r.x + r.w / 2), H / 2 - (r.y + r.h / 2), W, H)
    this.camera.updateProjectionMatrix(); this.camera.updateMatrixWorld()
    const u = this.quad.material.uniforms
    u.uRect.value.set((r.x / W) * 2 - 1, 1 - ((r.y + r.h) / H) * 2, (r.w / W) * 2, (r.h / H) * 2)
    u.uA.value = Math.max(0, 1 - e * 5); this.quad.visible = !!this.video && u.uA.value > 0
    return e
  }

  /* ---------- pointer ---------- */

  private off: (() => void)[] = []
  private drag: { mode: 'fix' | 'orbit' | 'pan'; id?: string; x: number; y: number; moved: boolean; dx?: number; dy?: number } | null = null
  private bind() {
    const c = this.canvas, on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, k: K, f: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => { el.addEventListener(k, f as any, o); this.off.push(() => el.removeEventListener(k, f as any)) }
    const touches = new Map<number, { x: number; y: number }>(); let pinch = 0
    on(c, 'pointerdown', e => {
      c.setPointerCapture(e.pointerId); touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touches.size === 2) { const [a, b] = [...touches.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); this.drag = null; return }
      const g = this.screenToGround(e.clientX, e.clientY), f = g && this.fixAt(g.x, g.y)
      if (f && g) { this.drag = { mode: 'fix', id: f.id, x: e.clientX, y: e.clientY, moved: false, dx: f.x - g.x, dy: f.y - g.y }; this.onFixPick?.(f.id) }
      else this.drag = { mode: e.button === 2 || e.shiftKey ? 'pan' : 'orbit', x: e.clientX, y: e.clientY, moved: false }
    })
    on(c, 'pointermove', e => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touches.size === 2 && this.blendTo) { const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y); this.zoom(pinch / Math.max(1, d)); pinch = d; return }
      const d = this.drag
      if (!d) { const g = this.screenToGround(e.clientX, e.clientY); c.style.cursor = g && this.fixAt(g.x, g.y) ? 'grab' : this.pick(e.clientX, e.clientY) ? 'pointer' : this.blendTo ? 'move' : 'default'; return }
      const mx = e.clientX - d.x, my = e.clientY - d.y
      if (!d.moved && Math.hypot(mx, my) < 4) return
      d.moved = true
      if (d.mode === 'fix') { const g = this.screenToGround(e.clientX, e.clientY); if (g) this.onFixMove?.(d.id!, g.x + d.dx!, g.y + d.dy!, false); c.style.cursor = 'grabbing'; return }
      if (!this.blendTo) return
      if (d.mode === 'orbit') { this.orbitTo.az -= mx * 0.006; this.orbitTo.pol = Math.min(1.45, Math.max(0.02, this.orbitTo.pol - my * 0.005)) }
      else { const k = this.orbitTo.dist * 0.0014, s = Math.sin(this.orbitTo.az), q = Math.cos(this.orbitTo.az); this.orbitTo.x -= (mx * q + my * s) * k; this.orbitTo.z -= (-mx * s + my * q) * k }
      d.x = e.clientX; d.y = e.clientY
    })
    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId)
      const d = this.drag; this.drag = null
      if (!d) return
      if (d.mode === 'fix') { if (d.moved) { const g = this.screenToGround(e.clientX, e.clientY); this.onFixMove?.(d.id!, (g?.x ?? 0) + d.dx!, (g?.y ?? 0) + d.dy!, true) } return }
      if (!d.moved) { const p = this.pick(e.clientX, e.clientY); if (p) this.onPick?.(p); else this.onFixPick?.(null) }
    }
    on(c, 'pointerup', up); on(c, 'pointercancel', up)
    on(c, 'contextmenu', e => e.preventDefault())
    on(c, 'wheel', e => { if (!this.blendTo) return; e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0012)) }, { passive: false })
  }
  zoom(k: number) { this.orbitTo.dist = Math.min(240, Math.max(6, this.orbitTo.dist * k)) }
  turn(az: number, pol: number) { this.orbitTo.az += az; this.orbitTo.pol = Math.min(1.45, Math.max(0.02, this.orbitTo.pol + pol)) }
  private fixAt(x: number, y: number): Fix | undefined {
    return [...this.fixes].reverse().find(f => {
      const dx = x - f.x, dy = y - f.y
      if (f.kind === 'sight') return Math.hypot(dx, dy) < 2.5
      const a = dx * Math.cos(f.angle) + dy * Math.sin(f.angle), b = -dx * Math.sin(f.angle) + dy * Math.cos(f.angle)
      return Math.abs(a) < f.size / 2 + 0.5 && Math.abs(b) < 1.8
    })
  }
  /** Nearest visible ghost crash to a screen point. */
  private pick(px: number, py: number): number[] | null {
    const c = this.canvas.getBoundingClientRect(), x = px - c.left, y = py - c.top
    let best: number[] | null = null, bd = 20
    for (const s of this.shown.values()) {
      const p = this.groundToScreen(s.x, s.y, 0.6)
      if (!p) continue
      const d = Math.hypot(p.x - x, p.y - y) + Math.min(8, Math.abs(s.t - this.uniforms.uClip.value) * 0.3)
      if (d < bd) { bd = d; best = s.ev }
    }
    return best
  }

  /* ---------- frame ---------- */

  private last = performance.now()
  private draw() {
    const now = performance.now(), dt = Math.min(0.1, (now - this.last) / 1000); this.last = now
    const U = this.uniforms
    U.uNow.value = now / 1000
    const e = this.aim(dt)
    const clip = (this.video?.currentTime ?? 0) * this.speedup
    U.uClip.value = clip
    U.uScale.value += ((this.replay ? 0.1 : 1) * this.scaleTo - U.uScale.value) * Math.min(1, dt * 5)
    const hA = this.heat.material.uniforms.uA; hA.value += ((this.showHeat ? (this.replay ? 0.35 : 1) : 0) - hA.value) * Math.min(1, dt * 5)
    // Heat eases towards its new shape after every change.
    const d = this.heatTex.image.data as Uint8Array, k = Math.min(1, dt * 4)
    for (let i = 0; i < d.length; i++) { this.heatNow[i] += (this.heatGoal[i] - this.heatNow[i]) * k; d[i] = Math.min(255, (this.heatNow[i] / this.heatMax) * 255) }
    this.heatTex.needsUpdate = true
    // Real traffic: hidden in the video, solid once we leave it.
    const solid = Math.min(1, Math.max(0, (e - 0.12) * 3))
    const tr = this.replay?.trace, n = this.agents.length
    for (let i = 0; i < this.real.length; i++) {
      const { mesh, agent } = this.real[i]
      let p = solid > 0 ? observed(agent, clip) : null
      if (tr && this.replay && (i === this.replay.a || i === this.replay.b)) p = null
      mesh.visible = !!p
      if (p) { mesh.position.set(p[0], 0, -p[1]); mesh.rotation.y = p[2]; (mesh.material as THREE.MeshLambertMaterial).opacity = solid * (this.replay ? 0.45 : 1) }
    }
    this.paths.visible = !this.replay
    for (const l of this.paths.children) ((l as THREE.Line).material as THREE.LineBasicMaterial).opacity = 0.12 + 0.3 * e
    if (this.replay && this.actors && tr) {
      const r = this.replay, q = Math.max(0, Math.min(tr.steps - 1.001, (Math.min(clip, r.tCrash) - tr.t0) / DT)), i = q | 0, f = q - i
      for (const [m, id] of [[this.actors.a, r.a], [this.actors.b, r.b]] as const) {
        const o = (i * n + id) * 4, o2 = ((i + 1) * n + id) * 4, D = tr.data
        m.visible = D[o + 3] > 0 && D[o2 + 3] > 0
        m.position.set(D[o] + f * (D[o2] - D[o]), 0, -(D[o + 1] + f * (D[o2 + 1] - D[o + 1]))); m.rotation.y = D[o + 2]
      }
      const since = clip - r.tCrash, ring = this.actors.ring; ring.visible = since >= 0
      if (since >= 0) { const s = 1 + 3.4 * (1 - Math.exp(-since * 2.2)); ring.scale.setScalar(s); (ring.material as THREE.MeshBasicMaterial).opacity = Math.max(0.25, 1 - since * 0.5) }
    }
    const R = this.renderer, pw = this.canvas.width, ph = this.canvas.height
    if (this.sum.width !== pw || this.sum.height !== ph) this.sum.setSize(pw, ph)
    this.mix.material.uniforms.uPeak.value += (this.peak - this.mix.material.uniforms.uPeak.value) * Math.min(1, dt * 4)
    R.setRenderTarget(this.sum); R.setClearColor(0x000000, 0); R.clear(); R.render(this.ghostScene, this.camera)
    R.setRenderTarget(null); R.setClearColor(0x2b2f35, 1); R.render(this.scene, this.camera)
    R.autoClear = false; R.render(this.mixScene, this.camera); R.autoClear = true
    this.onFrame?.()
  }
  set pile(v: boolean) { this.uniforms.uAll.value = v ? 1 : 0 }
  debug() { return { blend: this.blend, ghosts: this.shown.size, info: this.renderer.info.render } }
}
export type { FixKind }
