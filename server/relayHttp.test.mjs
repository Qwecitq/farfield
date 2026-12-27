import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const port = 18787
const origin = 'http://127.0.0.1:4173'
let child

async function waitForHealth() {
  const started = Date.now()
  while (Date.now() - started < 8000) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`)
      if (response.ok) return
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const stderr = child?.stderr ? await new Promise((resolve) => {
    let text = ''
    child.stderr.on('data', (chunk) => { text += chunk })
    setTimeout(() => resolve(text), 50)
  }) : ''
  throw new Error(`relay did not start: ${stderr}`)
}

beforeAll(async () => {
  child = spawn(process.execPath, ['server/relay.mjs'], {
    cwd: root,
    stdio: 'pipe',
    env: {
      ...process.env,
      FARFIELD_RELAY_PORT: String(port),
      ALLOWED_ORIGIN: origin,
    },
    stdio: 'ignore',
  })
  await waitForHealth()
})

afterAll(() => {
  child?.kill('SIGTERM')
})

describe('relay HTTP room auth and limits', () => {
  it('creates isolated rooms and rejects missing or invalid tokens', async () => {
    const created = await fetch(`http://127.0.0.1:${port}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ roomId: 'room_http_a', token: 'token_alpha_0001' }),
    })
    expect(created.status).toBe(200)

    const weak = await fetch(`http://127.0.0.1:${port}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ roomId: 'room_http_c', token: 'short' }),
    })
    expect(weak.status).toBe(400)

    const other = await fetch(`http://127.0.0.1:${port}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ roomId: 'room_http_b', token: 'token_bravo_0002' }),
    })
    expect(other.status).toBe(200)

    const missing = await fetch(`http://127.0.0.1:${port}/v1/lease?roomId=room_http_a`, { headers: { origin } })
    expect(missing.status).toBe(401)

    const wrong = await fetch(`http://127.0.0.1:${port}/v1/lease?roomId=room_http_a`, {
      headers: { origin, authorization: 'Bearer nope', 'x-room-id': 'room_http_a' },
    })
    expect(wrong.status).toBe(403)

    const leaseWrite = await fetch(`http://127.0.0.1:${port}/v1/lease`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        authorization: 'Bearer token_alpha_0001',
        'x-room-id': 'room_http_a',
      },
      body: JSON.stringify({
        device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
        lease: { holderId: 'desk', holderName: 'Mac', expiresAt: Date.now() + 15_000 },
      }),
    })
    expect(leaseWrite.status).toBe(200)

    const isolated = await fetch(`http://127.0.0.1:${port}/v1/lease?roomId=room_http_b`, {
      headers: { origin, authorization: 'Bearer token_bravo_0002', 'x-room-id': 'room_http_b' },
    })
    const isolatedBody = await isolated.json()
    expect(isolatedBody.lease).toBeNull()
  })

  it('rejects bodies larger than 16 KB and echoes only the allowed origin', async () => {
    const oversized = await fetch(`http://127.0.0.1:${port}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ roomId: 'room_big', token: 'x'.repeat(20_000) }),
    })
    expect(oversized.status).toBe(413)

    const health = await fetch(`http://127.0.0.1:${port}/health`, { headers: { origin } })
    expect(health.headers.get('access-control-allow-origin')).toBe(origin)

    const foreign = await fetch(`http://127.0.0.1:${port}/health`, { headers: { origin: 'https://evil.example' } })
    expect(foreign.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it('rejects a push subscription whose endpoint is not a known push service', async () => {
    const created = await fetch(`http://127.0.0.1:${port}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ roomId: 'room_http_d', token: 'token_delta_0004' }),
    })
    expect(created.status).toBe(200)

    const rejected = await fetch(`http://127.0.0.1:${port}/v1/subscribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        authorization: 'Bearer token_delta_0004',
        'x-room-id': 'room_http_d',
      },
      body: JSON.stringify({
        device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
        subscription: {
          endpoint: 'https://127.0.0.1/internal',
          keys: { p256dh: 'abc', auth: 'def' },
        },
      }),
    })
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toEqual({ error: 'invalid_subscription' })

    const accepted = await fetch(`http://127.0.0.1:${port}/v1/subscribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        authorization: 'Bearer token_delta_0004',
        'x-room-id': 'room_http_d',
      },
      body: JSON.stringify({
        device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/example-token',
          keys: { p256dh: 'abc', auth: 'def' },
        },
      }),
    })
    expect(accepted.status).toBe(200)
  })
})
