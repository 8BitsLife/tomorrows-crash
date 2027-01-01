/// <reference lib="webworker" />
import { AutoModelForObjectDetection, env, Tensor } from '@huggingface/transformers'
import type { Det } from '../core/types'

env.allowLocalModels = false
const SIZE = 640
/** COCO class index to ours. */
const MAP: Record<number, number> = { 0: 0, 1: 1, 3: 2, 2: 3, 5: 4, 7: 5 }

let model: any, device = ''
const canvas = new OffscreenCanvas(SIZE, SIZE)
const ctx = canvas.getContext('2d', { willReadFrequently: true })!

async function load() {
  const progress_callback = (p: any) => { if (p.status === 'progress' && p.total) postMessage({ type: 'loading', loaded: p.loaded, total: p.total, file: p.file }) }
  let gpu = false
  try { gpu = !!(await (navigator as any).gpu?.requestAdapter()) } catch { /* no GPU */ }
  if (gpu) {
    try {
      model = await AutoModelForObjectDetection.from_pretrained('onnx-community/dfine_s_coco-ONNX', { device: 'webgpu', dtype: 'fp32', progress_callback })
      device = 'webgpu'
      await infer(new Float32Array(3 * SIZE * SIZE)) // compile shaders now, not on the first frame
    } catch (e) { console.warn('GPU detector failed, using the processor', e); model = null }
  }
  if (!model) {
    model = await AutoModelForObjectDetection.from_pretrained('onnx-community/dfine_n_coco-ONNX', { device: 'wasm', dtype: 'fp32', progress_callback })
    device = 'wasm'
  }
  postMessage({ type: 'ready', device })
}

const infer = (data: Float32Array) => model({ pixel_values: new Tensor('float32', data, [1, 3, SIZE, SIZE]) })

async function detect(bmp: ImageBitmap): Promise<Det[]> {
  ctx.drawImage(bmp, 0, 0, SIZE, SIZE)
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data, n = SIZE * SIZE, x = new Float32Array(3 * n)
  for (let i = 0, j = 0; i < n; i++, j += 4) { x[i] = px[j] / 255; x[i + n] = px[j + 1] / 255; x[i + 2 * n] = px[j + 2] / 255 }
  const out = await infer(x)
  const L = out.logits.data as Float32Array, B = out.pred_boxes.data as Float32Array
  const [, q, k] = out.logits.dims, dets: Det[] = []
  for (let i = 0; i < q; i++) {
    let best = -1, score = -9
    for (const c in MAP) { const v = L[i * k + +c]; if (v > score) { score = v; best = +c } }
    const s = 1 / (1 + Math.exp(-score))
    if (s > 0.18) dets.push({ c: MAP[best], s, x: B[i * 4], y: B[i * 4 + 1], w: B[i * 4 + 2], h: B[i * 4 + 3] })
  }
  return dets
}

const iou = (a: Det, b: Det) => {
  const w = Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2)
  const h = Math.min(a.y + a.h / 2, b.y + b.h / 2) - Math.max(a.y - a.h / 2, b.y - b.h / 2)
  if (w <= 0 || h <= 0) return 0
  return (w * h) / (a.w * a.h + b.w * b.h - w * h)
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data
  try {
    if (m.type === 'load') await load()
    if (m.type === 'frame') {
      const all: Det[] = []
      for (const { bmp, x, y, w, h } of m.crops as { bmp: ImageBitmap; x: number; y: number; w: number; h: number }[]) {
        const whole = w > 0.99 && h > 0.99
        for (const d of await detect(bmp)) {
          // A box cut by the inner edge of a close-up is only part of a road user.
          const e = 0.008
          if (!whole && ((d.x - d.w / 2 < e && x > 0.001) || (d.x + d.w / 2 > 1 - e && x + w < 0.999) || (d.y - d.h / 2 < e && y > 0.001) || (d.y + d.h / 2 > 1 - e && y + h < 0.999))) continue
          all.push({ c: d.c, s: d.s, x: x + d.x * w, y: y + d.y * h, w: d.w * w, h: d.h * h })
        }
        bmp.close()
      }
      all.sort((a, b) => b.s - a.s)
      const keep: Det[] = []
      for (const d of all) if (!keep.some(k => iou(k, d) > 0.55 && (k.c === d.c || (k.c > 2 && d.c > 2) || (k.c > 0 && k.c < 3 && d.c > 0 && d.c < 3)))) keep.push(d)
      postMessage({ type: 'dets', id: m.id, dets: keep })
    }
  } catch (err) { postMessage({ type: 'error', message: String((err as Error)?.message ?? err) }) }
}
