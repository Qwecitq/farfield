import {
  BODY_LIMIT_BYTES,
  applyHorizon,
  authorizeRoom,
  corsHeaders,
  createRoom,
  createRoomStore,
  dispatchTargets,
  dueAlerts,
  consistentRoomAuth,
  claimRoomLease,
  leaseEnvelope,
  readLimitedBody,
} from './relayCore.mjs'
import { isAllowedPushSubscription, sendWebPush } from './webpushCrypto.mjs'
import { applyTimer, claimTimerAlert, reserveTimerPush, timerEnvelope, timerRevisionMatches } from './timerCore.mjs'

function json(body, status, origin, allowedOrigin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...corsHeaders(origin, allowedOrigin),
    },
  })
}

export class FarfieldRoom {
  constructor(state, env) {
    this.state = state
    this.env = env
    this.rooms = createRoomStore()
    this.pending = Promise.resolve()
  }

  async load() {
    const saved = await this.state.storage.get('room')
    if (saved) this.rooms.set(saved.roomId, reviveRoom(saved))
  }

  async save(room) {
    await this.state.storage.put('room', serializeRoom(room))
  }

  runExclusive(fn) {
    const result = this.pending.then(fn)
    this.pending = result.catch(() => {})
    return result
  }

  fetch(request) {
    return this.runExclusive(() => this.handleFetch(request))
  }

  async handleFetch(request) {
    await this.load()
    const url = new URL(request.url)
    const origin = request.headers.get('origin') || ''
    const allowedOrigin = this.env.ALLOWED_ORIGIN || ''

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowedOrigin) })
    }

    try {
      const body = request.method === 'POST' ? await readLimitedBody(request, BODY_LIMIT_BYTES) : {}
      const auth = consistentRoomAuth(request.headers, url, body)
      if (!auth.ok) return json({ error: 'inconsistent_room_auth' }, 400, origin, allowedOrigin)
      const storedRoomId = this.rooms.keys().next().value
      if (storedRoomId && auth.roomId !== storedRoomId) return json({ error: 'room_identity_mismatch' }, 403, origin, allowedOrigin)
      if (request.method === 'POST' && url.pathname === '/v1/rooms') {
        if (body.roomId !== auth.roomId || body.token !== auth.token) return json({ error: 'inconsistent_room_auth' }, 400, origin, allowedOrigin)
        const created = createRoom(this.rooms, body.roomId, body.token)
        if (!created.ok) return json({ error: created.error }, created.status, origin, allowedOrigin)
        await this.save(created.room)
        await this.scheduleAlarm(created.room)
        return json({ ok: true, roomId: body.roomId, created: created.created }, 200, origin, allowedOrigin)
      }

      const authorized = authorizeRoom(this.rooms, auth.roomId, auth.token)
      if (!authorized.ok) return json({ error: authorized.error }, authorized.status, origin, allowedOrigin)
      const room = authorized.room

      if (request.method === 'POST' && url.pathname === '/v1/timer-alert') {
        const result = claimTimerAlert(room, body)
        if (result.changed) await this.save(room)
        return json({ claimed: result.claimed }, result.status, origin, allowedOrigin)
      }
      if (url.pathname === '/v1/timer') {
        if (request.method === 'GET') return json(timerEnvelope(room), 200, origin, allowedOrigin)
        if (request.method === 'POST') {
          const result = applyTimer(room, body)
          if (result.changed) {
            await this.save(room)
            await this.scheduleAlarm(room)
          }
          return json(result.body, result.status, origin, allowedOrigin)
        }
      }
      if (request.method === 'GET' && url.pathname === '/v1/lease') {
        return json(leaseEnvelope(room), 200, origin, allowedOrigin)
      }
      if (request.method === 'GET' && url.pathname === '/v1/peers') {
        return json({ peers: [...room.devices.values()] }, 200, origin, allowedOrigin)
      }
      if (request.method === 'GET' && url.pathname === '/v1/horizon') {
        return json({ alerts: room.horizon }, 200, origin, allowedOrigin)
      }
      if (request.method === 'GET' && url.pathname === '/v1/dispatch-log') {
        return json({ log: room.dispatchLog }, 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/lease') {
        if (body.claim) {
          const result = claimRoomLease(room, body.device, body.claim)
          if (!result.ok) return json({ error: 'invalid_lease_claim' }, 400, origin, allowedOrigin)
          await this.save(room)
          return json(result, 200, origin, allowedOrigin)
        }
        if (body.device) room.devices.set(body.device.deviceId, body.device)
        if (body.lease && !room.timer && room.leaseProtocol !== 1) room.lease = body.lease
        await this.save(room)
        return json(leaseEnvelope(room), 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/heartbeat') {
        if (body.from) room.devices.set(body.from.deviceId, body.from)
        if (body.lease && !room.timer && room.leaseProtocol !== 1) room.lease = body.lease
        await this.save(room)
        return json(leaseEnvelope(room), 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/subscribe') {
        if (body.device) room.devices.set(body.device.deviceId, body.device)
        if (body.subscription && !isAllowedPushSubscription(body.subscription)) {
          return json({ error: 'invalid_subscription' }, 400, origin, allowedOrigin)
        }
        if (body.device?.deviceId && body.subscription) {
          room.subscriptions.set(body.device.deviceId, {
            device: body.device,
            subscription: body.subscription,
          })
        }
        await this.save(room)
        return json({ ok: true }, 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/horizon') {
        if (!timerRevisionMatches(room, body.timerRevision)) return json({ error: 'timer_conflict' }, 409, origin, allowedOrigin)
        const result = applyHorizon(room, body.device, body.alerts)
        await this.save(room)
        await this.scheduleAlarm(room)
        return json({ ok: true, ...result }, 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/cancel') {
        if (!timerRevisionMatches(room, body.timerRevision)) return json({ error: 'timer_conflict' }, 409, origin, allowedOrigin)
        room.horizon = []
        await this.save(room)
        await this.scheduleAlarm(room)
        return json({ ok: true }, 200, origin, allowedOrigin)
      }
      return json({ error: 'not_found' }, 404, origin, allowedOrigin)
    } catch (error) {
      const status = error && error.status === 413 ? 413 : 400
      return json({ error: error instanceof Error ? error.message : 'bad_request' }, status, origin, allowedOrigin)
    }
  }

  alarm() {
    return this.runExclusive(() => this.handleAlarm())
  }

  async handleAlarm() {
    await this.load()
    const room = [...this.rooms.values()][0]
    if (!room) return
    await dispatchRoom(room, this.env, () => this.save(room))
    await this.save(room)
    await this.scheduleAlarm(room)
  }

  async scheduleAlarm(room) {
    const next = room.horizon.reduce((soonest, alert) => Math.min(soonest, alert.fireAt), Infinity)
    if (Number.isFinite(next)) await this.state.storage.setAlarm(Math.max(next, Date.now()))
    else await this.state.storage.deleteAlarm()
  }
}

async function dispatchRoom(room, env, persist) {
  const now = Date.now()
  const { due, remaining } = dueAlerts(room, now)
  if (due.length === 0) return
  const targets = dispatchTargets(room, now)
  const managed = !!room.timer
  const effectiveTargets = managed ? targets.slice(0, 1) : targets
  const deliver = managed ? due.filter((alert) => reserveTimerPush(room, alert, effectiveTargets[0])) : due
  if (managed) {
    room.horizon = remaining
    await persist() // Durable storage reservation precedes push I/O.
  }
  for (const alert of deliver) {
    for (const target of effectiveTargets) {
      try {
        await sendWebPush(
          target.subscription,
          JSON.stringify({
            title: alert.title,
            body: alert.body,
            id: alert.id,
            kind: alert.kind,
            tag: alert.tag,
            cue: alert.cue,
            ...(managed ? { roomTimer: { roomId: room.roomId, revision: room.timer.revision, sessionId: room.timer.session.sessionId, fireAt: alert.fireAt } } : {}),
          }),
          {
            publicKey: env.VAPID_PUBLIC_KEY,
            privateKey: env.VAPID_PRIVATE_KEY,
            subject: env.VAPID_SUBJECT || 'mailto:farfield@localhost',
          },
        )
      } catch {
        /* delivery failure is recorded by the push service response path */
      }
    }
  }
  room.horizon = remaining
}

function serializeRoom(room) {
  return {
    roomId: room.roomId,
    token: room.token,
    lease: room.lease,
    leaseProtocol: room.leaseProtocol ?? 0,
    timer: room.timer ?? null,
    timerAlertClaims: room.timerAlertClaims ?? [],
    devices: [...room.devices.entries()],
    subscriptions: [...room.subscriptions.entries()],
    horizon: room.horizon,
    dispatchLog: room.dispatchLog,
  }
}

function reviveRoom(saved) {
  return {
    roomId: saved.roomId,
    token: saved.token,
    lease: saved.lease,
    leaseProtocol: saved.leaseProtocol ?? 0,
    timer: saved.timer ?? null,
    timerAlertClaims: saved.timerAlertClaims ?? [],
    devices: new Map(saved.devices || []),
    subscriptions: new Map(saved.subscriptions || []),
    horizon: saved.horizon || [],
    dispatchLog: saved.dispatchLog || [],
  }
}

const roomCreates = []

function metricsNoOp(request, origin, allowedOrigin) {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/api/metrics')) return null
  if (request.method === 'POST' && url.pathname === '/api/metrics/events') {
    return json({ ok: true, stored: false }, 202, origin, allowedOrigin)
  }
  return json({ error: 'metrics_unavailable' }, 404, origin, allowedOrigin)
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const origin = request.headers.get('origin') || ''
    const allowedOrigin = env.ALLOWED_ORIGIN || ''
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowedOrigin) })
    }
    if (url.pathname === '/health') {
      return json({ ok: true, vapidPublicKey: env.VAPID_PUBLIC_KEY || null, timerSync: 1 }, 200, origin, allowedOrigin)
    }
    const metrics = metricsNoOp(request, origin, allowedOrigin)
    if (metrics) return metrics

    const routed = consistentRoomAuth(request.headers, url)
    if (!routed.ok) return json({ error: 'inconsistent_room_auth' }, 400, origin, allowedOrigin)
    let roomId = routed.roomId
    if (!roomId && request.method === 'POST') {
      const clone = request.clone()
      try {
        const body = await readLimitedBody(clone, BODY_LIMIT_BYTES)
        roomId = body.roomId || ''
      } catch (error) {
        const status = error && error.status === 413 ? 413 : 400
        return json({ error: error instanceof Error ? error.message : 'bad_request' }, status, origin, allowedOrigin)
      }
    }
    if (request.method === 'POST' && url.pathname === '/v1/rooms') {
      const now = Date.now()
      while (roomCreates.length && now - roomCreates[0] > 60_000) roomCreates.shift()
      if (roomCreates.length >= 30) return json({ error: 'rate_limited' }, 429, origin, allowedOrigin)
      roomCreates.push(now)
    }
    if (!roomId) return json({ error: 'missing_room_auth' }, 401, origin, allowedOrigin)
    const id = env.ROOMS.idFromName(roomId)
    return env.ROOMS.get(id).fetch(request)
  },
}
