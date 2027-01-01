import { useEffect, useRef, useState } from 'react'
import { editFix, getStage, makeFix, moveFix, placeForMe, putFix, removeFix, useApp } from '../app'
import type { FixKind } from '../core/types'
import { I, Icon, Sign, TOOLS } from './signs'

export function Tray() {
  const [held, setHeld] = useState<{ kind: FixKind; x: number; y: number; over: boolean } | null>(null)
  const watching = useApp(s => !!s.watching), ready = useApp(s => !!s.base?.done), any = useApp(s => s.fixes.length > 0), finding = useApp(s => s.finding !== null)
  const start = (kind: FixKind) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!ready || finding || e.button) return
    const el = e.currentTarget, x0 = e.clientX, y0 = e.clientY; let id: string | null = null, moved = false
    el.setPointerCapture(e.pointerId)
    const move = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return
      moved = true
      const under = document.elementFromPoint(m.clientX, m.clientY), st = getStage()!, g = under === st.canvas || id ? st.screenToGround(m.clientX, m.clientY) : null
      // Once over the road, the sign turns into the real thing and results follow the pointer.
      if (g && !id) { const f = makeFix(kind, g.x, g.y); id = f.id; putFix(f) }
      else if (g && id) moveFix(id, g.x, g.y, false)
      setHeld({ kind, x: m.clientX, y: m.clientY, over: !!id })
    }
    const up = (m: PointerEvent) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      setHeld(null)
      if (id) { const g = getStage()!.screenToGround(m.clientX, m.clientY), f = useApp.getState().fixes.find(q => q.id === id); const p = g ?? f; if (p) moveFix(id, p.x, p.y, true) }
      else if (!moved) placeForMe(kind)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  return (
    <nav className="tray" aria-label="Changes to the road">
      {!any && ready && !held && !watching && <p className="hint">Drag onto the road</p>}
      {TOOLS.map(t => (
        <button key={t.kind} disabled={!ready || finding} onPointerDown={start(t.kind)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); placeForMe(t.kind) } }} title={t.does}>
          <Sign kind={t.kind} /><span>{t.name}</span>
        </button>
      ))}
      {held && !held.over && <div className="held" style={{ left: held.x, top: held.y }}><Sign kind={held.kind} /></div>}
    </nav>
  )
}

/** Small controls that float beside the selected road change. */
export function FixBar() {
  const id = useApp(s => s.selected), fixes = useApp(s => s.fixes), ref = useRef<HTMLDivElement>(null), fix = fixes.find(f => f.id === id)
  useEffect(() => {
    if (!id) return
    let raf = 0
    const go = () => {
      raf = requestAnimationFrame(go)
      const f = useApp.getState().fixes.find(q => q.id === id), el = ref.current
      if (!f || !el) return
      const p = getStage()!.groundToScreen(f.x, f.y)
      el.style.visibility = p ? 'visible' : 'hidden'
      if (p) el.style.transform = `translate(${Math.min(innerWidth - 110, Math.max(110, p.x))}px,${Math.max(70, p.y + 34)}px) translateX(-50%)`
    }
    go(); return () => cancelAnimationFrame(raf)
  }, [id])
  if (!fix) return null
  const zone = fix.kind === 'sight'
  return (
    <div className="fixbar" ref={ref} role="toolbar" aria-label="Selected road change">
      {!zone && <><button aria-label="Turn left" onClick={() => editFix(fix.id, { angle: fix.angle + Math.PI / 24 })}><Icon d={I.turnL} /></button><button aria-label="Turn right" onClick={() => editFix(fix.id, { angle: fix.angle - Math.PI / 24 })}><Icon d={I.turnR} /></button></>}
      <button aria-label="Smaller" onClick={() => editFix(fix.id, { size: Math.max(2.5, fix.size - 1) })}><Icon d={I.narrow} /></button>
      <button aria-label="Bigger" onClick={() => editFix(fix.id, { size: Math.min(24, fix.size + 1) })}><Icon d={I.wide} /></button>
      <button aria-label="Remove" onClick={() => removeFix(fix.id)}><Icon d={I.bin} /></button>
    </div>
  )
}
