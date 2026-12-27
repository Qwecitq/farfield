import { describe, expect, it } from 'vitest'
import { decideBreakEndAlert, naturalBreakEnd, planBreakEndAlert } from './breakEnd.ts'
import { BUILTIN_PROFILES } from './profiles.ts'
import {
  completeBreak,
  createIdleSession,
  pauseSession,
  resetSession,
  skipBreak,
  snoozeBreak,
  startSession,
  tickSession,
} from './session.ts'
import type { SessionState } from './types.ts'

const classic = BUILTIN_PROFILES[0]

function allowedDecision(overrides: Partial<Parameters<typeof decideBreakEndAlert>[0]> = {}) {
  return decideBreakEndAlert({
    dndPolicy: 'respect',
    dndActive: false,
    presentationActive: false,
    presentationPolicy: 'defer',
    muted: false,
    chimeEnabled: true,
    notificationsEnabled: true,
    permissionGranted: true,
    isPrimaryDevice: true,
    tabVisible: false,
    reminderStyle: 'standard',
    ...overrides,
  })
}

function enterMicroBreak(): { previous: SessionState; next: SessionState } {
  let state = startSession(createIdleSession(classic), 0)
  state = tickSession(state, 20 * 60_000)
  expect(state.phase).toBe('micro_break')
  const previous = state
  const next = tickSession(state, 20 * 60_000 + 20_000)
  return { previous, next }
}

function enterMacroBreak(): { previous: SessionState; next: SessionState } {
  const profile = { ...classic, macroInterval: { kind: 'cycles' as const, every: 1 }, macroDurationMin: 1 }
  let state = startSession(createIdleSession(profile), 0)
  state = tickSession(state, 20 * 60_000)
  expect(state.phase).toBe('macro_break')
  const previous = state
  const next = tickSession(state, 20 * 60_000 + 60_000)
  return { previous, next }
}

describe('natural break completion alerts', () => {
  it('fires a return chime and notification when a micro break finishes', () => {
    const { previous, next } = enterMicroBreak()
    expect(next.phase).toBe('focus')
    const plan = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision(),
      at: 20 * 60_000 + 20_000,
    })
    expect(plan.playChime).toBe(true)
    expect(plan.notification?.title).toBe('Eye rest complete — ready to return to focus')
    expect(plan.notification?.cue).toBe('return')
  })

  it('fires a return chime and notification when a macro break finishes', () => {
    const { previous, next } = enterMacroBreak()
    expect(next.phase).toBe('focus')
    const plan = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision(),
      at: 20 * 60_000 + 60_000,
    })
    expect(plan.playChime).toBe(true)
    expect(plan.notification?.title).toBe('Break complete — ready to return to focus')
  })

  it('fires only once for the same break end', () => {
    const { previous, next } = enterMicroBreak()
    const first = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision(),
      at: 20 * 60_000 + 20_000,
    })
    const second = planBreakEndAlert({
      previous,
      next,
      lastKey: first.nextKey,
      decision: allowedDecision(),
      at: 20 * 60_000 + 20_000,
    })
    expect(first.playChime).toBe(true)
    expect(second.playChime).toBe(false)
    expect(second.notification).toBeNull()
  })
})

describe('break-end alert suppression', () => {
  it('suppresses the chime when muted or the workflow chime is off', () => {
    const { previous, next } = enterMicroBreak()
    const muted = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision({ muted: true }),
      at: 20 * 60_000 + 20_000,
    })
    const silent = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision({ chimeEnabled: false }),
      at: 20 * 60_000 + 20_000,
    })
    expect(muted.playChime).toBe(false)
    expect(silent.playChime).toBe(false)
    expect(muted.notification?.title).toMatch(/Eye rest complete/)
  })

  it('suppresses the notification when notifications are disabled', () => {
    const { previous, next } = enterMicroBreak()
    const plan = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision({ notificationsEnabled: false }),
      at: 20 * 60_000 + 20_000,
    })
    expect(plan.playChime).toBe(true)
    expect(plan.notification).toBeNull()
  })

  it('suppresses a stale break-end alert after a late wake and still records the key', () => {
    const { previous, next } = enterMicroBreak()
    const endedAt = 20 * 60_000 + 20_000
    const plan = planBreakEndAlert({
      previous,
      next,
      lastKey: null,
      decision: allowedDecision(),
      at: endedAt + 5 * 60_000,
    })
    expect(plan.event?.endedAt).toBe(endedAt)
    expect(plan.playChime).toBe(false)
    expect(plan.notification).toBeNull()
    expect(plan.nextKey).toBe(plan.event?.key)
  })

  it('stays quiet when DND is respected, presenting is on, or the device is a follower', () => {
    const { previous, next } = enterMicroBreak()
    for (const decision of [
      allowedDecision({ dndActive: true }),
      allowedDecision({ presentationActive: true }),
      allowedDecision({ isPrimaryDevice: false }),
    ]) {
      const plan = planBreakEndAlert({ previous, next, lastKey: null, decision, at: 20 * 60_000 + 20_000 })
      expect(plan.playChime).toBe(false)
      expect(plan.notification).toBeNull()
    }
  })
})

describe('manual break exits do not alert', () => {
  it('does not treat reset, pause, skip, snooze, or manual complete as a natural break end', () => {
    let state = startSession(createIdleSession(classic), 0)
    state = tickSession(state, 20 * 60_000)
    expect(state.phase).toBe('micro_break')

    expect(naturalBreakEnd(state, resetSession(state, 20 * 60_000 + 1_000).state)).toBeNull()
    expect(naturalBreakEnd(state, pauseSession(state, 20 * 60_000 + 1_000))).toBeNull()
    expect(naturalBreakEnd(state, skipBreak(state, 20 * 60_000 + 1_000))).toBeNull()
    expect(naturalBreakEnd(state, snoozeBreak(state, 20 * 60_000 + 1_000, 2))).toBeNull()
    expect(naturalBreakEnd(state, completeBreak(state, 20 * 60_000 + 1_000))).toBeNull()
  })
})
