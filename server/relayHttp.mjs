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
} from './relayCore.mjs'
import { isAllowedPushSubscription, sendWebPush } from './webpushCrypto.mjs'
import { applyTimer, claimTimerAlert, reserveTimerPush, timerEnvelope, timerRevisionMatches } from './timerCore.mjs'

const RELAY_PATHS = new Set([
  '/health',
  '/v1/rooms',
  '/v1/timer',
  '/v1/timer-alert',
  '/v1/lease',
  '/v1/peers',
  '/v1/dispatch-log',
  '/v1/horizon',
  '/v1/heartbeat',
  '/v1/subscribe',
  '/v1/cancel',
])

export function isRelayPath(pathname) {
  return RELAY_PATHS.has(pathname)
}

export function createRelayRuntime(options = {}) {
  const rooms = options.rooms ?? createRoomStore()
  const roomCreates = []
  const allowedOrigin = options.allowedOrigin ?? process.env.ALLOWED_ORIGIN ?? ''
  const vapidSubject = options.vapidSubject ?? process.env.VAPID_SUBJECT ?? 'mailto:farfield@localhost'
  let vapid = options.vapid ?? null
  let ready = null
  let timer = null
  let pending = Promise.resolve()

  // Serialize accepted room mutations and alarm dispatch in the local relay.
  function runExclusive(fn) {
    const result = pending.then(fn)
    pending = result.catch(() => {})
    return result
  }

  async function ensureReady() {
    if (!ready) {
      ready = (async () => {
        if (options.load) await options.load({ rooms, setVapid: (keys) => { vapid = keys } })
        if (!vapid) throw new Error('vapid_unavailable')
      })()
    }
    await ready
  }

  async function dispatchRoom(room) {
    const now = Date.now()
    const { due, remaining } = dueAlerts(room, now)
    if (due.length === 0) return
    const targets = dispatchTargets(room, now)
    const managed = !!room.timer
    const effectiveTargets = managed ? targets.slice(0, 1) : targets
    const deliver = managed && targets.length ? due.filter((alert) => reserveTimerPush(room, alert, effectiveTargets[0])) : due
    if (managed) {
      room.horizon = remaining
      if (options.persistRoom) await options.persistRoom(room)
    }
    for (const alert of deliver) {
      if (effectiveTargets.length === 0) {
        room.dispatchLog.unshift({
          at: now,
          alertId: alert.id,
          delivered: false,
          reason: 'no_subscription',
        })
        continue
      }
      for (const target of effectiveTargets) {
        const entry = {
          at: now,
          deviceId: target.deviceId,
          alertId: alert.id,
          delivered: false,
          reason: target.reason,
        }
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
            { ...vapid, subject: vapidSubject },
          )
          entry.delivered = true
        } catch (error) {
          entry.reason = error instanceof Error ? error.message : 'push_failed'
        }
        room.dispatchLog.unshift(entry)
      }
    }
    room.horizon = remaining
    if (room.dispatchLog.length > 100) room.dispatchLog.length = 100
    if (options.persistRoom) await options.persistRoom(room)
  }

  function startScheduler(intervalMs = 1000) {
    if (timer) return
    timer = setInterval(() => {
      void ensureReady()
        .then(async () => {
          for (const room of rooms.values()) await runExclusive(() => dispatchRoom(room))
        })
        .catch((error) => {
          console.error('Farfield relay scheduler failed', error)
        })
    }, intervalMs)
    timer.unref?.()
  }

  function stopScheduler() {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }

  return {
    rooms,
    roomCreates,
    runExclusive,
    persistRoom: options.persistRoom,
    ensureReady,
    dispatchRoom,
    startScheduler,
    stopScheduler,
    get vapid() {
      return vapid
    },
    allowedOrigin,
  }
}

function send(res, status, body, origin, allowedOrigin) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...corsHeaders(origin, allowedOrigin),
  })
  res.end(JSON.stringify(body))
}

function readNodeBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT_BYTES) {
        const error = new Error('body_too_large')
        error.status = 413
        req.pause()
        reject(error)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

export async function handleRelayRequest(req, res, runtime) {
  const origin = req.headers.origin || ''
  let url
  try {
    url = new URL(req.url ?? '/', 'http://farfield.local')
  } catch {
    return false
  }
  if (!isRelayPath(url.pathname) && req.method !== 'OPTIONS') return false
  if (req.method === 'OPTIONS' && !isRelayPath(url.pathname)) return false

  try {
    await runtime.ensureReady()
    if (req.method === 'OPTIONS') {
      send(res, 204, {}, origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      send(res, 200, { ok: true, vapidPublicKey: runtime.vapid.publicKey, rooms: runtime.rooms.size, timerSync: 1 }, origin, runtime.allowedOrigin)
      return true
    }

    const body = req.method === 'POST' ? await readNodeBody(req) : {}
    return await runtime.runExclusive(async () => {

    const auth = consistentRoomAuth(req.headers, url, body)
    if (!auth.ok) { send(res, 400, { error: 'inconsistent_room_auth' }, origin, runtime.allowedOrigin); return true }
    if (req.method === 'POST' && url.pathname === '/v1/rooms') {
      if (auth.roomId !== body.roomId || auth.token !== body.token) { send(res, 400, { error: 'inconsistent_room_auth' }, origin, runtime.allowedOrigin); return true }
      const now = Date.now()
      while (runtime.roomCreates.length && now - runtime.roomCreates[0] > 60_000) runtime.roomCreates.shift()
      if (runtime.roomCreates.length >= 30) {
        send(res, 429, { error: 'rate_limited' }, origin, runtime.allowedOrigin)
        return true
      }
      runtime.roomCreates.push(now)
      const created = createRoom(runtime.rooms, body.roomId, body.token)
      if (!created.ok) {
        send(res, created.status, { error: created.error }, origin, runtime.allowedOrigin)
        return true
      }
      if (runtime.persistRoom) await runtime.persistRoom(created.room)
      send(res, 200, { ok: true, roomId: body.roomId, created: created.created }, origin, runtime.allowedOrigin)
      return true
    }

    const authorized = authorizeRoom(runtime.rooms, auth.roomId, auth.token)
    if (!authorized.ok) {
      send(res, authorized.status, { error: authorized.error }, origin, runtime.allowedOrigin)
      return true
    }
    const room = authorized.room

    if (req.method === 'POST' && url.pathname === '/v1/timer-alert') {
      const result = claimTimerAlert(room, body)
      if (result.changed && runtime.persistRoom) await runtime.persistRoom(room)
      send(res, result.status, { claimed: result.claimed }, origin, runtime.allowedOrigin)
      return true
    }
    if (url.pathname === '/v1/timer') {
      if (req.method === 'GET') {
        send(res, 200, timerEnvelope(room), origin, runtime.allowedOrigin)
        return true
      }
      if (req.method === 'POST') {
        const result = applyTimer(room, body)
        if (result.changed && runtime.persistRoom) await runtime.persistRoom(room)
        send(res, result.status, result.body, origin, runtime.allowedOrigin)
        return true
      }
    }
    if (req.method === 'GET' && url.pathname === '/v1/lease') {
      send(res, 200, leaseEnvelope(room), origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'GET' && url.pathname === '/v1/peers') {
      send(res, 200, { peers: [...room.devices.values()] }, origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'GET' && url.pathname === '/v1/dispatch-log') {
      send(res, 200, { log: room.dispatchLog }, origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'GET' && url.pathname === '/v1/horizon') {
      send(res, 200, { alerts: room.horizon }, origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'POST' && url.pathname === '/v1/lease') {
      if (body.claim) {
        const result = claimRoomLease(room, body.device, body.claim)
        if (!result.ok) { send(res, 400, { error: 'invalid_lease_claim' }, origin, runtime.allowedOrigin); return true }
        if (runtime.persistRoom) await runtime.persistRoom(room)
        send(res, 200, result, origin, runtime.allowedOrigin)
        return true
      }
      if (body.device) room.devices.set(body.device.deviceId, body.device)
      if (body.lease && !room.timer && room.leaseProtocol !== 1) room.lease = body.lease
      if (runtime.persistRoom) await runtime.persistRoom(room)
      send(res, 200, leaseEnvelope(room), origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'POST' && url.pathname === '/v1/heartbeat') {
      if (body.from) room.devices.set(body.from.deviceId, body.from)
      if (body.lease && !room.timer && room.leaseProtocol !== 1) room.lease = body.lease
      if (runtime.persistRoom) await runtime.persistRoom(room)
      send(res, 200, leaseEnvelope(room), origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'POST' && url.pathname === '/v1/subscribe') {
      if (body.device) room.devices.set(body.device.deviceId, body.device)
      if (body.subscription && !isAllowedPushSubscription(body.subscription)) {
        send(res, 400, { error: 'invalid_subscription' }, origin, runtime.allowedOrigin)
        return true
      }
      if (body.device?.deviceId && body.subscription) {
        room.subscriptions.set(body.device.deviceId, {
          device: body.device,
          subscription: body.subscription,
        })
      }
      if (runtime.persistRoom) await runtime.persistRoom(room)
      send(res, 200, { ok: true }, origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'POST' && url.pathname === '/v1/horizon') {
      if (!timerRevisionMatches(room, body.timerRevision)) { send(res, 409, { error: 'timer_conflict' }, origin, runtime.allowedOrigin); return true }
      const result = applyHorizon(room, body.device, body.alerts)
      if (runtime.persistRoom) await runtime.persistRoom(room)
      send(res, 200, { ok: true, ...result }, origin, runtime.allowedOrigin)
      return true
    }
    if (req.method === 'POST' && url.pathname === '/v1/cancel') {
      if (!timerRevisionMatches(room, body.timerRevision)) { send(res, 409, { error: 'timer_conflict' }, origin, runtime.allowedOrigin); return true }
      room.horizon = []
      if (runtime.persistRoom) await runtime.persistRoom(room)
      send(res, 200, { ok: true }, origin, runtime.allowedOrigin)
      return true
    }

    send(res, 404, { error: 'not_found' }, origin, runtime.allowedOrigin)
    return true
    })
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400
    send(res, status, { error: error instanceof Error ? error.message : 'bad_request' }, origin, runtime.allowedOrigin)
    if (status === 413) req.destroy()
    return true
  }
}
