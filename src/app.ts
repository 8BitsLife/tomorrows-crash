import { toImage } from './core/camera'
import { create } from 'zustand'
import { Pool } from './core/pool'
import { autoCamera, buildAgents, defaultCam, estimateSpeedup } from './core/scene'
import { Sim } from './core/sim'
import { track } from './core/tracker'
import { Agent, Cam, Cls, DS, DT, EV_STRIDE, Fix, FixKind, Footage, Track, isMotor } from './core/types'
import type { Stage, View } from './render/stage'
import { SAMPLES, Sample } from './samples'
import { analyse, pack, Progress, unpack } from './vision/analyse'

export const RUNS = 10000
export const BINS = 72

export interface PairStat { a: number; b: number; n: number; harm: number; ev: number[] }
export interface Result { runs: number; crashed: number; crashes: number; harm: number; bins: number[]; pairs: PairStat[]; ev: Float32Array; done: boolean }
export interface Slip { text: string; undo: string }
export interface Watching { ev: number[]; title: string; slips: Slip[]; speed: number; harm: number }

interface State {
  phase: 'intro' | 'loading' | 'scan' | 'ready' | 'empty'
  error: string | null
  clip: { title: string; place: string; by?: string; link?: string; sample?: string } | null
  scan: Progress | null
  footage: Footage | null; tracks: Track[]; agents: Agent[]; names: string[]; parked: number
  cam: Cam | null; camAuto: Cam | null; camError: number; speedup: number; speedAuto: number
  care: number
  fixes: Fix[]; selected: string | null
  base: Result | null; now: Result | null; live: boolean
  view: View; pile: boolean; heat: boolean; boxes: boolean; checking: boolean
  watching: Watching | null
  finding: number | null; found: { tried: number; gain: number } | null
  playing: boolean
  overlapping: number
}
export const useApp = create<State>(() => ({
  phase: 'intro', error: null, clip: null, scan: null, footage: null, tracks: [], agents: [], names: [], parked: 0,
  cam: null, camAuto: null, camError: 0, speedup: 1, speedAuto: 1, care: 1, fixes: [], selected: null, base: null, now: null, live: false,
  view: 'video', pile: true, heat: true, boxes: false, checking: false, watching: null, finding: null, found: null, playing: false, overlapping: 0,
}))
const set = useApp.setState, get = useApp.getState

export const video = document.createElement('video')
video.crossOrigin = 'anonymous'; video.muted = true; video.loop = true; video.playsInline = true; video.preload = 'auto'
video.addEventListener('play', () => set({ playing: true })); video.addEventListener('pause', () => set({ playing: false }))

let stage: Stage | null = null
let pool: Pool | null = null
let sim: Sim | null = null // same road and people as the workers, used to replay single runs
let excluded: number[] = [], screened = false
let gen = 0, scanCtl: AbortController | null = null, scanStop = false, loadId = 0

export function attach(s: Stage) {
  stage = s
  s.onPick = ev => watch(ev)
  s.onFixPick = id => set({ selected: id })
  s.onFixMove = (id, x, y, done) => moveFix(id, x, y, done)
  useApp.subscribe((a, b) => {
    if (a.fixes !== b.fixes || a.selected !== b.selected) s.setFixes(a.fixes, a.selected)
    if (a.view !== b.view) s.setView(a.view)
    if (a.pile !== b.pile) s.pile = a.pile
    if (a.heat !== b.heat) s.showHeat = a.heat
  })
}
export const getStage = () => stage

/* ---------- clips ---------- */

const store = () => ('caches' in window ? caches.open('junction-clips-v1').catch(() => null) : Promise.resolve(null))

async function setSource(src: string) {
  await new Promise<void>((ok, no) => {
    const t = setTimeout(() => { off(); no(new Error('The video took too long to load. Check the connection and try again.')) }, 45000)
    const off = () => { clearTimeout(t); video.removeEventListener('loadeddata', y); video.removeEventListener('error', n) }
    const y = () => { off(); ok() }, n = () => { off(); no(new Error('This video could not be opened. MP4 (H.264) and WebM files work best.')) }
    video.addEventListener('loadeddata', y); video.addEventListener('error', n)
    video.src = src; video.load()
  })
  if (!Number.isFinite(video.duration)) { // fresh recordings do not know their own length yet
    await new Promise<void>(ok => { const f = () => { if (Number.isFinite(video.duration)) { video.removeEventListener('durationchange', f); ok() } }; video.addEventListener('durationchange', f); video.currentTime = 1e7; setTimeout(ok, 4000) })
    video.currentTime = 0
  }
}
let blobUrl = ''
/** Plays from the saved copy when there is one, so a demo survives bad wifi. */
async function cached(url: string): Promise<string> {
  const c = await store()
  const hit = await c?.match(url)
  if (hit) { URL.revokeObjectURL(blobUrl); return (blobUrl = URL.createObjectURL(await hit.blob())) }
  if (c) setTimeout(() => fetch(url).then(async r => { if (r.ok) await c.put(url, r) }).catch(() => {}), 4000)
  return url
}

export async function loadSample(s: Sample) {
  const id = ++loadId
  reset({ phase: 'loading', clip: { title: s.title, place: s.place, by: s.by, link: s.link, sample: s.id } })
  try {
    const [data] = await Promise.all([fetch(s.data).then(r => { if (!r.ok) throw new Error('The sample data is missing.'); return r.json() }), cached(s.video).then(setSource)])
    if (id !== loadId) return
    ready(unpack(data), s.speedup)
  } catch (e) { if (id === loadId) set({ phase: 'intro', error: msg(e) }) }
}

export async function loadFile(file: Blob & { name?: string; lastModified?: number }, closeups = true) {
  const id = ++loadId
  reset({ phase: 'loading', clip: { title: file.name?.replace(/\.\w+$/, '') || 'My junction', place: 'Your video' } })
  try {
    URL.revokeObjectURL(blobUrl); blobUrl = URL.createObjectURL(file)
    await setSource(blobUrl)
    const key = `/seen/${encodeURIComponent(file.name ?? 'rec')}-${file.size}-${file.lastModified ?? 0}-${closeups ? 1 : 0}`
    const c = await store(), hit = await c?.match(key)
    if (hit) return ready(unpack(await hit.json()))
    stage?.setVideo(video); stage?.setCam({ ...defaultCam(video.videoWidth / video.videoHeight) })
    set({ phase: 'scan', scan: { stage: 'loading', part: 0 } })
    scanCtl = new AbortController(); scanStop = false
    const step = Math.min(0.2, Math.max(0.1, Math.min(180, video.duration) / 900))
    const partial: Footage = { w: video.videoWidth, h: video.videoHeight, duration: video.duration, frames: [] }
    let footage: Footage
    try {
      footage = await analyse(video, { step, closeups, to: 180, signal: scanCtl.signal, onProgress: p => { if (p.stage === 'watching') partial.frames.push({ t: p.t, dets: p.dets }); set({ scan: p }) } })
      c?.put(key, new Response(JSON.stringify(pack(footage)))).catch(() => {})
    } catch (e) {
      if ((e as Error).name !== 'AbortError') throw e
      if (!scanStop || partial.frames.length < 15) { set({ phase: 'intro', scan: null, clip: null }); return }
      footage = partial
    }
    if (id === loadId) ready(footage)
  } catch (e) { if (id === loadId) set({ phase: 'intro', scan: null, error: msg(e) }) }
}
export const stopScan = (keep: boolean) => { scanStop = keep; scanCtl?.abort() }
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

function reset(p: Partial<State>) {
  gen++; scanCtl?.abort(); video.pause(); stage?.setReplay(null); stage?.setHints([]); stage?.setAgents([], 1)
  set({ error: null, scan: null, footage: null, tracks: [], agents: [], names: [], fixes: [], selected: null, base: null, now: null, watching: null, finding: null, found: null, checking: false, view: 'video', cam: null, ...p })
}
export function goHome() { loadId++; reset({ phase: 'intro', clip: null }) }

/* ---------- from boxes to a road ---------- */

function ready(footage: Footage, speedup?: number) {
  const tracks = track(footage), aspect = footage.w / footage.h
  const { cam, error } = autoCamera(tracks, aspect)
  const sp = speedup ?? estimateSpeedup(tracks, cam)
  set({ footage, tracks, cam, camAuto: cam, camError: error, speedup: sp, speedAuto: sp })
  stage?.setVideo(video); stage?.setCam(cam)
  rebuild(true)
  video.currentTime = 0; video.playbackRate = pace(); video.play().catch(() => {})
  makePlate()
}

const NAMES: Record<Cls, string> = { person: 'Walker', bicycle: 'Cyclist', motorcycle: 'Motorbike', car: 'Car', bus: 'Bus', truck: 'Truck' }
function rebuild(first = false) {
  const { tracks, cam, speedup, care } = get()
  if (!cam) return
  const { agents, parked } = buildAgents(tracks, cam, speedup)
  const count: Record<string, number> = {}, names: string[] = []
  ;[...agents].sort((a, b) => a.seen0 - b.seen0).forEach(a => { names[agents.indexOf(a)] = `${NAMES[a.cls]} ${(count[a.cls] = (count[a.cls] ?? 0) + 1)}` })
  sim = new Sim(agents, [], { care }); excluded = [...sim.excluded]; screened = false
  stage?.setAgents(agents, speedup); stage?.frameHeat()
  if (stage) stage.heatRef = 0
  set({ agents, names, parked, overlapping: excluded.length, base: null, now: null, watching: null, found: null, phase: agents.length >= 2 ? 'ready' : 'empty' })
  stage?.setHints([])
  if (agents.length >= 2) simulate(first)
}
let camTimer = 0
export function adjustCam(p: Partial<Cam>) {
  const cam = { ...get().cam!, ...p }
  set({ cam }); stage?.setCam(cam)
  clearTimeout(camTimer); camTimer = window.setTimeout(() => rebuild(), 250)
}
export function setSpeedup(v: number) { set({ speedup: v }); clearTimeout(camTimer); camTimer = window.setTimeout(() => rebuild(), 250) }
export function resetCam() { const { camAuto, speedAuto } = get(); if (camAuto) { set({ speedup: speedAuto }); adjustCam(camAuto) } }

/** The empty road: the middle value of each pixel over the clip, so passing traffic disappears. */
async function makePlate() {
  const id = loadId, v = document.createElement('video')
  v.crossOrigin = 'anonymous'; v.muted = true; v.preload = 'auto'; v.src = video.currentSrc
  try {
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; setTimeout(no, 20000) })
    const k = Math.min(1, 1100 / Math.max(v.videoWidth, v.videoHeight)), w = Math.round(v.videoWidth * k), h = Math.round(v.videoHeight * k), n = 13
    const c = document.createElement('canvas'); c.width = w; c.height = h
    const g = c.getContext('2d', { willReadFrequently: true })!, shots: Uint8ClampedArray[] = []
    for (let i = 0; i < n; i++) {
      await new Promise(ok => { v.onseeked = ok; v.currentTime = ((i + 0.5) / n) * v.duration; setTimeout(ok, 3000) })
      g.drawImage(v, 0, 0, w, h); shots.push(g.getImageData(0, 0, w, h).data)
      if (id !== loadId) return
    }
    const out = g.createImageData(w, h), a = new Uint8Array(n)
    for (let y = 0; y < h; y++) {
      for (let p = y * w * 4, e = p + w * 4; p < e; p++) {
        if ((p & 3) === 3) { out.data[p] = 255; continue }
        for (let i = 0; i < n; i++) { const q = shots[i][p]; let j = i - 1; while (j >= 0 && a[j] > q) { a[j + 1] = a[j]; j-- } a[j + 1] = q }
        out.data[p] = a[n >> 1]
      }
      if (y % 90 === 89) { await new Promise(r => setTimeout(r)); if (id !== loadId) return }
    }
    g.putImageData(out, 0, 0); stage?.setPlate(c)
  } catch { stage?.setPlate(null) } finally { v.removeAttribute('src'); v.load() }
}

/* ---------- replays ---------- */

function tally(ev: Float32Array, runs: number, done: boolean, span: number): Result {
  const bins = new Array(BINS).fill(0), pairs = new Map<number, { n: number; harm: number; at: number[] }>()
  let harm = 0, crashed = 0, last = -1
  // Chunks arrive out of order, but every run's events stay together.
  for (let e = 0; e < ev.length; e += EV_STRIDE) {
    if (ev[e] !== last) { crashed++; last = ev[e] }
    harm += ev[e + 11]
    bins[Math.min(BINS - 1, Math.max(0, Math.floor((ev[e + 1] / span) * BINS)))]++
    const k = ev[e + 2] * 4096 + ev[e + 3]; let p = pairs.get(k)
    if (!p) pairs.set(k, (p = { n: 0, harm: 0, at: [] }))
    p.n++; p.harm += ev[e + 11]; p.at.push(e)
  }
  const list = [...pairs].map(([k, p]) => {
    const mid = p.at.sort((a, b) => ev[a + 10] - ev[b + 10])[Math.floor(p.at.length * 0.6)]
    return { a: Math.floor(k / 4096), b: k % 4096, n: p.n, harm: p.harm, ev: Array.from(ev.subarray(mid, mid + EV_STRIDE)) }
  }).sort((a, b) => b.n - a.n)
  return { runs, crashed, crashes: ev.length / EV_STRIDE, harm, bins, pairs: list, ev, done }
}
const concat = (a: Float32Array[]) => { const o = new Float32Array(a.reduce((n, q) => n + q.length, 0)); let p = 0; for (const q of a) { o.set(q, p); p += q.length } return o }
/** Sped-up clips play slower than they were saved, so there is time to see the ghosts. */
const pace = () => { const s = get().speedup; return s > 2 ? Math.max(0.35, 1.4 / Math.sqrt(s)) : 1 }
export const clipSpan = () => (get().footage?.duration ?? 1) * get().speedup

async function batch(fixes: Fix[], runs: number, live: () => boolean, onPart?: (r: Result) => void, care = get().care): Promise<Result | null> {
  const { agents } = get(), parts: Float32Array[] = [], span = clipSpan()
  let n = 0, shown = 0
  pool ??= new Pool()
  const ok = await pool.run({ agents, fixes, params: { care }, excluded, from: 1, to: runs + 1, chunk: runs > 3000 ? 125 : 100, live, onChunk: (ev, k) => {
    parts.push(ev); n += k
    if (onPart && performance.now() - shown > 130) { shown = performance.now(); onPart(tally(concat(parts), n, false, span)) }
  } })
  return ok ? tally(concat(parts), runs, true, span) : null
}

/** Runs all 10,000 replays: once for the road as filmed, once more with the changes on it. */
export async function simulate(slow = false) {
  const my = ++gen, live = () => my === gen
  const { fixes, care, agents } = get()
  sim = new Sim(agents, fixes, { care }, excluded, sim?.agents === agents ? sim : undefined)
  set({ live: true })
  let base = get().base
  if (!base?.done) {
    if (!screened) {
      // Nobody crashed in the film. Two people who crash in one replay out of eight were measured wrong, not lucky.
      const r = await batch([], 320, live, undefined, 1)
      if (!r || !live()) return
      const bad = r.pairs.filter(p => p.n > r.runs / 8)
      screened = true
      if (bad.length) {
        excluded = [...excluded, ...bad.map(p => p.a * agents.length + p.b)]
        sim = new Sim(agents, fixes, { care }, excluded); set({ overlapping: excluded.length })
        pool!.forget()
      }
    }
    if (slow) await new Promise(r => setTimeout(r, 1600)) // let people see the traffic being recognised first
    if (!live()) return
    base = await batch([], RUNS, live, r => { set({ base: r, ...(fixes.length ? {} : { now: r }) }); if (!fixes.length) stage?.setEvents(r.ev, r.runs, false) })
    if (!base || !live()) return
    set({ base })
    if (stage) { stage.heatRef = 0; stage.setEvents(base.ev, base.runs, true); stage.heatRef = stage.heatPeak }
  }
  const now = fixes.length ? await batch(fixes, RUNS, live, r => { if (r.runs >= 900) { set({ now: r }); stage?.setEvents(r.ev, r.runs, false) } }) : base
  if (!now || !live()) return
  set({ now, live: false }); stage?.setEvents(now.ev, now.runs, true)
}
/** Fast, rougher count used while something is being dragged. */
let quickBusy = false, quickAgain = false
async function quick() {
  if (quickBusy) { quickAgain = true; return }
  quickBusy = true
  const my = ++gen, { fixes, base } = get()
  if (base?.done) {
    const r = await batch(fixes, 900, () => my === gen)
    if (r && my === gen) { set({ now: r, live: true }); stage?.setEvents(r.ev, r.runs, false) }
  }
  quickBusy = false
  if (quickAgain) { quickAgain = false; quick() }
}

let careTimer = 0
export function setCare(care: number) {
  set({ care, base: null, watching: null, found: null }); stage?.setReplay(null); stage?.setHints([])
  clearTimeout(careTimer); careTimer = window.setTimeout(() => { stage?.clearGhosts(); if (stage) stage.heatRef = 0; simulate() }, 200)
}

/* ---------- changes to the road ---------- */

/** Direction of the nearest vehicle path, so new humps and lines land square across the lane. */
export function across(x: number, y: number): number {
  let best = 49, h = 0
  for (const a of get().agents) if (isMotor(a.cls)) for (let i = 0; i < a.px.length; i += 2) {
    const d = (a.px[i] - x) ** 2 + (a.py[i] - y) ** 2
    if (d < best) { best = d; h = a.ph[i] }
  }
  return h + Math.PI / 2
}
/** Stretches a hump or line over the whole carriageway: every vehicle path that crosses here, side by side. */
function span(x: number, y: number, angle: number): { x: number; y: number; size: number } {
  const ux = Math.cos(angle), uy = Math.sin(angle), at: number[] = []
  for (const a of get().agents) {
    if (!isMotor(a.cls)) continue
    for (let i = 4, prev = 0; i < a.px.length; i += 4) {
      const dx = a.px[i] - x, dy = a.py[i] - y, q = -dx * uy + dy * ux, along = dx * ux + dy * uy
      if (i > 4 && prev * q <= 0 && Math.abs(q - prev) < 2 && Math.abs(along) < 14 && Math.abs(Math.sin(a.ph[i] - angle)) > 0.8) at.push(along)
      prev = q
    }
  }
  at.sort((p, q) => p - q)
  let lo = 0, hi = 0
  for (const p of at.filter(p => p >= 0)) if (p - hi < 4.5) hi = p
  for (const p of at.filter(p => p < 0).reverse()) if (lo - p < 4.5) lo = p
  const size = Math.min(22, Math.max(6.5, hi - lo + 3)), mid = hi - lo > 1 ? (lo + hi) / 2 : 0
  return { x: x + ux * mid, y: y + uy * mid, size }
}
const settled = new Set<string>() // sizes the user chose stay as they are
function fitted(f: Fix): Fix { return f.kind === 'sight' || settled.has(f.id) ? f : { ...f, ...span(f.x, f.y, f.angle) } }
export const makeFix = (kind: FixKind, x: number, y: number): Fix => fitted({ id: Math.random().toString(36).slice(2, 8), kind, x, y, angle: across(x, y), size: kind === 'sight' ? 9 : 6.5 })
export function putFix(f: Fix) { leaveWatch(); set(s => ({ fixes: [...s.fixes, f], selected: f.id, found: null })); stage?.setHints([]); simulate() }
const turned = new Set<string>()
export function moveFix(id: string, x: number, y: number, done: boolean) {
  set(s => ({ fixes: s.fixes.map(f => (f.id === id ? fitted({ ...f, x, y, angle: turned.has(id) ? f.angle : across(x, y) }) : f)) }))
  done ? (quickAgain = false, simulate()) : quick()
}
export function editFix(id: string, p: Partial<Fix>) { if (p.angle !== undefined) turned.add(id); if (p.size !== undefined) settled.add(id); set(s => ({ fixes: s.fixes.map(f => (f.id === id ? { ...f, ...p } : f)) })); simulate() }
export function removeFix(id: string) { leaveWatch(); set(s => ({ fixes: s.fixes.filter(f => f.id !== id), selected: null, found: null })); simulate() }
export function clearFixes() { leaveWatch(); set({ fixes: [], selected: null, found: null }); stage?.setHints([]); simulate() }

/** Drops a change where it probably matters: just before the worst crash spot, on the vehicle's way in. */
export function placeForMe(kind: FixKind) {
  const { base, agents } = get(), p = base?.pairs[0]
  if (!p) return
  const i = isMotor(agents[p.a].cls) ? p.a : p.b, a = agents[i], [x, y] = i === p.a ? [p.ev[4], p.ev[5]] : [p.ev[7], p.ev[8]]
  let bi = 0, bd = 1e9
  for (let q = 0; q < a.px.length; q++) { const d = (a.px[q] - x) ** 2 + (a.py[q] - y) ** 2; if (d < bd) { bd = d; bi = q } }
  const q = Math.max(0, bi - Math.round((kind === 'stop' ? 4 : kind === 'sight' ? 0 : 9) / DS))
  putFix(makeFix(kind, a.px[q], a.py[q]))
}

/** Tries a speed breaker all over the junction and keeps the spot that prevents the most crashes. */
export async function findBest() {
  leaveWatch()
  const { agents, base, cam } = get()
  if (!base?.done || !base.crashes || !cam) return
  const spots: { x: number; y: number; h: number; w: number }[] = []
  for (const a of agents) {
    if (!isMotor(a.cls)) continue
    const s0 = a.s[Math.round((a.seen0 - a.t0) / DT)], s1 = a.s[Math.min(a.s.length - 1, Math.round((a.seen1 - a.t0) / DT))]
    for (let s = Math.max(0, s0 - 3); s < s1; s += 3) {
      const i = Math.min(a.px.length - 1, Math.round(s / DS)), x = a.px[i], y = a.py[i], h = a.ph[i], q = toImage(cam, x, y, 0)
      if (q.u < 0.04 || q.u > 0.96 || q.v < 0.04 || q.v > 0.93) continue // only suggest road you can see
      const near = spots.find(p => Math.abs((x - p.x) * Math.cos(p.h) + (y - p.y) * Math.sin(p.h)) < 3 && Math.hypot(p.x - x, p.y - y) < 8 && Math.abs(Math.sin(p.h - h)) < 0.5)
      near ? near.w++ : spots.push({ x, y, h, w: 1 })
    }
  }
  spots.sort((a, b) => b.w - a.w); spots.length = Math.min(spots.length, 18)
  const my = ++gen, live = () => my === gen
  set({ finding: 0, fixes: [], selected: null, found: null, now: base, live: false }); stage?.setHints([])
  type Try = { fix: Fix; gain: number }
  const all: Try[] = spots.map(p => ({ fix: fitted({ id: 'try', kind: 'breaker', x: p.x, y: p.y, angle: p.h + Math.PI / 2, size: 6.5 }), gain: -9 }))
  const ROUGH = 400, FINE = 2500, total = all.length * ROUGH + 3 * FINE
  let n = 0
  // Same luck for every spot, compared with the same replays of the road as filmed.
  const upTo = (runs: number) => { let c = 0; for (let e = 0, last = -1; e < base.ev.length; e += EV_STRIDE) if (base.ev[e] <= runs && base.ev[e] !== last) { c++; last = base.ev[e] } return Math.max(1, c) }
  const trial = async (q: Try, runs: number) => {
    const r = await batch([q.fix], runs, live)
    if (!r || !live()) return
    q.gain = 1 - r.crashed / upTo(runs); n += runs
    const done = all.filter(z => z.gain > -9), top = Math.max(0.01, ...done.map(z => z.gain))
    stage?.setHints(done.map(z => ({ x: z.fix.x, y: z.fix.y, angle: z.fix.angle, gain: z.gain / top, best: z.gain === top })))
    set({ finding: n / total })
  }
  await Promise.all(all.map(q => trial(q, ROUGH)))
  if (!live()) { set({ finding: null }); return }
  const last = all.sort((p, q) => q.gain - p.gain).slice(0, 3)
  await Promise.all(last.map(q => trial(q, FINE)))
  if (!live()) { set({ finding: null }); return }
  const best = last.sort((p, q) => q.gain - p.gain)[0]
  set({ finding: null }); stage?.setHints([])
  if (!best || best.gain <= 0.02) { set({ found: { tried: spots.length, gain: 0 } }); return }
  const f: Fix = { ...best.fix, id: 'best' + my }
  set({ fixes: [f], selected: f.id, found: { tried: spots.length, gain: best.gain } })
  simulate()
}

/* ---------- watching one crash ---------- */

export function watch(ev: number[]) {
  const { agents, names, speedup } = get()
  if (!sim) return
  const [run, t, a, b] = ev, holder: { out?: any } = {}
  const again = sim.run(run, false, holder)
  let hit: number[] | null = null
  for (let e = 0; e < again.length; e += EV_STRIDE) if (again[e + 2] === a && again[e + 3] === b) hit = again.slice(e, e + EV_STRIDE)
  if (!hit) return
  stage?.setReplay({ trace: holder.out, a, b, tCrash: hit[1], x: (hit[4] + hit[7]) / 2, y: (hit[5] + hit[8]) / 2 })
  const slips = sim.explain(run, a, b).map(s => slip(names[s.who], s.what, s.amount, agents[s.who].cls))
  const striker = isMotor(agents[a].cls) && !isMotor(agents[b].cls) ? a : isMotor(agents[b].cls) && !isMotor(agents[a].cls) ? b : hit[1] && a
  set({ watching: { ev: hit, title: `${names[striker]} hits ${names[striker === a ? b : a].toLowerCase()}`, slips, speed: hit[10] * 3.6, harm: hit[11] }, selected: null, checking: false })
  video.loop = false
  video.playbackRate = Math.max(0.0625, Math.min(1, 0.7 / speedup))
  video.currentTime = Math.max(0, (t - 4.2) / speedup); video.play().catch(() => {})
}
function slip(who: string, what: string, v: number, cls: Cls): Slip {
  const n = Math.abs(v), s = n.toFixed(1), moves = cls === 'person' ? 'walks' : cls === 'bicycle' ? 'rides' : 'drives'
  switch (what) {
    case 'late': return { text: `${who} brakes ${s} s late`, undo: 'braked on time' }
    case 'attention': return { text: `${who} looks away for ${s} s`, undo: 'kept looking' }
    case 'pace': return { text: `${who} ${moves} ${Math.round(n * 100)}% ${v > 0 ? 'faster' : 'slower'}`, undo: 'kept the same pace' }
    case 'timing': return { text: `${who} arrives ${s} s ${v > 0 ? 'later' : 'earlier'}`, undo: 'arrived at the same moment' }
    case 'reaction': return { text: `${who} takes ${s} s to react`, undo: 'reacted quickly' }
    default: return { text: `${who} drifts ${Math.round(n * 100)} cm to the ${v > 0 ? 'left' : 'right'}`, undo: 'held the line' }
  }
}
export function leaveWatch() {
  if (!get().watching) return
  stage?.setReplay(null); set({ watching: null }); video.loop = true; video.playbackRate = pace(); video.play().catch(() => {})
}
// Hold on the moment of impact, then run it again.
let holdUntil = 0
export function tick() {
  const { watching, speedup } = get()
  if (!watching) return
  const t = video.currentTime * speedup, tc = watching.ev[1]
  if (!holdUntil && (t > tc + 1.6 || video.ended)) { holdUntil = performance.now() + 900; video.pause() }
  if (holdUntil && performance.now() > holdUntil) { holdUntil = 0; video.currentTime = Math.max(0, (tc - 4.2) / speedup); video.play().catch(() => {}) }
}

export { SAMPLES }
