import { timingSafeEqual } from 'node:crypto'
import { parseMetricEvent } from './metricsCore.mjs'
import { createMetricsStore } from './metricsStore.mjs'

const MAX_BODY = 2048
const WINDOW_MS = 10 * 60_000
const MAX_EVENTS = 40
const IP_WINDOW_MS = 60_000
const IP_MAX_EVENTS = 60

export function createRateLimiter({ windowMs = WINDOW_MS, max = MAX_EVENTS } = {}) {
  const hits = new Map()
  return {
    allow(key, now = Date.now()) {
      const recent = (hits.get(key) ?? []).filter((stamp) => now - stamp < windowMs)
      if (recent.length >= max) {
        hits.set(key, recent)
        return false
      }
      recent.push(now)
      hits.set(key, recent)
      if (hits.size > 5000) {
        for (const [entry, stamps] of hits) {
          if (stamps.every((stamp) => now - stamp >= windowMs)) hits.delete(entry)
        }
      }
      return true
    },
  }
}

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for']
  if (typeof forwarded === 'string' && forwarded.trim() !== '') {
    return forwarded.split(',')[0].trim()
  }
  return req.socket?.remoteAddress || 'unknown'
}

export function statsTokenAllowed(req, url, expected) {
  if (!expected) return true
  const header = req.headers.authorization
  const bearer = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : ''
  const query = url.searchParams.get('token') ?? ''
  return tokenMatches(bearer, expected) || tokenMatches(query, expected)
}

function tokenMatches(given, expected) {
  const left = Buffer.from(given)
  const right = Buffer.from(expected)
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

const defaultLimiter = createRateLimiter()
const defaultIpLimiter = createRateLimiter({ windowMs: IP_WINDOW_MS, max: IP_MAX_EVENTS })
let defaultStore

function store() {
  defaultStore ??= createMetricsStore()
  return defaultStore
}

export async function handleMetricsRequest(req, res, options = {}) {
  const url = new URL(req.url ?? '/', 'http://farfield.local')
  if (!url.pathname.startsWith('/api/metrics')) return false

  if (req.method === 'GET' && url.pathname === '/api/metrics/summary') {
    const expected = options.statsToken ?? process.env.STATS_TOKEN?.trim() ?? ''
    if (!statsTokenAllowed(req, url, expected)) {
      sendJson(res, 401, { error: 'stats_token_required' })
      return true
    }
    try {
      const summary = await (options.store ?? store()).summary()
      sendJson(res, 200, summary)
    } catch {
      sendJson(res, 503, { error: 'metrics_unavailable' })
    }
    return true
  }

  if (req.method === 'POST' && url.pathname === '/api/metrics/events') {
    const length = Number(req.headers['content-length'] ?? 0)
    if (length > MAX_BODY) {
      sendJson(res, 413, { error: 'payload_too_large' })
      return true
    }
    let raw
    try {
      raw = await readBody(req, MAX_BODY)
    } catch (error) {
      sendJson(res, error.status ?? 400, { error: error.code ?? 'invalid_payload' })
      return true
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      sendJson(res, 400, { error: 'invalid_json' })
      return true
    }
    const parsed = parseMetricEvent(body, req.headers['user-agent'])
    if (!parsed.ok) {
      if (parsed.status === 204) {
        res.writeHead(204)
        res.end()
        return true
      }
      sendJson(res, parsed.status, { error: parsed.error })
      return true
    }
    const limiter = options.limiter ?? defaultLimiter
    const ipLimiter = options.ipLimiter ?? defaultIpLimiter
    if (!limiter.allow(parsed.event.visitorHash) || !ipLimiter.allow(clientIp(req))) {
      sendJson(res, 429, { error: 'rate_limited' })
      return true
    }
    try {
      const result = await (options.store ?? store()).record(parsed.event)
      sendJson(res, 200, { ok: true, stored: result.stored })
    } catch {
      sendJson(res, 503, { error: 'metrics_unavailable' })
    }
    return true
  }

  sendJson(res, 404, { error: 'not_found' })
  return true
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.pause()
        const error = new Error('payload_too_large')
        error.status = 413
        error.code = 'payload_too_large'
        reject(error)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
