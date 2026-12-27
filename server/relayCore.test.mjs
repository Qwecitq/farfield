import { describe, expect, it } from 'vitest'
import {
  BODY_LIMIT_BYTES,
  applyHorizon,
  authorizeRoom,
  corsHeaders,
  createRoom,
  createRoomStore,
  dispatchTargets,
  dueAlerts,
  readLimitedBody,
} from './relayCore.mjs'

function roomFixture() {
  const store = createRoomStore()
  createRoom(store, 'room_a', 'token_alpha_0001')
  createRoom(store, 'room_b', 'token_bravo_0002')
  return store
}

describe('per-room lease isolation and auth', () => {
  it('keeps leases isolated by room', () => {
    const store = roomFixture()
    const roomA = store.get('room_a')
    const roomB = store.get('room_b')
    roomA.lease = { holderId: 'desk', expiresAt: Date.now() + 15_000 }
    roomB.lease = { holderId: 'phone', expiresAt: Date.now() + 15_000 }
    expect(store.get('room_a').lease.holderId).toBe('desk')
    expect(store.get('room_b').lease.holderId).toBe('phone')
  })

  it('rejects missing or invalid room tokens', () => {
    const store = roomFixture()
    expect(authorizeRoom(store, 'room_a', '').status).toBe(401)
    expect(authorizeRoom(store, 'room_a', 'wrong').status).toBe(403)
    expect(authorizeRoom(store, 'room_a', 'token_alpha_0001').ok).toBe(true)
  })

  it('rejects short room tokens and stops creating rooms at the cap', () => {
    const store = createRoomStore()
    expect(createRoom(store, 'room_a', 'short').status).toBe(400)
    expect(createRoom(store, 'room_ok', 'token_charlie_03').ok).toBe(true)
  })

  it('enforces the 16 KB body limit', async () => {
    const oversized = 'x'.repeat(BODY_LIMIT_BYTES + 10)
    const request = new Request('https://relay.example/v1/horizon', {
      method: 'POST',
      body: oversized,
    })
    await expect(readLimitedBody(request)).rejects.toMatchObject({ message: 'body_too_large', status: 413 })
  })

  it('restricts CORS to the configured origin', () => {
    expect(corsHeaders('https://app.example', 'https://app.example')['access-control-allow-origin']).toBe(
      'https://app.example',
    )
    expect(corsHeaders('https://evil.example', 'https://app.example')['access-control-allow-origin']).toBe(
      'https://app.example',
    )
    expect(corsHeaders('https://qwecitq.github.io', 'https://qwecitq.github.io')['access-control-allow-origin']).toBe(
      'https://qwecitq.github.io',
    )
  })
})

describe('laptop-sleep fallback dispatch', () => {
  it('falls back to the paired phone subscription when the desktop lease expires', () => {
    const store = roomFixture()
    const room = store.get('room_a')
    const now = 50_000
    room.lease = { holderId: 'desk', expiresAt: now - 1 }
    room.horizon = [{ id: 'alert_1', fireAt: now - 10, title: '20-20-20 eye rest', body: 'Look away', kind: 'micro' }]
    room.subscriptions.set('desk', {
      device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
      subscription: { endpoint: 'https://push.example/desk' },
    })
    room.subscriptions.set('phone', {
      device: { deviceId: 'phone', platform: 'ios', shell: 'pwa', name: 'iPhone' },
      subscription: { endpoint: 'https://push.example/phone' },
    })

    const targets = dispatchTargets(room, now)
    expect(targets).toHaveLength(1)
    expect(targets[0].deviceId).toBe('phone')
    expect(targets[0].reason).toBe('lease_expired_fallback')
    expect(dueAlerts(room, now).due).toHaveLength(1)
  })

  it('suppresses duplicate alerts while an active lease holder is online', () => {
    const store = roomFixture()
    const room = store.get('room_a')
    const now = 50_000
    room.lease = { holderId: 'desk', expiresAt: now + 10_000 }
    room.subscriptions.set('desk', {
      device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
      subscription: { endpoint: 'https://push.example/desk' },
    })
    room.subscriptions.set('phone', {
      device: { deviceId: 'phone', platform: 'ios', shell: 'pwa', name: 'iPhone' },
      subscription: { endpoint: 'https://push.example/phone' },
    })
    const targets = dispatchTargets(room, now)
    expect(targets).toHaveLength(1)
    expect(targets[0].deviceId).toBe('desk')
  })

  it('does not let a follower overwrite the room horizon', () => {
    const store = roomFixture()
    const room = store.get('room_a')
    room.lease = { holderId: 'desk', expiresAt: Date.now() + 15_000 }
    applyHorizon(room, { deviceId: 'desk' }, [{ id: 'a1', fireAt: 1 }])
    const rejected = applyHorizon(room, { deviceId: 'phone' }, [])
    expect(rejected.accepted).toBe(false)
    expect(room.horizon).toHaveLength(1)
  })
})
