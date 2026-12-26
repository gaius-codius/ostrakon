// Whether a swipe archives: the web app's rule (docs/DESIGN.md §7). These run on the thread that
// follows the finger, so they take and return plain values.
import { MOTION } from './theme'

// How far a finger goes before it's a swipe or a scroll, and no longer a tap.
export const START_PX = 10

// Which way the finger is heading, and where it last turned.
export type Finger = { heading: number; turn: number }

export const follow = (finger: Finger, x: number): Finger => {
  'worklet'
  return Math.abs(x - finger.turn) >= MOTION.turnPx ? { heading: Math.sign(x - finger.turn), turn: x } : finger
}

export const isPast = (dx: number, heading: number) => {
  'worklet'
  return dx < -MOTION.archivePx && heading < 0
}

// On the lift: past the threshold and still heading left, or a quick flick left. `speed` is in px/s.
export const isArchiving = (dx: number, heading: number, speed: number) => {
  'worklet'
  const isFlick = speed <= -MOTION.flickPxPerS && dx <= -MOTION.flickMinPx && heading <= 0
  return isFlick || (isPast(dx, heading) && speed <= MOTION.restPxPerS)
}
