import { useEffect, useRef, useState } from 'react'
import { BINS, clipSpan, leaveWatch, useApp, video } from '../app'
import { I, Icon } from './signs'

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** The scrubber is also the chart: height is how many replays crash at that moment of the clip. */
export function Timeline() {
  const { base, now, fixes, playing, watching } = useApp(), head = useRef<HTMLElement>(null), time = useRef<HTMLTimeElement>(null), track = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    let raf = 0
    const go = () => {
      raf = requestAnimationFrame(go)
      const p = video.duration ? video.currentTime / video.duration : 0
      if (head.current) head.current.style.left = `${p * 100}%`
      if (time.current) time.current.textContent = clock(video.currentTime)
      track.current?.setAttribute('aria-valuenow', String(Math.round(video.currentTime)))
    }
    go(); return () => cancelAnimationFrame(raf)
  }, [])
  const rate = (r: typeof base, i: number) => (r ? (r.bins[i] / r.runs) * 10000 : 0)
  const max = Math.max(1, ...Array.from({ length: BINS }, (_, i) => Math.max(rate(base, i), rate(now, i))))
  const at = (e: { clientX: number }) => { const b = track.current!.getBoundingClientRect(); return Math.min(0.999, Math.max(0, (e.clientX - b.left) / b.width)) }
  const seek = (p: number) => { if (watching) leaveWatch(); video.currentTime = p * video.duration }
  const changed = fixes.length > 0
  return (
    <footer className="time">
      <button className="playbtn" aria-label={playing ? 'Pause' : 'Play'} onClick={() => (video.paused ? video.play() : video.pause())}><Icon d={playing ? I.pause : I.play} /></button>
      <time ref={time}>0:00</time>
      <div className="track" ref={track} role="slider" tabIndex={0} aria-label="Clip position. Bars show when replays crash" aria-valuemin={0} aria-valuemax={Math.round(video.duration || 0)}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); seek(at(e)) }}
        onPointerMove={e => { const p = at(e); setHover(p); if (e.buttons) seek(p) }} onPointerLeave={() => setHover(null)}
        onKeyDown={e => { if (e.key === 'ArrowRight') seek(Math.min(0.999, (video.currentTime + 0.5) / video.duration)); if (e.key === 'ArrowLeft') seek(Math.max(0, (video.currentTime - 0.5) / video.duration)) }}>
        <svg viewBox={`0 0 ${BINS} 40`} preserveAspectRatio="none" aria-hidden>
          {changed && base?.bins.map((_, i) => { const h = (rate(base, i) / max) * 38; return <rect key={'b' + i} x={i + 0.12} width={0.76} y={40 - h} height={h} className="was" /> })}
          {now?.bins.map((_, i) => { const h = (rate(now, i) / max) * 38; return <rect key={i} x={i + 0.12} width={0.76} y={40 - h} height={h} className="is" /> })}
        </svg>
        <i ref={head as any} className="head" />
        {hover !== null && now && (() => { const i = Math.floor(hover * BINS); return <div className="tip" style={{ left: `${Math.min(92, Math.max(8, hover * 100))}%` }}><b>{Math.round(rate(now, i)).toLocaleString('en')}</b> crash around {clock(hover * (video.duration || 0))}{changed && <span>{Math.round(rate(base, i)).toLocaleString('en')} as filmed</span>}</div> })()}
      </div>
      <span className="axis">{clock(video.duration || 0)}<span className="sr">Crashes over {Math.round(clipSpan())} seconds</span></span>
    </footer>
  )
}
