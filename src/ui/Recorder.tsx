import { useEffect, useRef, useState } from 'react'

export function Recorder({ onClose, onDone }: { onClose: () => void; onDone: (b: Blob) => void }) {
  const v = useRef<HTMLVideoElement>(null), dlg = useRef<HTMLDialogElement>(null), rec = useRef<MediaRecorder | null>(null)
  const [err, setErr] = useState(''), [secs, setSecs] = useState<number | null>(null), [live, setLive] = useState(false)
  useEffect(() => {
    let s: MediaStream | null = null, gone = false
    dlg.current?.showModal()
    ;(navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: false }) ?? Promise.reject(new Error('none')))
      .then(q => { if (gone) return q.getTracks().forEach(t => t.stop()); s = q; v.current!.srcObject = q; setLive(true) })
      .catch(e => setErr(e.name === 'NotAllowedError' ? 'Camera access is off. Allow it in the address bar, then try again.' : 'No camera was found. Use a video file instead.'))
    return () => { gone = true; if (rec.current?.state === 'recording') { rec.current.onstop = null; rec.current.stop() } s?.getTracks().forEach(t => t.stop()) }
  }, [])
  useEffect(() => { if (secs === null) return; const t = setTimeout(() => (secs >= 179 ? rec.current?.stop() : setSecs(secs + 1)), 1000); return () => clearTimeout(t) }, [secs])
  const start = () => {
    const type = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t))
    const r = new MediaRecorder(v.current!.srcObject as MediaStream, { mimeType: type, videoBitsPerSecond: 8e6 }), parts: Blob[] = []
    r.ondataavailable = e => parts.push(e.data); r.onstop = () => onDone(new Blob(parts, { type: r.mimeType }))
    r.start(1000); rec.current = r; setSecs(0)
  }
  return (
    <dialog ref={dlg} className="rec" onClose={onClose}>
      <video ref={v} hidden={!!err} autoPlay muted playsInline />
      <div className="sign">
        {err ? <p role="alert">{err}</p> : <p>{secs === null ? 'Hold the camera still and high up, with the whole junction in view. 30 seconds is enough to start, 3 minutes is better.' : `Recording ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</p>}
        <div className="acts">
          {!err && (secs === null ? <button className="btn main" disabled={!live} onClick={start}>Start filming</button> : <button className="btn main" disabled={secs < 5} onClick={() => rec.current?.stop()}>Stop and replay it</button>)}
          <button className="btn quiet" onClick={() => dlg.current?.close()}>Cancel</button>
        </div>
      </div>
    </dialog>
  )
}
