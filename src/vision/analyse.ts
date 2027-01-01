import type { Det, Footage, Frame } from '../core/types'

export type Progress =
  | { stage: 'loading'; part: number }
  | { stage: 'watching'; part: number; t: number; dets: Det[]; device: string; eta: number }

let worker: Worker | null = null
let ready: Promise<string> | null = null
let onLoad: ((p: number) => void) | null = null
let pending: { ok: (d: Det[]) => void; no: (e: Error) => void } | null = null

/** Starts the detector once and keeps it warm for later clips. */
export function warmUp(cb?: (p: number) => void): Promise<string> {
  if (cb) onLoad = cb
  if (ready) return ready
  worker = new Worker(new URL('./detector.worker.ts', import.meta.url), { type: 'module' })
  ready = new Promise((ok, no) => {
    const files = new Map<string, [number, number]>()
    worker!.onmessage = e => {
      const m = e.data
      if (m.type === 'loading') { files.set(m.file, [m.loaded, m.total]); let a = 0, b = 0; files.forEach(([x, y]) => { a += x; b += y }); onLoad?.(a / b) }
      if (m.type === 'ready') ok(m.device)
      if (m.type === 'dets') { pending?.ok(m.dets); pending = null }
      if (m.type === 'error') { const err = new Error(m.message); if (pending) { pending.no(err); pending = null } else { ready = null; no(err) } }
    }
    worker!.onerror = e => { ready = null; no(new Error(e.message || 'The detector could not start')) }
    worker!.postMessage({ type: 'load' })
  })
  return ready
}

const seek = (v: HTMLVideoElement, t: number) => new Promise<void>((ok, no) => {
  const timer = setTimeout(() => { off(); no(new Error('The video stopped responding')) }, 15000)
  const off = () => { clearTimeout(timer); v.removeEventListener('seeked', done) }
  const done = () => { off(); ok() }
  v.addEventListener('seeked', done)
  v.currentTime = t
})

/** Watches a clip frame by frame and records everyone in it. */
export async function analyse(video: HTMLVideoElement, opts: { step: number; closeups: boolean; from?: number; to?: number; signal?: AbortSignal; onProgress?: (p: Progress) => void }): Promise<Footage> {
  const device = await warmUp(p => opts.onProgress?.({ stage: 'loading', part: p }))
  const W = video.videoWidth, H = video.videoHeight, frames: Frame[] = []
  const from = opts.from ?? 0, to = Math.min(video.duration - 0.03, opts.to ?? Infinity)
  const crops: [number, number, number, number][] = [[0, 0, 1, 1]]
  if (opts.closeups) {
    // Square close-ups along the long side, so small people keep their detail.
    const long = Math.max(W, H), short = Math.min(W, H), n = Math.max(2, Math.ceil(long / short)), k = short / long
    for (let i = 0; i < n; i++) { const o = (i * (1 - k)) / (n - 1); crops.push(W >= H ? [o, 0, k, 1] : [0, o, 1, k]) }
  }
  const total = Math.floor((to - from) / opts.step) + 1, began = performance.now()
  for (let i = 0; i < total; i++) {
    if (opts.signal?.aborted) throw new DOMException('Stopped', 'AbortError')
    const t = from + i * opts.step
    await seek(video, t)
    const list = await Promise.all(crops.map(async ([x, y, w, h]) => ({
      x, y, w, h, bmp: await createImageBitmap(video, Math.round(x * W), Math.round(y * H), Math.round(w * W), Math.round(h * H), { resizeWidth: 640, resizeHeight: 640, resizeQuality: 'medium' }),
    })))
    const dets = await new Promise<Det[]>((ok, no) => { pending = { ok, no }; worker!.postMessage({ type: 'frame', id: i, crops: list }, list.map(c => c.bmp)) })
    frames.push({ t, dets })
    const spent = (performance.now() - began) / 1000
    opts.onProgress?.({ stage: 'watching', part: (i + 1) / total, t, dets, device, eta: (spent / (i + 1)) * (total - i - 1) })
  }
  return { w: W, h: H, duration: video.duration, frames }
}

/** Compact form for saving. */
export const pack = (f: Footage) => ({ w: f.w, h: f.h, d: f.duration, f: f.frames.map(q => [+q.t.toFixed(3), q.dets.flatMap(d => [d.c, Math.round(d.s * 100), ...[d.x, d.y, d.w, d.h].map(v => Math.round(v * 1e4))])]) })
export const unpack = (p: any): Footage => ({
  w: p.w, h: p.h, duration: p.d,
  frames: p.f.map(([t, a]: [number, number[]]) => {
    const dets: Det[] = []
    for (let i = 0; i < a.length; i += 6) dets.push({ c: a[i], s: a[i + 1] / 100, x: a[i + 2] / 1e4, y: a[i + 3] / 1e4, w: a[i + 4] / 1e4, h: a[i + 5] / 1e4 })
    return { t, dets }
  }),
})
