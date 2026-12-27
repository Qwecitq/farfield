import { describe, expect, it } from 'vitest'
import worker, { FarfieldRoom } from './worker.mjs'

const ORIGIN = 'https://qwecitq.github.io'

function memoryState() {
  const data = new Map()
  return {
    storage: {
      async get(key) {
        return data.get(key)
      },
      async put(key, value) {
        data.set(key, value)
      },
      async setAlarm() {},
      async deleteAlarm() {},
    },
  }
}

function createEnv() {
  const env = {
    ALLOWED_ORIGIN: ORIGIN,
    VAPID_PUBLIC_KEY: 'vapid-public-key-for-pages',
    VAPID_PRIVATE_KEY: 'vapid-private',
    ROOMS: {
      idFromName(name) {
        return name
      },
      get(id) {
        env.rooms ??= new Map()
        if (!env.rooms.has(id)) env.rooms.set(id, new FarfieldRoom(memoryState(), env))
        return env.rooms.get(id)
      },
    },
  }
  return env
}

function request(path, init = {}) {
  return new Request(`https://farfield-relay.example${path}`, {
    ...init,
    headers: {
      origin: ORIGIN,
      ...(init.headers || {}),
    },
  })
}

describe('Cloudflare Worker relay for GitHub Pages', () => {
  it('answers CORS preflight and health for the Pages origin', async () => {
    const env = createEnv()
    const preflight = await worker.fetch(request('/v1/rooms', { method: 'OPTIONS' }), env)
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN)

    const health = await worker.fetch(request('/health'), env)
    const body = await health.json()
    expect(health.status).toBe(200)
    expect(health.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(body).toMatchObject({ ok: true, vapidPublicKey: 'vapid-public-key-for-pages' })
  })

  it('creates, joins, and syncs a room lease', async () => {
    const env = createEnv()
    const created = await worker.fetch(
      request('/v1/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roomId: 'room_pages_1', token: 'token_pages_0001' }),
      }),
      env,
    )
    expect(created.status).toBe(200)

    const joined = await worker.fetch(
      request('/v1/rooms', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roomId: 'room_pages_1', token: 'token_pages_0001' }),
      }),
      env,
    )
    expect(await joined.json()).toMatchObject({ ok: true, created: false })

    const lease = {
      holderId: 'desk',
      holderName: 'Mac',
      expiresAt: Date.now() + 15_000,
    }
    const written = await worker.fetch(
      request('/v1/lease', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer token_pages_0001',
          'x-room-id': 'room_pages_1',
        },
        body: JSON.stringify({
          device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
          lease,
        }),
      }),
      env,
    )
    expect(written.status).toBe(200)

    const read = await worker.fetch(
      request('/v1/lease?roomId=room_pages_1', {
        headers: { authorization: 'Bearer token_pages_0001', 'x-room-id': 'room_pages_1' },
      }),
      env,
    )
    expect((await read.json()).lease?.holderId).toBe('desk')
  })

  it('no-ops metrics writes and reports stats as unavailable', async () => {
    const env = createEnv()
    const posted = await worker.fetch(
      request('/api/metrics/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ eventType: 'visit' }),
      }),
      env,
    )
    expect(posted.status).toBe(202)
    expect(await posted.json()).toEqual({ ok: true, stored: false })

    const summary = await worker.fetch(request('/api/metrics/summary'), env)
    expect(summary.status).toBe(404)
    expect(await summary.json()).toEqual({ error: 'metrics_unavailable' })
  })
})
