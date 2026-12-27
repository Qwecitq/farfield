import {
  BODY_LIMIT_BYTES,
  applyHorizon,
  authorizeRoom,
  corsHeaders,
  createRoom,
  createRoomStore,
  dispatchTargets,
  dueAlerts,
  extractRoomAuth,
  leaseActive,
  readLimitedBody,
} from './relayCore.mjs'
import { isAllowedPushSubscription, sendWebPush } from './webpushCrypto.mjs'

function json(body, status, origin, allowedOrigin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...corsHeaders(origin, allowedOrigin),
    },
  })
}

export class FarfieldRoom {
  constructor(state, env) {
    this.state = state
    this.env = env
    this.rooms = createRoomStore()
  }

  async load() {
    const saved = await this.state.storage.get('room')
    if (saved) this.rooms.set(saved.roomId, reviveRoom(saved))
  }

  async save(room) {
    await this.state.storage.put('room', serializeRoom(room))
  }

  async fetch(request) {
    await this.load()
    const url = new URL(request.url)
    const origin = request.headers.get('origin') || ''
    const allowedOrigin = this.env.ALLOWED_ORIGIN || ''

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowedOrigin) })
    }

    try {
      const body = request.method === 'POST' ? await readLimitedBody(request, BODY_LIMIT_BYTES) : {}
      if (request.method === 'POST' && url.pathname === '/v1/rooms') {
        const created = createRoom(this.rooms, body.roomId, body.token)
        if (!created.ok) return json({ error: created.error }, created.status, origin, allowedOrigin)
        await this.save(created.room)
        await this.scheduleAlarm(created.room)
        return json({ ok: true, roomId: body.roomId, created: created.created }, 200, origin, allowedOrigin)
      }

      const auth = extractRoomAuth(request.headers, url)
      const authorized = authorizeRoom(this.rooms, auth.roomId || body.roomId, auth.token || body.token)
      if (!authorized.ok) return json({ error: authorized.error }, authorized.status, origin, allowedOrigin)
      const room = authorized.room

      if (request.method === 'GET' && url.pathname === '/v1/lease') {
        return json({ lease: leaseActive(room) }, 200, origin, allowedOrigin)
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
        if (body.device) room.devices.set(body.device.deviceId, body.device)
        if (body.lease) room.lease = body.lease
        await this.save(room)
        return json({ lease: leaseActive(room) }, 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/heartbeat') {
        if (body.from) room.devices.set(body.from.deviceId, body.from)
        if (body.lease) room.lease = body.lease
        await this.save(room)
        return json({ lease: leaseActive(room) }, 200, origin, allowedOrigin)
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
        const result = applyHorizon(room, body.device, body.alerts)
        await this.save(room)
        await this.scheduleAlarm(room)
        return json({ ok: true, ...result }, 200, origin, allowedOrigin)
      }
      if (request.method === 'POST' && url.pathname === '/v1/cancel') {
        room.horizon = []
        await this.save(room)
        return json({ ok: true }, 200, origin, allowedOrigin)
      }
      return json({ error: 'not_found' }, 404, origin, allowedOrigin)
    } catch (error) {
      const status = error && error.status === 413 ? 413 : 400
      return json({ error: error instanceof Error ? error.message : 'bad_request' }, status, origin, allowedOrigin)
    }
  }

  async alarm() {
    await this.load()
    const room = [...this.rooms.values()][0]
    if (!room) return
    await dispatchRoom(room, this.env)
    await this.save(room)
    await this.scheduleAlarm(room)
  }

  async scheduleAlarm(room) {
    const next = room.horizon.reduce((soonest, alert) => Math.min(soonest, alert.fireAt), Infinity)
    if (Number.isFinite(next)) await this.state.storage.setAlarm(Math.max(next, Date.now()))
    else await this.state.storage.deleteAlarm()
  }
}

async function dispatchRoom(room, env) {
  const now = Date.now()
  const { due, remaining } = dueAlerts(room, now)
  if (due.length === 0) return
  const targets = dispatchTargets(room, now)
  for (const alert of due) {
    for (const target of targets) {
      try {
        await sendWebPush(
          target.subscription,
          JSON.stringify({
            title: alert.title,
            body: alert.body,
            id: alert.id,
            kind: alert.kind,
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
      return json({ ok: true, vapidPublicKey: env.VAPID_PUBLIC_KEY || null }, 200, origin, allowedOrigin)
    }
    const metrics = metricsNoOp(request, origin, allowedOrigin)
    if (metrics) return metrics

    let roomId = request.headers.get('x-room-id') || url.searchParams.get('roomId') || ''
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
