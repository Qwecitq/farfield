import { describe, expect, it } from 'vitest'
import { generateHorizon, IOS_PENDING_NOTIFICATION_LIMIT } from './horizon.ts'
import { BUILTIN_PROFILES } from './profiles.ts'
import { createIdleSession, startSession } from './session.ts'

describe('schedule horizon', () => {
  it('projects upcoming micro and macro alerts from the current session', () => {
    const state = startSession(createIdleSession(BUILTIN_PROFILES[0]), 0)
    const plan = generateHorizon(state, { now: 0, horizonMs: 70 * 60_000, maxAlerts: 48 })
    expect(plan.alerts.length).toBeGreaterThan(2)
    expect(plan.alerts[0]?.kind).toBe('micro')
    expect(plan.alerts[0]?.fireAt).toBe(20 * 60_000)
    expect(plan.alerts.some((alert) => alert.kind === 'macro')).toBe(true)
  })

  it('caps the rolling window at the iOS 64 pending notification limit', () => {
    const profile = {
      ...BUILTIN_PROFILES[0],
      microIntervalMin: 1,
      microDurationSec: 5,
      macroInterval: { kind: 'cycles' as const, every: 20 },
    }
    const state = startSession(createIdleSession(profile), 0)
    const plan = generateHorizon(state, {
      now: 0,
      horizonMs: 8 * 60 * 60_000,
      maxAlerts: 80,
    })
    expect(plan.alerts.length).toBeLessThanOrEqual(IOS_PENDING_NOTIFICATION_LIMIT)
    expect(plan.rollingWindow).toBe(IOS_PENDING_NOTIFICATION_LIMIT)
    expect(plan.capped).toBe(true)
    expect(plan.alerts[0]!.fireAt).toBeLessThan(plan.alerts.at(-1)!.fireAt)
  })

  it('returns no alerts while paused or idle', () => {
    const idle = createIdleSession(BUILTIN_PROFILES[0])
    expect(generateHorizon(idle, { now: 0 }).alerts).toHaveLength(0)
  })
})
