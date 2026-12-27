import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createAppServer } from './appServer.mjs'

process.env.FARFIELD_PGLITE_MEMORY = '1'

const cleanups = []

afterEach(async () => {
  while (cleanups.length) {
    const close = cleanups.pop()
    await close()
  }
})

async function serveApp() {
  const dir = await mkdtemp(join(tmpdir(), 'farfield-relay-app-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'))
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Farfield</title>')
  const server = createAppServer(dir)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address()
  return `http://127.0.0.1:${port}`
}

describe('built-in relay on the app server', () => {
  it('serves health with a VAPID public key', async () => {
    const base = await serveApp()
    const response = await fetch(`${base}/health`)
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(typeof body.vapidPublicKey).toBe('string')
    expect(body.vapidPublicKey.length).toBeGreaterThan(20)
  })

  it('creates a room, rejects a bad token, and syncs the lease', async () => {
    const base = await serveApp()
    const created = await fetch(`${base}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId: 'room_builtin_1', token: 'token_builtin_0001' }),
    })
    expect(created.status).toBe(200)

    const denied = await fetch(`${base}/v1/lease?roomId=room_builtin_1`, {
      headers: { authorization: 'Bearer wrong-token-0001', 'x-room-id': 'room_builtin_1' },
    })
    expect(denied.status).toBe(403)

    const lease = {
      holderId: 'desk',
      holderName: 'Mac',
      holderPlatform: 'macos',
      expiresAt: Date.now() + 15_000,
      lastInputAt: Date.now(),
      manualOverrideUntil: null,
      epoch: 1,
      updatedAt: Date.now(),
    }
    const written = await fetch(`${base}/v1/lease`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token_builtin_0001',
        'x-room-id': 'room_builtin_1',
      },
      body: JSON.stringify({
        device: { deviceId: 'desk', platform: 'macos', shell: 'web', name: 'Mac' },
        lease,
      }),
    })
    expect(written.status).toBe(200)

    const read = await fetch(`${base}/v1/lease?roomId=room_builtin_1`, {
      headers: { authorization: 'Bearer token_builtin_0001', 'x-room-id': 'room_builtin_1' },
    })
    const body = await read.json()
    expect(read.status).toBe(200)
    expect(body.lease?.holderId).toBe('desk')

    const joined = await fetch(`${base}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId: 'room_builtin_1', token: 'token_builtin_0001' }),
    })
    expect(joined.status).toBe(200)
    expect(await joined.json()).toMatchObject({ ok: true, created: false })

    const stolen = await fetch(`${base}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId: 'room_builtin_1', token: 'token_builtin_9999' }),
    })
    expect(stolen.status).toBe(403)
  })

  it('keeps rooms and the VAPID key after the app server restarts', async () => {
    const first = await serveApp()
    const healthBefore = await (await fetch(`${first}/health`)).json()
    const created = await fetch(`${first}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId: 'room_persist_1', token: 'token_persist_0001' }),
    })
    expect(created.status).toBe(200)
    const lease = {
      holderId: 'phone',
      holderName: 'Phone',
      holderPlatform: 'ios',
      expiresAt: Date.now() + 15_000,
      lastInputAt: Date.now(),
      manualOverrideUntil: null,
      epoch: 1,
      updatedAt: Date.now(),
    }
    const written = await fetch(`${first}/v1/lease`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer token_persist_0001',
        'x-room-id': 'room_persist_1',
      },
      body: JSON.stringify({
        device: { deviceId: 'phone', platform: 'ios', shell: 'pwa', name: 'Phone' },
        lease,
      }),
    })
    expect(written.status).toBe(200)

    const closeFirst = cleanups.pop()
    await closeFirst()

    const second = await serveApp()
    const healthAfter = await (await fetch(`${second}/health`)).json()
    expect(healthAfter.vapidPublicKey).toBe(healthBefore.vapidPublicKey)

    const read = await fetch(`${second}/v1/lease?roomId=room_persist_1`, {
      headers: { authorization: 'Bearer token_persist_0001', 'x-room-id': 'room_persist_1' },
    })
    const body = await read.json()
    expect(read.status).toBe(200)
    expect(body.lease?.holderId).toBe('phone')
  })
})
