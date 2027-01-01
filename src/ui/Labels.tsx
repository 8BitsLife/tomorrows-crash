import { useEffect, useRef } from 'react'
import { getStage, useApp, video } from '../app'
import { DT } from '../core/types'

/** Name tags that follow the two people in the crash being watched. */
export function Labels() {
  const w = useApp(s => s.watching), names = useApp(s => s.names), a = useRef<HTMLDivElement>(null), b = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!w) return
    let raf = 0
    const st = getStage()!
    const go = () => {
      raf = requestAnimationFrame(go)
      const r = (st as any).replay as { trace: { t0: number; steps: number; data: Float32Array }; a: number; b: number; tCrash: number } | null
      const s = useApp.getState()
      if (!r) return
      const n = s.agents.length, t = Math.min(video.currentTime * s.speedup, r.tCrash), k = Math.max(0, Math.min(r.trace.steps - 1, Math.round((t - r.trace.t0) / DT)))
      let first: { x: number; y: number } | null = null
      for (const [el, i] of [[a.current, r.a], [b.current, r.b]] as const) {
        if (!el) continue
        const o = (k * n + i) * 4, d = r.trace.data, p = d[o + 3] ? st.groundToScreen(d[o], d[o + 1], s.agents[i].H + 0.5) : null
        if (p && first && Math.abs(p.x - first.x) < 100 && Math.abs(p.y - first.y) < 36) p.y = first.y + (p.y > first.y ? 36 : -36)
        first = p
        el.style.opacity = p ? '1' : '0'
        if (p) el.style.transform = `translate(${p.x}px,${p.y}px) translate(-50%,-100%)`
        el.dataset.state = d[o + 3] === 2 ? 'away' : d[o + 3] === 3 ? 'brake' : d[o + 3] === 4 ? 'hit' : ''
      }
    }
    go(); return () => cancelAnimationFrame(raf)
  }, [w])
  if (!w) return null
  return <>{([[a, w.ev[2]], [b, w.ev[3]]] as const).map(([r, i]) => <div key={i} ref={r} className="tag"><b>{names[i]}</b><span className="away">not looking</span><span className="brake">braking hard</span></div>)}</>
}
