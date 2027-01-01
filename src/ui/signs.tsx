import type { FixKind } from '../core/types'

const Warning = ({ children }: { children: React.ReactNode }) => (
  <svg viewBox="0 0 64 58" aria-hidden><path d="M32 4 60 53H4z" fill="#fff" stroke="#D3202A" strokeWidth="6" strokeLinejoin="round" />{children}</svg>
)
export function Sign({ kind }: { kind: FixKind }) {
  if (kind === 'breaker') return <Warning><path d="M14 46h36v-3c-5 0-7-3-9-7-2-4-5-7-9-7s-7 3-9 7c-2 4-4 7-9 7z" fill="#15181C" /></Warning>
  if (kind === 'rumble') return <Warning><path d="M17 45h30M20.500 38.500h23M24 32h16M27.500 25.500h9" stroke="#15181C" strokeWidth="3.600" /></Warning>
  if (kind === 'stop') return (
    <svg viewBox="0 0 64 58" aria-hidden><path d="M21 2h22l15 15.500v23L43 56H21L6 40.500v-23z" fill="#D3202A" stroke="#fff" strokeWidth="3" /><text x="32" y="35.500" textAnchor="middle" fontSize="17.500" fontWeight="800" fill="#fff" fontFamily="Overpass Variable">STOP</text></svg>
  )
  return (
    <svg viewBox="0 0 64 58" aria-hidden><circle cx="32" cy="26" r="22" fill="#F08A24" /><circle cx="32" cy="26" r="17.500" fill="#CFE0F2" /><path d="M17 31c6-6 24-6 30 0a16 16 0 0 1-30 0z" fill="#5E6B78" /><path d="M31 27.500 27 41M33 27.500 37 41" stroke="#fff" strokeWidth="1.600" /><path d="M32 48v9" stroke="#C9CFD6" strokeWidth="5" /></svg>
  )
}
export const TOOLS: { kind: FixKind; name: string; does: string }[] = [
  { kind: 'breaker', name: 'Speed breaker', does: 'Vehicles slow to about 16 km/h' },
  { kind: 'rumble', name: 'Rumble strip', does: 'Wakes up drivers who looked away' },
  { kind: 'stop', name: 'Stop line', does: 'Everyone halts for a second' },
  { kind: 'sight', name: 'Mirror', does: 'People here notice trouble sooner' },
]
export const Icon = ({ d }: { d: string }) => <svg className="ico" viewBox="0 0 20 20" aria-hidden><path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
export const I = {
  play: 'M6 4l10 6-10 6z', pause: 'M7 4v12M13 4v12', close: 'M5 5l10 10M15 5L5 15', left: 'M12 4l-6 6 6 6', turnL: 'M4 8h8a4 4 0 010 8H9M7 5L4 8l3 3', turnR: 'M16 8H8a4 4 0 000 8h3M13 5l3 3-3 3', bin: 'M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10', wide: 'M3 10h14M6 7l-3 3 3 3M14 7l3 3-3 3', narrow: 'M2 10h6M18 10h-6M5 7l3 3-3 3M15 7l-3 3 3 3',
}
