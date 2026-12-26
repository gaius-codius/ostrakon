import { expect, test } from 'bun:test'

import { whenOf } from './when'

// Local times, so the test holds in any time zone.
const at = (...parts: [number, number, number, number, number]) => new Date(...parts).getTime()
const stamp = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString()
const NOW = at(2026, 11, 26, 0, 30)

test.each([
  ['today at 00:10', stamp(2026, 11, 26, 0, 10)],
  // By the calendar, not by 24 hours.
  ['yesterday at 23:50', stamp(2026, 11, 25, 23, 50)],
  ['yesterday at 00:05', stamp(2026, 11, 25, 0, 5)],
  ['24 December at 23:59', stamp(2026, 11, 24, 23, 59)],
  ['31 December 2025 at 14:20', stamp(2025, 11, 31, 14, 20)],
  // From a computer whose clock is ahead.
  ['today at 09:00', stamp(2026, 11, 27, 9, 0)],
])('%s', (words, changed) => {
  expect(whenOf(changed, NOW, 'en-GB')).toBe(words)
})

test('the day after the clocks go forward, which is an hour shorter', () => {
  const zone = process.env.TZ
  process.env.TZ = 'Australia/Sydney'
  try {
    expect(whenOf(stamp(2026, 9, 4, 0, 30), at(2026, 9, 5, 0, 10), 'en-GB')).toBe('yesterday at 00:30')
  } finally {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  }
})
