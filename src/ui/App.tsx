import { useEffect, useRef, useState } from 'react'
import { attach, getStage, goHome, loadFile, loadSample, SAMPLES, stopScan, tick, useApp, video } from '../app'
import { Stage } from '../render/stage'
import { Labels } from './Labels'
import { Overlay } from './Overlay'
import { Calibrate, Results, WatchCard } from './Panels'
import { Recorder } from './Recorder'
import { I, Icon } from './signs'
import { Timeline } from './Timeline'
import { FixBar, Tray } from './Tray'

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null), side = useRef<HTMLElement>(null)
  const phase = useApp(s => s.phase), checking = useApp(s => s.checking), watching = useApp(s => s.watching)
  const [ok, setOk] = useState(true), [film, setFilm] = useState(false), [over, setOver] = useState(false)

  useEffect(() => {
    let s: Stage
    try { s = new Stage(canvas.current!) } catch { setOk(false); return }
    attach(s); s.onFrame = tick
    if (import.meta.env.DEV) (window as any).app = { stage: s, useApp, video }
    return () => s.dispose()
  }, [])

  // The picture uses whatever room the panels leave.
  useEffect(() => {
    const fit = () => {
      const w = innerWidth, wide = w > 860, on = phase === 'ready' || phase === 'empty'
      getStage()?.setInset(!on ? { l: 0, r: 0, t: 0, b: 0 } : wide ? { l: 104, r: 356, t: 64, b: 96 } : { l: 0, r: 0, t: 56, b: Math.round(innerHeight * 0.46) })
    }
    fit(); addEventListener('resize', fit); return () => removeEventListener('resize', fit)
  }, [phase])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,button,select,textarea') && e.key !== 'Escape') return
      if (e.key === ' ' && phase === 'ready') { e.preventDefault(); video.paused ? video.play() : video.pause() }
      if (e.key === 'Escape') useApp.setState({ selected: null, checking: false })
    }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [phase])

  const take = (f?: File | null) => { if (!f) return; if (!f.type.startsWith('video/') && !/\.(mp4|webm|mov|mkv|ogv)$/i.test(f.name)) return useApp.setState({ error: 'That file is not a video.' }); loadFile(f) }
  const working = phase === 'ready' || phase === 'empty'
  return (
    <div className="app" data-phase={phase} onDragOver={e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setOver(true) } }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]) }}>
      <canvas ref={canvas} className="stage" aria-label="The junction with ghost crashes on top" />
      <Overlay />
      {working && <Labels />}
      {!ok && <div className="blocker"><p>This page draws in 3D and needs WebGL. Turn on hardware acceleration in your browser settings, then reload.</p></div>}
      {phase === 'intro' && <Intro onFile={take} onFilm={() => setFilm(true)} />}
      {phase === 'loading' && <div className="wait" role="status"><i className="dash" />Loading the junction</div>}
      {phase === 'scan' && <Scan />}
      {working && <>
        <TopBar onFile={take} onFilm={() => setFilm(true)} />
        {phase === 'ready' && <Tray />}
        <aside className="side" ref={side}>{checking ? <Calibrate /> : watching ? <WatchCard /> : <Results />}</aside>
        <Timeline />
        <FixBar />
      </>}
      {film && <Recorder onClose={() => setFilm(false)} onDone={b => { setFilm(false); loadFile(b) }} />}
      {over && <div className="drop">Drop your junction video</div>}
    </div>
  )
}

function Pick({ onFile, children, className }: { onFile: (f?: File | null) => void; children: React.ReactNode; className?: string }) {
  return <label className={className}><input type="file" accept="video/*,.mkv" onChange={e => { onFile(e.target.files?.[0]); e.target.value = '' }} />{children}</label>
}

function Intro({ onFile, onFilm }: { onFile: (f?: File | null) => void; onFilm: () => void }) {
  const error = useApp(s => s.error)
  return (
    <main className="intro">
      <div className="gantry">
        <h1>See the crash<br />before it happens</h1>
        <p>Film a junction. This page turns the traffic into moving models and replays it 10,000 times with small human slips: a driver brakes late, a walker looks away. Where ghosts pile up, someone is likely to get hit.</p>
        {error && <p className="err" role="alert">{error}</p>}
        <div className="acts">
          <button className="btn main" onClick={() => loadSample(SAMPLES[0])}>Replay a real junction</button>
          <Pick onFile={onFile} className="btn">Use my own video</Pick>
          <button className="btn" onClick={onFilm}>Film one now</button>
        </div>
        <small>Your video never leaves this device. For your own clip, a 41 MB recognition model downloads once.</small>
      </div>
      <i className="post l" /><i className="post r" />
    </main>
  )
}

function Scan() {
  const s = useApp(q => q.scan)
  if (!s) return null
  const load = s.stage === 'loading'
  return (
    <div className="scanning sign" role="status">
      <strong>{load ? 'Getting the recognition model' : 'Watching the traffic'}</strong>
      <div className="bar"><i style={{ width: `${s.part * 100}%` }} /></div>
      <p>{load ? 'Only needed the first time.' : `${s.dets.length} road users in view. About ${s.eta > 90 ? Math.round(s.eta / 60) + ' minutes' : Math.max(1, Math.round(s.eta)) + ' seconds'} left${s.device === 'wasm' ? '. No graphics acceleration here, so this is slower.' : '.'}`}</p>
      <div className="acts">
        {!load && s.t > 4 && <button className="btn" onClick={() => stopScan(true)}>Use what you have so far</button>}
        <button className="btn quiet" onClick={() => stopScan(false)}>Cancel</button>
      </div>
    </div>
  )
}

function TopBar({ onFile, onFilm }: { onFile: (f?: File | null) => void; onFilm: () => void }) {
  const clip = useApp(s => s.clip), view = useApp(s => s.view), pile = useApp(s => s.pile), heat = useApp(s => s.heat), boxes = useApp(s => s.boxes)
  const menu = useRef<HTMLDetailsElement>(null), shut = () => menu.current?.removeAttribute('open')
  const set = useApp.setState
  return (
    <header className="top">
      <button className="brand" onClick={goHome} aria-label="Back to start"><Icon d={I.left} />Tomorrow&rsquo;s Crash</button>
      <details className="menu" ref={menu} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) shut() }}>
        <summary><b>{clip?.title}</b><span>{clip?.place}</span></summary>
        <div>
          {SAMPLES.map(s => <button key={s.id} aria-current={clip?.sample === s.id} onClick={() => { shut(); loadSample(s) }}>{s.title}<span>{s.place}</span></button>)}
          <Pick onFile={f => { shut(); onFile(f) }}>Use my own video</Pick>
          <button onClick={() => { shut(); onFilm() }}>Film one now</button>
          {clip?.by && <a href={clip.link} target="_blank" rel="noreferrer">Video by {clip.by}</a>}
        </div>
      </details>
      <div className="gap" />
      <div className="toggles">
        <button aria-pressed={pile} onClick={() => set({ pile: !pile })} title="Off: ghosts only flash at the moment they crash">Pile up</button>
        <button aria-pressed={heat} onClick={() => set({ heat: !heat })}>Hot spots</button>
        <button aria-pressed={boxes} onClick={() => set({ boxes: !boxes })}>Recognition</button>
      </div>
      <div className="seg" role="group" aria-label="View">
        {(['video', 'orbit', 'top'] as const).map(v => <button key={v} aria-pressed={view === v} onClick={() => set({ view: v })}>{v === 'video' ? 'Video' : v === 'orbit' ? '3D' : <><i>From </i>above</>}</button>)}
      </div>
    </header>
  )
}
