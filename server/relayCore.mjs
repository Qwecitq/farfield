export const BODY_LIMIT_BYTES = 16 * 1024
export const LEASE_TTL_MS = 15_000

export function createRoomStore() {
  return new Map()
}

export function getOrCreateRoom(store, roomId, token) {
  const existing = store.get(roomId)
  if (existing) return existing
  const room = {
    roomId,
    token,
    lease: null,
    leaseProtocol: 0,
    timer: null,
    timerAlertClaims: [],
    devices: new Map(),
    subscriptions: new Map(),
    horizon: [],
    dispatchLog: [],
  }
  store.set(roomId, room)
  return room
}

export function extractRoomAuth(headers, url) {
  const headerToken =
    headers.get?.('authorization')?.replace(/^Bearer\s+/i, '') ||
    headers.get?.('x-room-token') ||
    headers.authorization?.replace(/^Bearer\s+/i, '') ||
    headers['x-room-token'] ||
    ''
  const headerRoom =
    headers.get?.('x-room-id') ||
    headers['x-room-id'] ||
    ''
  const roomId = headerRoom || url.searchParams.get('roomId') || ''
  const token = headerToken || url.searchParams.get('token') || ''
  return { roomId, token }
}

export function authorizeRoom(store, roomId, token) {
  if (!roomId || !token) return { ok: false, status: 401, error: 'missing_room_auth' }
  const room = store.get(roomId)
  if (!room) return { ok: false, status: 404, error: 'room_not_found' }
  if (room.token !== token) return { ok: false, status: 403, error: 'invalid_room_token' }
  return { ok: true, room }
}

export function allowedOriginList(allowedOrigin) {
  return String(allowedOrigin || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

export function corsHeaders(origin, allowedOrigin) {
  const allowed = allowedOriginList(allowedOrigin)
  const allow =
    allowed.length > 0 && origin && allowed.includes(origin)
      ? origin
      : allowed.length > 0
        ? allowed[0]
        : origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
          ? origin
          : 'null'
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-headers': 'content-type, authorization, x-room-token, x-room-id',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  }
}

export function leaseActive(room, now = Date.now()) {
  return room.lease && room.lease.expiresAt > now ? room.lease : null
}

export function isMobileFallback(device) {
  if (!device) return false
  return device.platform === 'ios' || device.platform === 'android' || device.shell === 'pwa'
}

export function dispatchTargets(room, now = Date.now()) {
  const active = leaseActive(room, now)
  if (active) {
    const subscription = room.subscriptions.get(active.holderId)
    return subscription ? [{ deviceId: active.holderId, subscription, reason: 'lease_holder' }] : []
  }
  const fallback = []
  const mobile = []
  for (const [deviceId, entry] of room.subscriptions.entries()) {
    const target = { deviceId, subscription: entry.subscription, reason: 'lease_expired_fallback' }
    fallback.push(target)
    if (isMobileFallback(entry.device)) mobile.push(target)
  }
  return mobile.length > 0 ? mobile : fallback
}

export function dueAlerts(room, now = Date.now()) {
  const due = []
  const remaining = []
  for (const alert of room.horizon) {
    if (alert.fireAt <= now) due.push(alert)
    else remaining.push(alert)
  }
  return { due, remaining }
}

export function applyHorizon(room, device, alerts, now = Date.now()) {
  if (device) room.devices.set(device.deviceId, device)
  const active = leaseActive(room, now)
  if (active && device?.deviceId && device.deviceId !== active.holderId) {
    return { accepted: false, scheduled: room.horizon.length }
  }
  room.horizon = filterTimerHorizon(room, alerts, now)
  return { accepted: true, scheduled: room.horizon.length }
}

const ROOM_ID_RE = /^[A-Za-z0-9_-]{6,64}$/
const ROOM_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/
export const MAX_ROOMS = 500

export function createRoom(store, roomId, token) {
  if (!roomId || !token) return { ok: false, status: 400, error: 'missing_room' }
  if (!ROOM_ID_RE.test(roomId) || !ROOM_TOKEN_RE.test(token)) {
    return { ok: false, status: 400, error: 'invalid_room' }
  }
  if (store.has(roomId)) {
    const room = store.get(roomId)
    if (room.token !== token) return { ok: false, status: 403, error: 'invalid_room_token' }
    return { ok: true, room, created: false }
  }
  if (store.size >= MAX_ROOMS) return { ok: false, status: 429, error: 'room_limit' }
  return { ok: true, room: getOrCreateRoom(store, roomId, token), created: true }
}

export async function readLimitedBody(request, limit = BODY_LIMIT_BYTES) {
  const reader = request.body?.getReader?.()
  if (!reader) {
    const text = await request.text()
    if (text.length > limit) {
      const error = new Error('body_too_large')
      error.status = 413
      throw error
    }
    return text ? JSON.parse(text) : {}
  }
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      const error = new Error('body_too_large')
      error.status = 413
      throw error
    }
    chunks.push(value)
  }
  if (chunks.length === 0) return {}
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return JSON.parse(new TextDecoder().decode(bytes))
}

// Route/body identity must agree. A Durable Object has one persisted room;
// a mismatched registration must never write a different room into that slot.
export function consistentRoomAuth(headers, url, body = {}) {
  const header = (name) => headers.get?.(name) ?? headers[name]
  const ids = [header('x-room-id'), url.searchParams.get('roomId'), body.roomId].filter((x) => x !== undefined && x !== null && x !== '')
  const tokens = [header('authorization')?.replace(/^Bearer\s+/i, ''), header('x-room-token'), url.searchParams.get('token'), body.token].filter((x) => x !== undefined && x !== null && x !== '')
  if (ids.some((x) => typeof x !== 'string' || x !== ids[0] || !ROOM_ID_RE.test(x))) return { ok: false }
  if (tokens.some((x) => typeof x !== 'string' || x !== tokens[0])) return { ok: false }
  return { ok: true, roomId: ids[0] || '', token: tokens[0] || '' }
}

// New clients submit intent and relative input age, not a lease timestamp.
// The relay serializes claims and is the sole authority for holder and TTL.
export function claimRoomLease(room, device, claim, now = Date.now()) {
  if (!device || typeof device.deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(device.deviceId) ||
      typeof device.name !== 'string' || device.name.length > 128 ||
      !['web','windows','macos','ios','android','linux'].includes(device.platform) ||
      !['web','pwa','tauri','capacitor'].includes(device.shell) ||
      !claim || typeof claim.manual !== 'boolean' || !Number.isFinite(claim.inputAgeMs) || claim.inputAgeMs < 0 || claim.inputAgeMs > 86_400_000) {
    return { ok: false }
  }
  // A first upgraded claim retires an unverifiable legacy client-clock lease.
  const old = room.leaseProtocol === 1 ? room.lease : null
  const current = old && old.expiresAt > now ? old : null
  const lastInputAt = now - claim.inputAgeMs
  const desktop = (platform) => ['web','windows','macos','linux'].includes(platform)
  const fresh = (time) => now - time <= 20_000
  const same = current?.holderId === device.deviceId
  const override = current?.manualOverrideUntil != null && current.manualOverrideUntil > now
  const take = !current || same || claim.manual ||
    (!override && fresh(lastInputAt) && (!fresh(current.lastInputAt) || (desktop(device.platform) && !desktop(current.holderPlatform))))
  room.devices.set(device.deviceId, device)
  room.leaseProtocol = 1
  if (take) {
    room.lease = {
      holderId: device.deviceId, holderName: device.name, holderPlatform: device.platform,
      expiresAt: now + LEASE_TTL_MS,
      lastInputAt: same ? Math.max(current.lastInputAt, lastInputAt) : lastInputAt,
      manualOverrideUntil: claim.manual ? now + 30 * 60_000 : same ? current.manualOverrideUntil : null,
      epoch: same ? current.epoch : (old?.epoch ?? 0) + 1,
      updatedAt: now,
    }
  }
  return { ok: true, lease: leaseActive(room, now), serverNow: now, leaseProtocol: 1 }
}

export function leaseEnvelope(room, now = Date.now()) {
  return { lease: leaseActive(room, now), serverNow: now, leaseProtocol: room.leaseProtocol ?? 0 }
}

export function timerEventClaimed(room, sessionId, kind, cue, at) {
  return (room.timerAlertClaims ?? []).some((a) =>
    a.sessionId === sessionId && a.kind === kind && a.cue === cue && Math.abs(a.at - at) <= 5000)
}

export function filterTimerHorizon(room, alerts, now = Date.now()) {
  if (!room.timer) return Array.isArray(alerts) ? alerts.slice() : []
  if (room.timer.session.phase === 'idle' || room.timer.session.phase === 'paused') return []
  if (!Array.isArray(alerts)) return []
  return alerts.filter((a) =>
    a && Number.isFinite(a.fireAt) && a.fireAt > now && a.fireAt <= now + 8 * 3_600_000 + 60_000 &&
    ['micro', 'macro'].includes(a.kind) &&
    !timerEventClaimed(room, room.timer.session.sessionId, a.kind, a.cue === 'return' ? 'return' : 'start', a.fireAt)
  ).slice(0, 64)
}
