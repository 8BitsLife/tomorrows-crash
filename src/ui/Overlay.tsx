import { useEffect, useRef } from 'react'
import { getStage, useApp, video } from '../app'
import { boxOf, toGround, toImage } from '../core/camera'
import { observed } from '../core/scene'
import type { Det } from '../core/types'

const INK = ['#FF8A78', '#FFC72C', '#FFC72C', '#FFFFFF', '#FFFFFF', '#FFFFFF']

/** Flat drawing over the video: recognition brackets, and the grid used to check the camera. */
export function Overlay() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let raf = 0, since = 0
    const draw = () => {
      raf = requestAnimationFrame(draw)
      const c = ref.current, st = getStage()
      if (!c || !st) return
      const s = useApp.getState(), g = c.getContext('2d')!, k = Math.min(2, devicePixelRatio)
      const W = c.clientWidth, H = c.clientHeight
      if (c.width !== Math.round(W * k)) c.width = Math.round(W * k)
      if (c.height !== Math.round(H * k)) c.height = Math.round(H * k)
      g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, W, H)
      if (s.phase !== 'ready' && s.phase !== 'empty') since = performance.now()
      const r = st.rect()
      let alpha = 0, dets: Det[] = []
      if (s.phase === 'scan' && s.scan?.stage === 'watching') { dets = s.scan.dets; alpha = 1 }
      else if (s.footage && s.view === 'video' && !s.watching) {
        // On opening a clip, briefly show what was recognised, then get out of the way.
        const age = (performance.now() - since) / 1000
        alpha = s.boxes ? 1 : s.checking ? 0 : age < 2.6 ? 1 : Math.max(0, 1 - (age - 2.6) / 0.8)
        if (alpha > 0) {
          const F = s.footage.frames; let a = 0, b = F.length - 1
          while (a < b) { const m = (a + b + 1) >> 1; F[m].t <= video.currentTime + 0.02 ? (a = m) : (b = m - 1) }
          dets = F[a]?.dets ?? []
        }
      }
      if (alpha > 0) {
        g.globalAlpha = alpha; g.lineWidth = 2
        for (const d of dets) {
          if (d.s < 0.4) continue
          const x = r.x + (d.x - d.w / 2) * r.w, y = r.y + (d.y - d.h / 2) * r.h, w = d.w * r.w, h = d.h * r.h, q = Math.min(14, w / 3, h / 3)
          g.strokeStyle = INK[d.c]; g.beginPath()
          for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x + w, y + h, -1, -1], [x, y + h, 1, -1]]) { g.moveTo(cx + sx * q, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + sy * q) }
          g.stroke()
        }
      }
      if (s.checking && s.cam && s.view === 'video') {
        const cam = s.cam, P = (x: number, y: number, z = 0) => { const p = toImage(cam, x, y, z); return p.d > 0.5 ? [r.x + p.u * r.w, r.y + p.v * r.h] : null }
        g.save(); g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip()
        g.globalAlpha = 0.5; g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath()
        const c0 = toGround(cam, 0.5, 0.7) ?? { x: 0, y: 20 }, ox = Math.round(c0.x / 5) * 5, oy = Math.round(c0.y / 5) * 5
        const line = (x0: number, y0: number, x1: number, y1: number) => { let pen = false; for (let i = 0; i <= 24; i++) { const p = P(x0 + (x1 - x0) * i / 24, y0 + (y1 - y0) * i / 24); if (!p) { pen = false; continue } pen ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); pen = true } }
        for (let i = -12; i <= 12; i++) { line(ox + i * 5, oy - 60, ox + i * 5, oy + 60); line(ox - 60, oy + i * 5, ox + 60, oy + i * 5) }
        g.stroke(); g.globalAlpha = 1
        for (const a of s.agents) {
          const p = observed(a, video.currentTime * s.speedup)
          if (!p) continue
          const b = boxOf(cam, p[0], p[1], p[2], a.cls)
          g.strokeStyle = '#FFC72C'; g.lineWidth = 2; g.strokeRect(r.x + b[0] * r.w, r.y + b[1] * r.h, (b[2] - b[0]) * r.w, (b[3] - b[1]) * r.h)
        }
        g.restore()
      }
      g.globalAlpha = 1
    }
    draw(); return () => cancelAnimationFrame(raf)
  }, [])
  return <canvas ref={ref} className="over" aria-hidden />
}
