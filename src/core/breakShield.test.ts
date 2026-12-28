import { describe, expect, it } from 'vitest'
import { breakIdentity, boundedShieldDuration, freshSharedBreak, isShieldOverrideKey, shieldPhase } from './breakShield.ts'
import { defaultProfiles } from './profiles.ts'
import { createIdleSession, pauseSession, practiceEyeRest, resumeSession } from './session.ts'
describe('local shield guard', () => {
  it('uses logical break identity and both phase kinds, never work/prebreak/paused', () => {
    const now = Date.now()
    const idle = createIdleSession(defaultProfiles()[0], '')
    expect(shieldPhase(idle)).toBeNull()
    const s = practiceEyeRest(idle, now)
    expect(shieldPhase(s)).toBe('lookAway')
    expect(shieldPhase({ ...s, phase: 'macro_break' })).toBe('walkAway')
    const paused = pauseSession(s, now + 500)
    expect(shieldPhase(paused)).toBeNull()
    expect(breakIdentity(resumeSession(paused, now + 1000))).toBe(breakIdentity(s))
    expect(breakIdentity({ ...s, currentBreakStartedAt: s.currentBreakStartedAt! + 99 }, 99)).toBe(breakIdentity(s))
  })
  it('caps each break and never treats invalid durations as active', () => {
    expect(boundedShieldDuration('lookAway', 100000)).toBe(60000)
    expect(boundedShieldDuration('walkAway', 1000000)).toBe(900000)
    expect(boundedShieldDuration('lookAway', 123.9)).toBe(123)
    expect(boundedShieldDuration('lookAway', NaN)).toBe(0)
    expect(boundedShieldDuration('lookAway', -1)).toBe(0)
  })
  it('requires fresh matched shared canonical break observations', () => {
    const base = { matched: true, synced: true, pending: false, online: true, observedAt: 1000, now: 4000, observedKey: 'a', currentKey: 'a' }
    expect(freshSharedBreak(base)).toBe(true)
    for (const patch of [{ matched: false }, { synced: false }, { pending: true }, { online: false }, { now: 6001 }, { observedAt: null }, { currentKey: 'b' }]) expect(freshSharedBreak({ ...base, ...patch })).toBe(false)
  })
  it('only handles escape or Ctrl + Delete/Backspace', () => {
    for (const key of ['Delete','Backspace']) { expect(isShieldOverrideKey({ key, ctrlKey: true })).toBe(true); expect(isShieldOverrideKey({ key, ctrlKey: false })).toBe(false) }
    expect(isShieldOverrideKey({ key: 'Escape', ctrlKey: false })).toBe(true)
    expect(isShieldOverrideKey({key:'Delete',ctrlKey:true,altKey:true})).toBe(false)
    expect(isShieldOverrideKey({key:'Escape',ctrlKey:false,metaKey:true,altKey:true})).toBe(false)
    expect(isShieldOverrideKey({key:'Escape',ctrlKey:false,altKey:true})).toBe(false)
    expect(isShieldOverrideKey({key:'Escape',ctrlKey:true})).toBe(false)
    expect(isShieldOverrideKey({key:'Delete',ctrlKey:true,shiftKey:true})).toBe(false)
    expect(isShieldOverrideKey({ key: 'r', ctrlKey: true })).toBe(false)
  })
})
