import { describe, expect, it } from 'vitest'
import {
  createClock,
  elapsedMs,
  isComplete,
  pauseClock,
  remainingMs,
  startClock,
} from './clock.ts'

describe('timestamp clock', () => {
  it('starts, pauses, and resumes without losing elapsed time', () => {
    let clock = startClock(createClock(20 * 60_000), 1_000)
    expect(remainingMs(clock, 1_000 + 5 * 60_000)).toBe(15 * 60_000)
    clock = pauseClock(clock, 1_000 + 5 * 60_000)
    expect(remainingMs(clock, 1_000 + 50 * 60_000)).toBe(15 * 60_000)
    clock = startClock(clock, 2_000_000)
    expect(remainingMs(clock, 2_000_000 + 60_000)).toBe(14 * 60_000)
  })

  it('computes remaining time from timestamps after a background gap', () => {
    const clock = startClock(createClock(20 * 60_000), 0)
    const later = 12 * 60_000 + 345
    expect(elapsedMs(clock, later)).toBe(later)
    expect(remainingMs(clock, later)).toBe(20 * 60_000 - later)
    expect(isComplete(clock, 20 * 60_000)).toBe(true)
  })
})
