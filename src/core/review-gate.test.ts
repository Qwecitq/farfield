import { describe, expect, it } from 'vitest'
import { scheduledHorizon, shouldClearScheduledAlerts } from './horizonDispatch.ts'
import { LEASE_HELD_NOTE, statusNoteForLeaseRole } from './leaseNote.ts'
import { clearPairingSearch, pendingPairingFromSearch, resolvePairingJoin } from './pairing.ts'
import { BUILTIN_PROFILES } from './profiles.ts'
import {
  createIdleSession,
  deferActiveBreak,
  releaseDeferredBreak,
  remainingForDisplay,
  startSession,
  tickSession,
} from './session.ts'

const classic = BUILTIN_PROFILES[0]

describe('presenting suppresses scheduled alerts', () => {
  it('returns an empty horizon while presenting and restores alerts afterwards', () => {
    const started = startSession(createIdleSession(classic), 0)
    const live = scheduledHorizon(started, 0, { presenting: false })
    const held = scheduledHorizon(started, 0, { presenting: true })

    expect(live.alerts.length).toBeGreaterThan(0)
    expect(held.alerts).toEqual([])
    expect(shouldClearScheduledAlerts({ presenting: true, follower: false })).toBe(true)
    expect(shouldClearScheduledAlerts({ presenting: false, follower: false })).toBe(false)
    expect(scheduledHorizon(started, 0, { presenting: false }).alerts.length).toBe(live.alerts.length)
  })
})

describe('presenting defers an active break', () => {
  it('does not expire or miss a break deferred mid-rest, then surfaces it again', () => {
    let state = startSession(createIdleSession(classic), 0)
    state = tickSession(state, 20 * 60_000)
    expect(state.phase).toBe('micro_break')

    state = deferActiveBreak(state, 20 * 60_000 + 5_000)
    expect(state.deferredBreak).toBe('micro')
    expect(state.clock.runningSince).toBeNull()
    const remainingWhileDeferred = remainingForDisplay(state, 20 * 60_000 + 5_000)

    state = tickSession(state, 20 * 60_000 + 40_000, { deferBreaks: true })
    expect(state.phase).toBe('micro_break')
    expect(state.breaks).toHaveLength(0)
    expect(remainingForDisplay(state, 20 * 60_000 + 40_000)).toBe(remainingWhileDeferred)

    state = releaseDeferredBreak(state, 20 * 60_000 + 40_000)
    expect(state.phase).toBe('micro_break')
    expect(state.deferredBreak).toBeNull()
    expect(state.clock.runningSince).toBe(20 * 60_000 + 40_000)
    expect(remainingForDisplay(state, 20 * 60_000 + 40_000)).toBe(remainingWhileDeferred)
  })
})

describe('lease status note', () => {
  it('sets the follower note and clears it when the device becomes primary', () => {
    expect(statusNoteForLeaseRole(null, 'follower')).toBe(LEASE_HELD_NOTE)
    expect(statusNoteForLeaseRole(LEASE_HELD_NOTE, 'primary')).toBeNull()
    expect(statusNoteForLeaseRole('Session paused after system idle.', 'primary')).toBe(
      'Session paused after system idle.',
    )
  })
})

describe('pairing join validation', () => {
  it('requires a relay URL when joining with room:token and none is saved', () => {
    const missing = resolvePairingJoin('room_abc:token_xyz', '')
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error).toMatch(/Relay URL/)
      expect(missing.error).toMatch(/relay=/)
    }

    const saved = resolvePairingJoin('room_abc:token_xyz', 'https://relay.example')
    expect(saved).toEqual({
      ok: true,
      roomId: 'room_abc',
      token: 'token_xyz',
      relay: 'https://relay.example',
    })

    const linked = resolvePairingJoin(
      'https://farfield.example/?pair=room_abc&token=token_xyz&relay=https://relay.example',
      '',
    )
    expect(linked.ok).toBe(true)
    if (linked.ok) expect(linked.relay).toBe('https://relay.example')
  })

  it('holds a pairing link for confirmation and shows the relay origin', () => {
    const pending = pendingPairingFromSearch(
      '?pair=room_abc&token=token_xyz&relay=https://relay.example/push',
      '',
    )
    expect(pending).toEqual({
      status: 'confirm',
      roomId: 'room_abc',
      token: 'token_xyz',
      relay: 'https://relay.example/push',
      origin: 'https://relay.example',
    })
    expect(pendingPairingFromSearch('?debug=1', '')).toBeNull()
    expect(clearPairingSearch('?pair=room_abc&token=token_xyz&relay=https://relay.example&debug=1')).toBe('?debug=1')
  })

  it('does not offer confirmation for a non-http relay address', () => {
    const pending = pendingPairingFromSearch(
      '?pair=room_abc&token=token_xyz&relay=javascript:alert(1)',
      '',
    )
    expect(pending?.status).toBe('invalid')
  })

  it('asks for confirmation using the saved relay when the pairing link omits relay=', () => {
    const pending = pendingPairingFromSearch('?pair=room_abc&token=token_xyz', 'https://saved.example/relay')
    expect(pending).toEqual({
      status: 'confirm',
      roomId: 'room_abc',
      token: 'token_xyz',
      relay: 'https://saved.example/relay',
      origin: 'https://saved.example',
    })
  })

  it('rejects an incomplete pairing link without connecting', () => {
    expect(pendingPairingFromSearch('?pair=room_abc', '')).toEqual({
      status: 'invalid',
      error: 'This pairing link is missing a room or token.',
    })
    expect(pendingPairingFromSearch('?pair=room_abc&token=token_xyz', '')?.status).toBe('invalid')
    expect(clearPairingSearch('?pair=room_abc&token=token_xyz&relay=https://relay.example')).toBe('')
  })
})
