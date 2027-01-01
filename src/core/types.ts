export type Cls = 'person' | 'bicycle' | 'motorcycle' | 'car' | 'bus' | 'truck'
export const CLASSES: Cls[] = ['person', 'bicycle', 'motorcycle', 'car', 'bus', 'truck']

/** Real-world size in metres: length, width, height. */
export const DIMS: Record<Cls, [number, number, number]> = {
  person: [0.45, 0.5, 1.7],
  bicycle: [1.8, 0.6, 1.7],
  motorcycle: [2.0, 0.75, 1.6],
  car: [4.4, 1.8, 1.5],
  bus: [11, 2.5, 3.1],
  truck: [7, 2.4, 2.9],
}
export const isExposed = (c: Cls) => c === 'person' || c === 'bicycle' || c === 'motorcycle'
export const isMotor = (c: Cls) => c === 'motorcycle' || c === 'car' || c === 'bus' || c === 'truck'

/** One detection. Box is centre + size, normalised to 0..1 of the frame. */
export interface Det { c: number; s: number; x: number; y: number; w: number; h: number }
export interface Frame { t: number; dets: Det[] }
/** Everything the detector learned from a clip. Later stages are recomputed from this. */
export interface Footage {
  w: number; h: number; duration: number
  frames: Frame[]
}

/** Pinhole camera over a flat road. Angles in radians, f in units of frame width, height in metres. */
export interface Cam { pitch: number; roll: number; height: number; f: number; aspect: number }

export interface TrackPoint { t: number; x: number; y: number; w: number; h: number; s: number }
export interface Track { id: number; cls: Cls; pts: TrackPoint[] }

/** A road user rebuilt in metres on the ground plane, sampled every DT seconds of real time. */
export interface Agent {
  id: number
  cls: Cls
  L: number; W: number; H: number
  /** Real time of sample 0, and of the first and last samples that were actually seen. */
  t0: number; seen0: number; seen1: number
  /** Arc length and speed for each time sample. */
  s: Float32Array; v: Float32Array
  /** Path geometry sampled every DS metres of arc length. */
  px: Float32Array; py: Float32Array; ph: Float32Array
  /** Times (index into s) where this road user visibly started braking. */
  brakes: number[]
  color: string
}

export type FixKind = 'breaker' | 'rumble' | 'stop' | 'sight'
export interface Fix {
  id: string; kind: FixKind
  x: number; y: number
  /** Direction across the road, radians. */
  angle: number
  /** Length across the road, or radius for 'sight'. */
  size: number
}

export interface SimParams {
  /** 0 = everyone repeats exactly what they did, 1 = ordinary human variation, 2 = careless. */
  care: number
}

/** Flat event layout, EV_STRIDE floats each. */
export const EV_STRIDE = 13
export const enum EV { run, t, a, b, ax, ay, ah, bx, by, bh, speed, harm, clip }

export const DT = 0.1
export const DS = 0.25
