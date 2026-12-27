import { describe, expect, it } from 'vitest'
import { BUILTIN_PROFILES } from './profiles.ts'
import { reconcileAfterSuspension } from './reconcile.ts'
import {
  completeBreak,
  createIdleSession,
  releaseDeferredBreak,
  remainingForDisplay,
  startSession,
  tickSession,
} from './session.ts'
import { summarizeBreaks } from './stats.ts'
import {
  chooseNotificationPath,
  claimNotificationSlot,
  notificationTag,
  resetNotificationSlots,
} from '../platform/webNotifications.ts'

const classic = BUILTIN_PROFILES[0]

describe('multi-cycle wall-clock suspension catch-up', () => {
  it('advances elapsed cycles, records missed breaks, and keeps true remaining time', () => {
    const started = startSession(createIdleSession(classic), 0)
    // 45 minutes later: two full 20m+20s cycles have elapsed, and the third focus slice is underway.
    const wakeAt = 45 * 60_000
    const result = reconcileAfterSuspension(started, {
      now: wakeAt,
      suspendedForMs: wakeAt,
      idleMs: 0,
      idleThresholdSec: 24 * 60 * 60,
      idlePolicy: 'pause',
    })

    // Classic cadence: 20m focus + 20s rest, twice, then 4m20s into the third focus slice.
    expect(result.state.breaks).toHaveLength(2)
    expect(result.state.breaks.every((item) => item.outcome === 'missed')).toBe(true)
    expect(result.missedBreaks).toBe(2)
    expect(result.state.phase).toBe('focus')
    expect(remainingForDisplay(result.state, wakeAt)).toBe(15 * 60_000 + 40_000)
    expect(result.state.clock.runningSince).toBe(40 * 60_000 + 40_000)
  })
})

describe('presentation mode break deferral', () => {
  it('defers a due break while presenting and releases it afterwards', () => {
    let state = startSession(createIdleSession(classic), 0)
    state = tickSession(state, 20 * 60_000, { deferBreaks: true })
    expect(state.phase).toBe('focus')
    expect(state.deferredBreak).toBe('micro')
    expect(state.breaks).toHaveLength(0)

    state = tickSession(state, 20 * 60_000 + 5_000, { deferBreaks: true })
    expect(state.deferredBreak).toBe('micro')
    expect(state.phase).toBe('focus')

    state = releaseDeferredBreak(state, 20 * 60_000 + 5_000)
    expect(state.phase).toBe('micro_break')
    expect(state.deferredBreak).toBeNull()
  })
})

describe('honest adherence tracking', () => {
  it('records an expired unacknowledged break as missed, not completed', () => {
    let state = startSession(createIdleSession(classic), 0)
    state = tickSession(state, 20 * 60_000)
    expect(state.phase).toBe('micro_break')
    state = tickSession(state, 20 * 60_000 + 20_000)
    expect(state.breaks[0]?.outcome).toBe('missed')
    const summary = summarizeBreaks(state.breaks)
    expect(summary.missed).toBe(1)
    expect(summary.completed).toBe(0)
  })

  it('records a confirmed break as completed', () => {
    let state = startSession(createIdleSession(classic), 0)
    state = tickSession(state, 20 * 60_000)
    state = completeBreak(state, 20 * 60_000 + 8_000)
    expect(state.breaks[0]?.outcome).toBe('completed')
  })
})

describe('notification deduplication', () => {
  it('uses a single scheduler path when a service worker controller is present', () => {
    expect(chooseNotificationPath({ hasServiceWorkerController: true })).toBe('service-worker')
    expect(chooseNotificationPath({ hasServiceWorkerController: false })).toBe('page')
  })

  it('shows each break notification tag only once inside the dedupe window', () => {
    resetNotificationSlots()
    const tag = notificationTag({ kind: 'micro', id: 'alert_micro_1' })
    expect(tag).toBe('farfield-micro')
    expect(claimNotificationSlot(tag, 1_000)).toBe(true)
    expect(claimNotificationSlot(tag, 2_000)).toBe(false)
    expect(claimNotificationSlot(tag, 20_000)).toBe(true)
  })
})
