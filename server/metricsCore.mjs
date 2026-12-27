import { createHash } from 'node:crypto'

export const EVENT_TYPES = [
  'visit',
  'session_started',
  'break_completed',
  'app_installed',
  'install_accepted',
  'standalone_launch',
]

export const PLATFORMS = ['ios', 'android', 'macos', 'windows', 'linux', 'web']
export const INSTALL_MODES = ['browser', 'standalone']

const KEY_RE = /^[a-f0-9]{32}$/
const EVENT_ID_RE = /^[a-f0-9]{16,64}$/
const BOT_RE =
  /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headlesschrome|phantomjs|selenium|puppeteer|playwright|curl\/|wget\/|python-requests|scrapy|httpclient|go-http-client|axios\//i

export function isBotUserAgent(userAgent) {
  const ua = String(userAgent ?? '').trim()
  if (ua.length < 12) return true
  return BOT_RE.test(ua)
}

export function platformFromUserAgent(userAgent) {
  const ua = String(userAgent ?? '')
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos'
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux/i.test(ua)) return 'linux'
  return 'web'
}

export function hashVisitorKey(visitorKey) {
  return createHash('sha256').update(`farfield-metrics:${visitorKey}`).digest('hex')
}

export function utcDay(now = new Date()) {
  return now.toISOString().slice(0, 10)
}

export function parseMetricEvent(body, userAgent, now = new Date()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'invalid_payload' }
  }
  const eventType = body.eventType
  const visitorKey = body.visitorKey
  const sessionKey = body.sessionKey
  const installMode = body.installMode
  const eventId = body.eventId
  if (!EVENT_TYPES.includes(eventType)) return { ok: false, status: 400, error: 'invalid_event' }
  if (typeof visitorKey !== 'string' || !KEY_RE.test(visitorKey)) {
    return { ok: false, status: 400, error: 'invalid_visitor' }
  }
  if (typeof sessionKey !== 'string' || !KEY_RE.test(sessionKey)) {
    return { ok: false, status: 400, error: 'invalid_session' }
  }
  if (!INSTALL_MODES.includes(installMode)) return { ok: false, status: 400, error: 'invalid_install_mode' }
  if ((eventType === 'session_started' || eventType === 'break_completed') && (typeof eventId !== 'string' || !EVENT_ID_RE.test(eventId))) {
    return { ok: false, status: 400, error: 'invalid_event_id' }
  }
  if (isBotUserAgent(userAgent)) return { ok: false, status: 204, error: 'ignored_bot' }

  const visitorHash = hashVisitorKey(visitorKey)
  const day = utcDay(now)
  const platform = platformFromUserAgent(userAgent)
  let dedupeKey = `${eventType}:${eventId}`
  if (eventType === 'visit') dedupeKey = `visit:${day}:${visitorHash}`
  if (eventType === 'standalone_launch') dedupeKey = `standalone:${sessionKey}`
  if (eventType === 'app_installed') dedupeKey = `app_installed:${visitorHash}`
  if (eventType === 'install_accepted') dedupeKey = `install_accepted:${visitorHash}`

  return {
    ok: true,
    event: {
      day,
      visitorHash,
      sessionKey,
      eventType,
      platform,
      installMode,
      dedupeKey,
    },
  }
}

export function emptySummary(now = new Date()) {
  return {
    generatedAt: now.toISOString(),
    totals: {
      visits: 0,
      activeUsers: 0,
      sessionsStarted: 0,
      breaksCompleted: 0,
      installs: 0,
      appInstalled: 0,
      installAccepted: 0,
      standaloneLaunches: 0,
      standaloneDevices: 0,
    },
    daily: lastDays(now, 14).map((day) => ({
      day,
      visits: 0,
      activeUsers: 0,
      sessionsStarted: 0,
      breaksCompleted: 0,
      installs: 0,
      standaloneLaunches: 0,
    })),
    platforms: PLATFORMS.map((platform) => ({
      platform,
      visits: 0,
      activeUsers: 0,
      standaloneLaunches: 0,
    })),
    installModes: INSTALL_MODES.map((installMode) => ({
      installMode,
      visits: 0,
      standaloneLaunches: 0,
    })),
  }
}

export function lastDays(now, count) {
  const days = []
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  for (let i = count - 1; i >= 0; i -= 1) {
    const day = new Date(cursor)
    day.setUTCDate(cursor.getUTCDate() - i)
    days.push(day.toISOString().slice(0, 10))
  }
  return days
}

export function assembleSummary(rows, now = new Date()) {
  const summary = emptySummary(now)
  const daily = new Map(summary.daily.map((row) => [row.day, row]))
  const platforms = new Map(summary.platforms.map((row) => [row.platform, row]))
  const modes = new Map(summary.installModes.map((row) => [row.installMode, row]))
  const installVisitors = new Set()

  for (const row of rows) {
    const count = Number(row.count) || 0
    const day = daily.get(String(row.day).slice(0, 10))
    const platform = platforms.get(row.platform)
    const mode = modes.get(row.install_mode)
    if (row.kind === 'total') {
      if (row.event_type === 'visit') summary.totals.visits = count
      if (row.event_type === 'session_started') summary.totals.sessionsStarted = count
      if (row.event_type === 'break_completed') summary.totals.breaksCompleted = count
      if (row.event_type === 'app_installed') summary.totals.appInstalled = count
      if (row.event_type === 'install_accepted') summary.totals.installAccepted = count
      if (row.event_type === 'standalone_launch') summary.totals.standaloneLaunches = count
      if (row.event_type === 'standalone_devices') summary.totals.standaloneDevices = count
      if (row.event_type === 'active_users') summary.totals.activeUsers = count
      if (row.event_type === 'installs') summary.totals.installs = count
    }
    if (row.kind === 'daily' && day) {
      if (row.event_type === 'visit') day.visits = count
      if (row.event_type === 'active_users') day.activeUsers = count
      if (row.event_type === 'session_started') day.sessionsStarted = count
      if (row.event_type === 'break_completed') day.breaksCompleted = count
      if (row.event_type === 'installs') day.installs = count
      if (row.event_type === 'standalone_launch') day.standaloneLaunches = count
    }
    if (row.kind === 'platform' && platform) {
      if (row.event_type === 'visit') platform.visits = count
      if (row.event_type === 'active_users') platform.activeUsers = count
      if (row.event_type === 'standalone_launch') platform.standaloneLaunches = count
    }
    if (row.kind === 'mode' && mode) {
      if (row.event_type === 'visit') mode.visits = count
      if (row.event_type === 'standalone_launch') mode.standaloneLaunches = count
    }
    if (row.kind === 'install_visitor' && row.visitor_hash) installVisitors.add(row.visitor_hash)
  }

  if (summary.totals.installs === 0 && installVisitors.size > 0) {
    summary.totals.installs = installVisitors.size
  }
  return summary
}
