import { describe, expect, it } from 'vitest'
import { decideAlert } from './dnd.ts'
import { applyIdleAwareness, applySleepWake } from './idle.ts'
import { applyClaim, shouldCancelLocalNotifications, snapshotLease } from './lease.ts'
import { BUILTIN_PROFILES } from './profiles.ts'
import { reconcileAfterSuspension } from './reconcile.ts'
import { createIdleSession, startSession, tickSession } from './session.ts'
import type { DeviceIdentity } from './types.ts'

const desktop: DeviceIdentity = {
  deviceId: 'desk',
  platform: 'macos',
  name: 'Mac',
  shell: 'web',
}
const phone: DeviceIdentity = {
  deviceId: 'phone',
  platform: 'ios',
  name: 'iPhone',
  shell: 'pwa',
}

describe('mobile suspension reconciliation', () => {
  it('advances a suspended focus session from wall-clock time', () => {
    const started = startSession(createIdleSession(BUILTIN_PROFILES[0]), 0)
    const result = reconcileAfterSuspension(started, {
      now: 20 * 60_000 + 5_000,
      suspendedForMs: 20 * 60_000 + 5_000,
      idleMs: 20 * 60_000 + 5_000,
      idleThresholdSec: 90,
      idlePolicy: 'pause',
    })
    expect(result.state.phase === 'micro_break' || result.state.phase === 'paused').toBe(true)
    expect(result.reason.length).toBeGreaterThan(0)
  })
})

describe('desktop idle, sleep, and presentation', () => {
  it('pauses after the idle threshold', () => {
    const started = startSession(createIdleSession(BUILTIN_PROFILES[0]), 0)
    const result = applyIdleAwareness(started, 120_000, 120_000, 90, 'pause', 20_000)
    expect(result.paused).toBe(true)
    expect(result.state.phase).toBe('paused')
  })

  it('credits natural rest when configured', () => {
    const started = startSession(createIdleSession(BUILTIN_PROFILES[0]), 0)
    const result = applyIdleAwareness(started, 120_000, 120_000, 90, 'credit_rest', 20_000)
    expect(result.creditedRestMs).toBeGreaterThan(0)
    expect(result.state.phase).toBe('focus')
  })

  it('pauses across sleep and wake', () => {
    const started = startSession(createIdleSession(BUILTIN_PROFILES[0]), 0)
    const slept = applySleepWake(started, 60_000, 10 * 60_000)
    expect(slept.state.phase).toBe('paused')
    expect(slept.sleptMs).toBe(9 * 60_000)
  })
})

describe('DND policy', () => {
  it('stays quiet when Focus / DND is respected', () => {
    const decision = decideAlert({
      dndPolicy: 'respect',
      dndActive: true,
      presentationActive: false,
      presentationPolicy: 'defer',
      muted: false,
      chimeEnabled: true,
      notificationsEnabled: true,
      permissionGranted: true,
      isPrimaryDevice: true,
      tabVisible: false,
      reminderStyle: 'standard',
    })
    expect(decision.playChime).toBe(false)
    expect(decision.showOsNotification).toBe(false)
    expect(decision.quietStatusOnly).toBe(true)
  })

  it('defers alerts during presentation mode', () => {
    const decision = decideAlert({
      dndPolicy: 'respect',
      dndActive: false,
      presentationActive: true,
      presentationPolicy: 'defer',
      muted: false,
      chimeEnabled: true,
      notificationsEnabled: true,
      permissionGranted: true,
      isPrimaryDevice: true,
      tabVisible: true,
      reminderStyle: 'standard',
    })
    expect(decision.showInApp).toBe(false)
    expect(decision.reason).toMatch(/Presentation/)
  })
})

describe('device lease arbitration', () => {
  it('lets an actively used desktop take the lease from an idle phone', () => {
    const phoneLease = applyClaim(null, {
      device: phone,
      now: 1_000,
      lastInputAt: 1_000,
    })
    const later = 1_000 + 25_000
    const next = applyClaim(phoneLease, {
      device: desktop,
      now: later,
      lastInputAt: later,
    })
    expect(next.holderId).toBe('desk')
  })

  it('honors a manual take-control override and suppresses follower alerts', () => {
    const desktopLease = applyClaim(null, {
      device: desktop,
      now: 5_000,
      lastInputAt: 5_000,
    })
    const taken = applyClaim(desktopLease, {
      device: phone,
      now: 6_000,
      lastInputAt: 6_000,
      manual: true,
    })
    expect(taken.holderId).toBe('phone')
    const follower = snapshotLease(desktop, taken, [phone], 6_000)
    expect(follower.role).toBe('follower')
    expect(follower.shouldAlert).toBe(false)
    expect(shouldCancelLocalNotifications(follower)).toBe(true)
  })
})

describe('tick catch-up', () => {
  it('records an unacknowledged elapsed break as missed', () => {
    let state = startSession(createIdleSession(BUILTIN_PROFILES[0]), 0)
    state = tickSession(state, 20 * 60_000)
    state = tickSession(state, 20 * 60_000 + 25_000)
    expect(state.phase).toBe('focus')
    expect(state.breaks[0]?.outcome).toBe('missed')
  })
})
