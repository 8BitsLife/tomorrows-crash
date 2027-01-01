import { useMemo } from 'react'
import { adjustCam, clearFixes, clipSpan, findBest, leaveWatch, resetCam, RUNS, setCare, setSpeedup, useApp, watch } from '../app'
import { I, Icon } from './signs'

const f = (n: number) => Math.round(n).toLocaleString('en')
const per = (n: number, runs: number) => (n / Math.max(1, runs)) * RUNS

/** 95% range for a share (Wilson). */
function range(k: number, n: number): [number, number] {
  const z = 1.96, p = k / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, w = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d
  return [Math.max(0, m - w) * RUNS, (m + w) * RUNS]
}

export function Results() {
  const { base, now, live, fixes, care, agents, parked, finding, found, phase, names, speedup, overlapping } = useApp()
  const crash = now ? per(now.crashed, now.runs) : 0, before = base ? per(base.crashed, base.runs) : 0
  const stale = live && !!now?.done // a finished count still on show while a new one starts
  const cut = !stale && base?.done && fixes.length && before ? 1 - crash / before : null
  const r = useMemo(() => (now ? range(now.crashed, now.runs) : null), [now])
  if (phase === 'empty') return (
    <section className="sign">
      <h2>Not enough moving traffic</h2>
      <p>Only {agents.length} moving road {agents.length === 1 ? 'user was' : 'users were'} recognised. Use a steady clip filmed from above eye level, with the whole junction in view.</p>
      <button className="btn" onClick={() => useApp.setState({ checking: true })}>Check the camera</button>
    </section>
  )
  const counting = now && !now.done
  return (
    <section className="sign" aria-live="off">
      <h2>{fixes.length ? 'With your changes' : 'As filmed'}</h2>
      <p className={`big ${live ? 'live' : ''}`}><strong>{now ? f(crash) : '0'}</strong><span>of 10,000 replays<br />end in a crash</span></p>
      <div className="pair" aria-label="Comparison">
        <div><span>As filmed</span><i style={{ transform: `scaleX(${before ? before / Math.max(before, crash) : 0})` }} /><b>{f(before)}</b></div>
        {fixes.length > 0 && <div className="mine"><span>Changed</span><i style={{ transform: `scaleX(${stale ? 0 : crash / Math.max(before, crash, 1)})` }} /><b>{stale ? '' : f(crash)}</b></div>}
      </div>
      {cut !== null && <p className="cut">{Math.abs(cut) < 0.03 ? 'No real difference.' : cut > 0 ? <><b>{Math.round(cut * 100)}% fewer</b> replays crash.</> : <><b>{Math.round(-cut * 100)}% more</b> replays crash. This change makes it worse.</>}</p>}
      <p className="fine">{stale ? 'Replaying with the same luck' : counting ? `Replay ${f(now.runs)} of 10,000` : now && r && !now.crashes && !before ? 'Nobody came close enough to crash. Try a longer or busier clip, or make everyone more careless.' : now && r ? `Someone on foot or two wheels is badly hurt in ${f(per(now.harm, now.runs))}${cut !== null && base ? `, against ${f(per(base.harm, base.runs))} as filmed` : ''}. Chance alone would move the crash count between ${f(r[0])} and ${f(r[1])}.` : 'Rebuilding the traffic'}</p>

      <div className="row">
        {finding !== null
          ? <div className="finding" role="status"><div className="bar"><i style={{ width: `${finding * 100}%` }} /></div>Trying a speed breaker everywhere</div>
          : <button className="btn main" disabled={!base?.done || !base.crashes} onClick={findBest}>Find the best spot</button>}
        {fixes.length > 0 && finding === null && <button className="btn quiet" onClick={clearFixes}>Clear road</button>}
      </div>
      {found && <p className="fine">{found.gain > 0 ? `Best of ${found.tried} spots tried. Drag it to compare.` : `Tried ${found.tried} spots. None helped here.`}</p>}

      <label className="care"><span>How careless is everyone?</span>
        <input type="range" min={0.4} max={2} step={0.1} value={care} onChange={e => setCare(+e.target.value)} />
        <span className="ends"><i>Careful</i><i>Typical</i><i>Careless</i></span>
      </label>

      {now && now.pairs.length > 0 && <>
        <h3>Watch a likely crash</h3>
        <ul className="list">{now.pairs.slice(0, 4).map(p => <li key={`${p.a}-${p.b}`}><button disabled={stale} onClick={() => watch(p.ev)}><Icon d={I.play} /><span>{names[p.a]} and {names[p.b]?.toLowerCase()}</span><b>{f(per(p.n, now.runs))}</b></button></li>)}</ul>
      </>}
      <p className="note">Relative risk, not a forecast. {agents.length} moving road users over {Math.round(clipSpan())} seconds{parked ? `, ${parked} standing still left out` : ''}{overlapping ? `, ${overlapping} pairs too close to judge` : ''}.{speedup > 1 ? ` Clip treated as ${speedup}× sped up.` : ''} <button className="link" onClick={() => useApp.setState({ checking: true, selected: null, view: 'video' })}>Check the camera</button></p>
    </section>
  )
}

export function WatchCard() {
  const w = useApp(s => s.watching)!
  return (
    <section className="sign warn">
      <h2>Replay {f(w.ev[0])}</h2>
      <p className="event">{w.title}</p>
      <dl><div><dt>Impact</dt><dd>{f(w.speed)} km/h</dd></div>{w.harm > 0 && <div><dt>Badly hurt</dt><dd>{w.harm < 0.01 ? 'under 1' : Math.round(w.harm * 100)}% likely</dd></div>}</dl>
      {w.slips.length ? <>
        <h3>What was different</h3>
        <ul className="slips">{w.slips.slice(0, 3).map(s => <li key={s.text}>{s.text}</li>)}</ul>
        <p className="fine">Undo {w.slips.length > 1 ? 'any one of these' : 'this one thing'} and this crash does not happen.</p>
      </> : <p className="fine">No single slip explains this one. Several small ones had to line up.</p>}
      <button className="btn main" onClick={leaveWatch}>Back to all crashes</button>
    </section>
  )
}

export function Calibrate() {
  const { cam, speedup, camError } = useApp()
  if (!cam) return null
  const deg = 180 / Math.PI
  const S = (label: string, value: number, min: number, max: number, step: number, show: string, on: (v: number) => void) => (
    <label className="care"><span>{label}<b>{show}</b></span><input type="range" min={min} max={max} step={step} value={value} onChange={e => on(+e.target.value)} /></label>
  )
  return (
    <section className="sign">
      <h2>Check the camera</h2>
      <p>The camera position was worked out from the sizes of people and cars. The grid should lie flat on the road in 5 metre squares, and yellow boxes should fit the traffic.</p>
      {camError > 0.3 && <p className="cut">The automatic fit was rough on this clip. Adjust it here.</p>}
      {S('Tilt', cam.pitch * deg, 3, 88, 0.5, `${(cam.pitch * deg).toFixed(0)}° down`, v => adjustCam({ pitch: v / deg }))}
      {S('Height', Math.log(cam.height), 0.4, 5, 0.01, `${cam.height.toFixed(1)} m`, v => adjustCam({ height: Math.exp(v) }))}
      {S('Zoom', Math.log(cam.f), -0.7, 2.4, 0.01, `${cam.f.toFixed(2)}×`, v => adjustCam({ f: Math.exp(v) }))}
      {S('Lean', cam.roll * deg, -15, 15, 0.5, `${(cam.roll * deg).toFixed(1)}°`, v => adjustCam({ roll: v / deg }))}
      {S('Clip speed', speedup, 1, 16, 0.5, speedup === 1 ? 'Real time' : `${speedup}× sped up`, setSpeedup)}
      <div className="row"><button className="btn main" onClick={() => useApp.setState({ checking: false })}>Looks right</button><button className="btn quiet" onClick={resetCam}>Use automatic</button></div>
    </section>
  )
}
