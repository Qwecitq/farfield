import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import { createRateLimiter, handleMetricsRequest } from './metricsHttp.mjs'
import { createMetricsStore } from './metricsStore.mjs'

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'
const BOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'

const cleanups = []

afterEach(async () => {
  while (cleanups.length) {
    const close = cleanups.pop()
    await close()
  }
})

async function openStore(dir) {
  const db = new PGlite(dir)
  await db.exec(await readFile('migrations/001_metric_events.sql', 'utf8'))
  const store = createMetricsStore(async (text, params = []) => (await db.query(text, params)).rows)
  return { db, store }
}

async function listen(store, limiter = createRateLimiter(), extra = {}) {
  const server = createServer((req, res) => {
    void handleMetricsRequest(req, res, { store, limiter, statsToken: '', ...extra })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  cleanups.push(() => new Promise((resolve) => server.close(resolve)))
  return `http://127.0.0.1:${port}`
}

function event(overrides = {}) {
  return {
    eventType: 'visit',
    visitorKey: 'a'.repeat(32),
    sessionKey: 'b'.repeat(32),
    eventId: 'c'.repeat(16),
    installMode: 'browser',
    ...overrides,
  }
}

async function post(base, body, userAgent = UA) {
  return fetch(`${base}/api/metrics/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': userAgent },
    body: JSON.stringify(body),
  })
}

describe('metrics API', () => {
  it('records usage and install events and aggregates them', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const { db, store } = await openStore(dir)
    cleanups.push(() => db.close())
    const base = await listen(store)

    expect((await post(base, event())).status).toBe(200)
    expect((await post(base, event({ eventType: 'session_started', eventId: 'd'.repeat(16) }))).status).toBe(200)
    expect((await post(base, event({ eventType: 'break_completed', eventId: 'e'.repeat(16) }))).status).toBe(200)
    expect((await post(base, event({ eventType: 'install_accepted' }))).status).toBe(200)
    expect((await post(base, event({ eventType: 'app_installed' }))).status).toBe(200)
    expect((await post(base, event({ eventType: 'standalone_launch', installMode: 'standalone' }))).status).toBe(200)
    expect(
      (
        await post(
          base,
          event({
            visitorKey: 'f'.repeat(32),
            sessionKey: '1'.repeat(32),
            eventType: 'session_started',
            eventId: '2'.repeat(16),
          }),
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
        )
      ).status,
    ).toBe(200)

    const summary = await (await fetch(`${base}/api/metrics/summary`)).json()
    expect(summary.totals.visits).toBe(1)
    expect(summary.totals.activeUsers).toBe(2)
    expect(summary.totals.sessionsStarted).toBe(2)
    expect(summary.totals.breaksCompleted).toBe(1)
    expect(summary.totals.installs).toBe(1)
    expect(summary.totals.installAccepted).toBe(1)
    expect(summary.totals.appInstalled).toBe(1)
    expect(summary.totals.standaloneLaunches).toBe(1)
    expect(summary.platforms.find((row) => row.platform === 'macos').visits).toBe(1)
    expect(summary.platforms.find((row) => row.platform === 'ios').activeUsers).toBe(1)
    expect(summary.installModes.find((row) => row.installMode === 'standalone').standaloneLaunches).toBe(1)
    expect(summary.daily.at(-1).sessionsStarted).toBe(2)
    expect(summary.daily.at(-1).installs).toBe(1)
  })

  it('counts a Safari standalone launch as an install', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const { db, store } = await openStore(dir)
    cleanups.push(() => db.close())
    const base = await listen(store)
    const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'

    expect(
      (
        await post(
          base,
          event({
            eventType: 'standalone_launch',
            installMode: 'standalone',
            visitorKey: 'd'.repeat(32),
            sessionKey: 'e'.repeat(32),
          }),
          safari,
        )
      ).status,
    ).toBe(200)

    const summary = await (await fetch(`${base}/api/metrics/summary`)).json()
    expect(summary.totals.installs).toBe(1)
    expect(summary.totals.standaloneDevices).toBe(1)
    expect(summary.totals.installAccepted).toBe(0)
    expect(summary.totals.appInstalled).toBe(0)
    expect(summary.daily.at(-1).installs).toBe(1)
    expect(summary.daily.at(-1).standaloneLaunches).toBe(1)
  })

  it('deduplicates reloads and ignores bots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const { db, store } = await openStore(dir)
    cleanups.push(() => db.close())
    const base = await listen(store)

    expect((await post(base, event())).status).toBe(200)
    const reload = await post(base, event({ sessionKey: '9'.repeat(32) }))
    expect(reload.status).toBe(200)
    expect((await reload.json()).stored).toBe(false)

    const bot = await post(base, event({ visitorKey: '8'.repeat(32) }), BOT)
    expect(bot.status).toBe(204)

    const summary = await (await fetch(`${base}/api/metrics/summary`)).json()
    expect(summary.totals.visits).toBe(1)
    expect(summary.totals.activeUsers).toBe(1)
  })

  it('rejects invalid payloads and persists counts after the database reopens', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const first = await openStore(dir)
    const base = await listen(first.store)
    expect((await post(base, event({ visitorKey: 'nope' }))).status).toBe(400)
    expect((await post(base, event({ eventType: 'session_started' }))).status).toBe(200)
    await first.db.close()

    const second = await openStore(dir)
    cleanups.push(() => dbClose(second))
    const summary = await second.store.summary()
    expect(summary.totals.sessionsStarted).toBe(1)
    expect(summary.totals.activeUsers).toBe(1)
  })

  it('rate-limits a noisy visitor', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const { db, store } = await openStore(dir)
    cleanups.push(() => db.close())
    const limiter = createRateLimiter()
    const base = await listen(store, limiter)
    let limited = false
    for (let i = 0; i < 45; i += 1) {
      const response = await post(base, event({ eventType: 'session_started', eventId: i.toString(16).padStart(16, '0') }))
      if (response.status === 429) limited = true
    }
    expect(limited).toBe(true)
  })

  it('rate-limits rotating visitor ids from the same client address', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const { db, store } = await openStore(dir)
    cleanups.push(() => db.close())
    const base = await listen(store, createRateLimiter({ max: 100 }), {
      ipLimiter: createRateLimiter({ windowMs: 60_000, max: 5 }),
    })

    const statuses = []
    for (let i = 0; i < 8; i += 1) {
      const visitorKey = i.toString(16).padStart(32, '0')
      const response = await fetch(`${base}/api/metrics/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': UA,
          'x-forwarded-for': '203.0.113.10, 198.51.100.2',
        },
        body: JSON.stringify(event({ visitorKey, eventType: 'session_started', eventId: i.toString(16).padStart(16, 'a') })),
      })
      statuses.push(response.status)
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(5)
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0)

    const other = await fetch(`${base}/api/metrics/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': UA,
        'x-forwarded-for': '203.0.113.77',
      },
      body: JSON.stringify(event({ visitorKey: 'f'.repeat(32), eventType: 'session_started', eventId: 'b'.repeat(16) })),
    })
    expect(other.status).toBe(200)

    const summary = await (await fetch(`${base}/api/metrics/summary`)).json()
    expect(summary.totals.sessionsStarted).toBe(6)
  })

  it('leaves the summary open unless STATS_TOKEN is set', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'farfield-metrics-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const { db, store } = await openStore(dir)
    cleanups.push(() => db.close())

    const openBase = await listen(store)
    expect((await fetch(`${openBase}/api/metrics/summary`)).status).toBe(200)

    const lockedBase = await listen(store, createRateLimiter(), { statsToken: 'stats-secret' })
    expect((await fetch(`${lockedBase}/api/metrics/summary`)).status).toBe(401)
    expect((await fetch(`${lockedBase}/api/metrics/summary?token=wrong-token`)).status).toBe(401)
    expect((await fetch(`${lockedBase}/api/metrics/summary?token=stats-secret`)).status).toBe(200)
    expect(
      (
        await fetch(`${lockedBase}/api/metrics/summary`, {
          headers: { authorization: 'Bearer stats-secret' },
        })
      ).status,
    ).toBe(200)
  })
})

async function dbClose(opened) {
  await opened.db.close()
}
