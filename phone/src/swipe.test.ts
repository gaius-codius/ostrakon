import { expect, test } from 'bun:test'

import { type Finger, follow, isArchiving } from './swipe'

// Where the finger was, step by step, and its speed as it lifts.
const swipe = (path: number[], speed: number) => {
  const finger = path.reduce<Finger>(follow, { heading: -1, turn: 0 })
  return isArchiving(Math.min(0, path.at(-1) ?? 0), finger.heading, speed)
}

test('archives past the threshold while heading left, or on a quick flick left', () => {
  expect(swipe([-20, -60, -100], -100)).toBe(true)
  expect(swipe([-20, -60, -100], 0)).toBe(true)
  expect(swipe([-12, -30], -900)).toBe(true)
})

test('springs back when it was short and slow, or the finger turned back', () => {
  expect(swipe([-20, -60, -80], -100)).toBe(false)
  expect(swipe([-10, -20], -900)).toBe(false)
  expect(swipe([-60, -160, -120], 200)).toBe(false)
  expect(swipe([-60, -160, -120], 0)).toBe(false)
  expect(swipe([-60, -100], 300)).toBe(false)
})

test('a tremble is not a turn, and turning left again counts', () => {
  expect(swipe([-60, -100, -97], 0)).toBe(true)
  expect(swipe([-60, -160, -120, -150], -50)).toBe(true)
})
