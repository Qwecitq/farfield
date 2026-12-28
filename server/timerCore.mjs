import { filterTimerHorizon, leaseActive, timerEventClaimed } from './relayCore.mjs'
// A room timer is an authenticated, compare-and-swap snapshot, independent of
// the notification lease. Only explicit timer changes consume a revision.
// Timestamps are rebased to the relay clock at commit, never trusted as
// absolute client wall-clock values.
const DAY = 86_400_000
const HOUR = 3_600_000
const phases = ['idle', 'focus', 'micro_break', 'macro_break', 'paused', 'snoozed']
const activePhases = phases.filter((p) => p !== 'idle' && p !== 'paused')
const kinds = ['micro', 'macro']
const token = /^[A-Za-z0-9_-]{1,128}$/

function invalid() { throw new Error('invalid_timer_state') }
function obj(x) { if (!x || typeof x !== 'object' || Array.isArray(x)) invalid(); return x }
function num(x, min = 0, max = 365 * DAY) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max) invalid()
  return x
}
function count(x, max = 1_000_000) {
  if (!Number.isSafeInteger(x) || x < 0 || x > max) invalid()
  return x
}
function str(x, max = 128) {
  if (typeof x !== 'string' || x.length < 1 || x.length > max) invalid()
  return x
}
function id(x) { if (typeof x !== 'string' || !token.test(x)) invalid(); return x }
function bool(x) { if (typeof x !== 'boolean') invalid(); return x }
function one(x, valid, nullable = false) {
  if (nullable && x === null) return null
  if (!valid.includes(x)) invalid()
  return x
}
function nullableId(x) { return x === null ? null : id(x) }

function profile(raw) {
  const p = obj(raw)
  const interval = obj(p.macroInterval)
  const kind = one(interval.kind, ['minutes', 'cycles'])
  return {
    id: id(p.id), name: str(p.name), description: '', builtIn: bool(p.builtIn),
    microIntervalMin: num(p.microIntervalMin, .1, 1440),
    microDurationSec: num(p.microDurationSec, 1, 3600),
    macroInterval: { kind, every: kind === 'cycles' ? count(num(interval.every, 1, 1440), 1440) : num(interval.every, 1, 1440) },
    macroDurationMin: num(p.macroDurationMin, 1, 1440),
    reminderStyle: one(p.reminderStyle, ['gentle', 'standard', 'strict']),
    chimeEnabled: bool(p.chimeEnabled), chimeTone: one(p.chimeTone, ['soft', 'bell', 'wood']),
    notificationsEnabled: bool(p.notificationsEnabled),
  }
}

export function timerEnvelope(room, now = Date.now()) {
  return { protocol: 1, timer: room.timer ?? null, serverNow: now }
}

export function applyTimer(room, body, now = Date.now()) {
  try {
    const revision = count(body.baseRevision, Number.MAX_SAFE_INTEGER - 1)
    const operationId = id(body.operationId)
    const existing = room.timer ?? null
    // A retry after an uncertain response is harmless. A different operation
    // against an old revision never overwrites the accepted timer.
    if (existing?.operationId === operationId) return { status: 200, changed: false, body: timerEnvelope(room, now) }
    if (revision !== (existing?.revision ?? 0)) return { status: 409, changed: false, body: { ...timerEnvelope(room, now), error: 'timer_conflict' } }
    const capturedAt = num(body.capturedAt, 1, Number.MAX_SAFE_INTEGER)
    const translate = (t) => t === null ? null : Math.round(now + num(num(t, 1, Number.MAX_SAFE_INTEGER) - capturedAt, -365 * DAY, 0))
    const s = obj(body.session)
    const clock = obj(s.clock)
    const phase = one(s.phase, phases)
    const pausedFrom = one(s.pausedFrom, activePhases, true)
    const session = {
      phase, pausedFrom, profile: profile(s.profile),
      clock: {
        durationMs: num(clock.durationMs, 0, DAY),
        accumulatedMs: num(clock.accumulatedMs, 0, 365 * DAY),
        runningSince: translate(clock.runningSince),
      },
      sessionId: nullableId(s.sessionId),
      sessionStartedAt: translate(s.sessionStartedAt),
      screenAccumulatedMs: num(s.screenAccumulatedMs),
      screenRunningSince: translate(s.screenRunningSince),
      eyeRestAccumulatedMs: num(s.eyeRestAccumulatedMs),
      eyeRestRunningSince: translate(s.eyeRestRunningSince),
      focusIntervalsCompleted: count(s.focusIntervalsCompleted),
      screenSinceMacroMs: num(s.screenSinceMacroMs),
      pendingBreak: one(s.pendingBreak, kinds, true),
      currentBreakKind: one(s.currentBreakKind, kinds, true),
      currentBreakSnoozeCount: count(s.currentBreakSnoozeCount),
      currentBreakStartedAt: translate(s.currentBreakStartedAt),
      deferredBreak: one(s.deferredBreak, kinds, true),
      lastReconciledAt: translate(s.lastReconciledAt),
    }
    if ((phase === 'paused') !== (pausedFrom !== null)) invalid()
    if (phase === 'idle') {
      if (session.sessionId !== null || session.sessionStartedAt !== null || session.clock.runningSince !== null) invalid()
    } else if (!session.sessionId || session.sessionStartedAt === null) invalid()
    if (phase === 'paused' && (session.clock.runningSince !== null || session.screenRunningSince !== null || session.eyeRestRunningSince !== null)) invalid()
    if (phase !== 'idle' && phase !== 'paused' && !session.deferredBreak && (session.clock.runningSince === null || session.clock.durationMs <= 0)) invalid()
    if (phase === 'micro_break' && session.currentBreakKind !== 'micro') invalid()
    if (phase === 'macro_break' && session.currentBreakKind !== 'macro') invalid()
    if (!Array.isArray(body.alerts) || body.alerts.length > 64) invalid()
    const alerts = body.alerts.map((a) => {
      obj(a)
      const fireAt = Math.round(now + num(num(a.fireAt, 1, Number.MAX_SAFE_INTEGER) - capturedAt, 0, 8 * HOUR + 60_000))
      return {
        id: str(a.id), fireAt, kind: one(a.kind, kinds),
        title: str(a.title, 160), body: str(a.body, 320),
        ...(a.tag === undefined ? {} : { tag: id(a.tag) }),
        ...(a.cue === undefined ? {} : { cue: one(a.cue, ['start', 'return']) }),
      }
    })
    if ((phase === 'idle' || phase === 'paused') && alerts.length) invalid()
    if (!existing && room.leaseProtocol !== 1) room.lease = null
    room.timer = { revision: revision + 1, operationId, updatedAt: now, session }
    // Atomically supersede the old background horizon, even when the
    // command originates from a follower of the notification lease.
    room.horizon = filterTimerHorizon(room, alerts, now)
    return { status: 200, changed: true, body: timerEnvelope(room, now) }
  } catch {
    return { status: 400, changed: false, body: { error: 'invalid_timer_state' } }
  }
}

export function timerRevisionMatches(room, revision) {
  // Old clients and uninitialized rooms can continue using the legacy relay.
  // Once shared timing is enabled, stale/legacy horizons cannot replace it.
  return !room.timer || revision === room.timer.revision
}

// Only one foreground tab/device may announce a shared break event. The
// notification lease is still the authority for which device may announce.
export function claimTimerAlert(room, body, now = Date.now()) {
  try {
    if (!room.timer || !timerRevisionMatches(room, body.timerRevision)) return { status: 409, claimed: false, changed: false }
    const deviceId = id(body.deviceId)
    const operationId = id(body.operationId)
    const sessionId = id(body.sessionId)
    const kind = one(body.kind, kinds)
    const cue = one(body.cue, ['start', 'return'])
    const at = num(body.eventAt, now - DAY, now + 5000)
    if (room.timer.session.sessionId !== sessionId || leaseActive(room, now)?.holderId !== deviceId ||
        room.timer.session.phase === 'paused' || room.timer.session.phase === 'idle') return { status: 200, claimed: false, changed: false }
    const claims = Array.isArray(room.timerAlertClaims) ? room.timerAlertClaims : []
    // Same operation retry after response loss is idempotent; a different tab
    // (even with the same device ID) has its own operation ID and is denied.
    if (claims.some((a) => a.operationId === operationId && a.deviceId === deviceId && a.sessionId === sessionId && a.kind === kind && a.cue === cue && a.at === at)) {
      return { status: 200, claimed: true, changed: false }
    }
    if (timerEventClaimed(room, sessionId, kind, cue, at)) {
      return { status: 200, claimed: false, changed: false }
    }
    room.timerAlertClaims = [...claims.slice(-99), { sessionId, kind, cue, at, deviceId, operationId, source: 'foreground' }]
    return { status: 200, claimed: true, changed: true }
  } catch {
    return { status: 400, claimed: false, changed: false }
  }
}

// Reserve scheduled events before I/O. One managed room attempts one relay
// push for an event. A foreground claim suppresses the corresponding push,
// and a reserved push suppresses a later foreground claim. Delivery itself
// is best-effort (OS and push services may still fail).
export function reserveTimerPush(room, alert, target) {
  if (!room.timer || !target) return false
  const sessionId = room.timer.session.sessionId
  const cue = alert.cue === 'return' ? 'return' : 'start'
  if (!sessionId || timerEventClaimed(room, sessionId, alert.kind, cue, alert.fireAt)) return false
  const claims = room.timerAlertClaims ?? []
  room.timerAlertClaims = [...claims.slice(-99), { sessionId, kind: alert.kind, cue, at: alert.fireAt, deviceId: target.deviceId, source: 'push' }]
  return true
}
