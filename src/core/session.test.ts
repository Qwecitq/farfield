import { describe, expect, it } from 'vitest'
import { BUILTIN_PROFILES } from './profiles.ts'
import {
  createIdleSession,
  isBreakPhase,
  pauseSession,
  remainingForDisplay,
  resumeSession,
  completeBreak,
  skipBreak,
  snoozeBreak,
  startSession,
  tickSession,
} from './session.ts'

const classic = BUILTIN_PROFILES[0]
const coding = BUILTIN_PROFILES[2]

describe('session state transitions', () => {
  it('moves from idle to focus, pause, resume, and reset-ready break', () => {
    const idle = createIdleSession(classic)
    expect(idle.phase).toBe('idle')
    let state = startSession(idle, 0)
    expect(state.phase).toBe('focus')
    expect(remainingForDisplay(state, 60_000)).toBe(19 * 60_000)
    state = pauseSession(state, 60_000)
    expect(state.phase).toBe('paused')
    state = resumeSession(state, 120_000)
    expect(state.phase).toBe('focus')
    state = tickSession(state, 120_000 + 19 * 60_000)
    expect(state.phase).toBe('micro_break')
  })

  it('schedules a classic macro break every three cycles', () => {
    let state = startSession(createIdleSession(classic), 0)
    const slice = 20 * 60_000
    const rest = 20_000
    for (let cycle = 1; cycle <= 2; cycle += 1) {
      state = tickSession(state, state.clock.runningSince! + slice)
      expect(state.phase).toBe('micro_break')
      state = completeBreak(state, state.clock.runningSince! + rest)
      expect(state.phase).toBe('focus')
    }
    state = tickSession(state, state.clock.runningSince! + slice)
    expect(state.phase).toBe('macro_break')
  })

  it('inserts 20-20-20 nudges inside a 45-minute coding block', () => {
    let state = startSession(createIdleSession(coding), 0)
    state = tickSession(state, 20 * 60_000)
    expect(state.phase).toBe('micro_break')
    state = completeBreak(state, 20 * 60_000 + 20_000)
    expect(state.phase).toBe('focus')
    state = tickSession(state, 20 * 60_000 + 20_000 + 20 * 60_000)
    expect(state.phase).toBe('micro_break')
    state = completeBreak(state, 40 * 60_000 + 40_000)
    expect(state.phase).toBe('focus')
    state = tickSession(state, 45 * 60_000 + 40_000)
    expect(state.phase).toBe('macro_break')
  })

  it('supports snooze and skip during a break', () => {
    let state = startSession(createIdleSession(classic), 0)
    state = tickSession(state, 20 * 60_000)
    expect(isBreakPhase(state.phase)).toBe(true)
    state = snoozeBreak(state, 20 * 60_000 + 1_000, 2)
    expect(state.phase).toBe('snoozed')
    state = tickSession(state, 20 * 60_000 + 1_000 + 2 * 60_000)
    expect(state.phase).toBe('micro_break')
    state = skipBreak(state, 22 * 60_000 + 2_000)
    expect(state.phase).toBe('focus')
    expect(state.breaks.at(-1)?.outcome).toBe('skipped')
    expect(state.breaks.at(-1)?.snoozeCount).toBe(1)
  })
})
