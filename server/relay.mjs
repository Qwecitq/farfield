import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
} from './relayCore.mjs'
import { generateVapidKeys, isAllowedPushSubscription, sendWebPush } from './webpushCrypto.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(root, 'server/.data')
const vapidPath = join(dataDir, 'vapid.json')
const port = Number(process.env.FARFIELD_RELAY_PORT || 8787)
const allowedOrigin = process.env.ALLOWED_ORIGIN || ''
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:farfield@localhost'

mkdirSync(dataDir, { recursive: true })

async function loadVapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
    }
  }
  if (existsSync(vapidPath)) return JSON.parse(readFileSync(vapidPath, 'utf8'))
  const keys = await generateVapidKeys()
  writeFileSync(vapidPath, JSON.stringify(keys, null, 2))
  return keys
}

const vapid = await loadVapid()
const rooms = createRoomStore()
const roomCreates = []

function send(res, status, body, origin) {
  res.writeHead(status, {
    'content-type': 'application/json',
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

async function dispatchRoom(room) {
  const now = Date.now()
  const { due, remaining } = dueAlerts(room, now)
  if (due.length === 0) return
  const targets = dispatchTargets(room, now)
  for (const alert of due) {
    if (targets.length === 0) {
      room.dispatchLog.unshift({
        at: now,
        alertId: alert.id,
        delivered: false,
        reason: 'no_subscription',
      })
      continue
    }
    for (const target of targets) {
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
}

setInterval(() => {
  for (const room of rooms.values()) void dispatchRoom(room)
}, 1000)

const server = createServer(async (req, res) => {
  const origin = req.headers.origin || ''
  if (!req.url) return send(res, 400, { error: 'missing_url' }, origin)
  if (req.method === 'OPTIONS') return send(res, 204, {}, origin)

  const url = new URL(req.url, `http://127.0.0.1:${port}`)

  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, vapidPublicKey: vapid.publicKey, rooms: rooms.size }, origin)
    }

    const body = req.method === 'POST' ? await readNodeBody(req) : {}

    if (req.method === 'POST' && url.pathname === '/v1/rooms') {
      const now = Date.now()
      while (roomCreates.length && now - roomCreates[0] > 60_000) roomCreates.shift()
      if (roomCreates.length >= 30) return send(res, 429, { error: 'rate_limited' }, origin)
      roomCreates.push(now)
      const created = createRoom(rooms, body.roomId, body.token)
      if (!created.ok) return send(res, created.status, { error: created.error }, origin)
      return send(res, 200, { ok: true, roomId: body.roomId, created: created.created }, origin)
    }

    const auth = extractRoomAuth(req.headers, url)
    const roomId = auth.roomId || body.roomId
    const token = auth.token || body.token
    const authorized = authorizeRoom(rooms, roomId, token)
    if (!authorized.ok) return send(res, authorized.status, { error: authorized.error }, origin)
    const room = authorized.room

    if (req.method === 'GET' && url.pathname === '/v1/lease') {
      return send(res, 200, { lease: leaseActive(room) }, origin)
    }
    if (req.method === 'GET' && url.pathname === '/v1/peers') {
      return send(res, 200, { peers: [...room.devices.values()] }, origin)
    }
    if (req.method === 'GET' && url.pathname === '/v1/dispatch-log') {
      return send(res, 200, { log: room.dispatchLog }, origin)
    }
    if (req.method === 'GET' && url.pathname === '/v1/horizon') {
      return send(res, 200, { alerts: room.horizon }, origin)
    }
    if (req.method === 'POST' && url.pathname === '/v1/lease') {
      if (body.device) room.devices.set(body.device.deviceId, body.device)
      if (body.lease) room.lease = body.lease
      return send(res, 200, { lease: leaseActive(room) }, origin)
    }
    if (req.method === 'POST' && url.pathname === '/v1/heartbeat') {
      if (body.from) room.devices.set(body.from.deviceId, body.from)
      if (body.lease) room.lease = body.lease
      return send(res, 200, { lease: leaseActive(room) }, origin)
    }
    if (req.method === 'POST' && url.pathname === '/v1/subscribe') {
      if (body.device) room.devices.set(body.device.deviceId, body.device)
      if (body.subscription && !isAllowedPushSubscription(body.subscription)) {
        return send(res, 400, { error: 'invalid_subscription' }, origin)
      }
      if (body.device?.deviceId && body.subscription) {
        room.subscriptions.set(body.device.deviceId, {
          device: body.device,
          subscription: body.subscription,
        })
      }
      return send(res, 200, { ok: true }, origin)
    }
    if (req.method === 'POST' && url.pathname === '/v1/horizon') {
      const result = applyHorizon(room, body.device, body.alerts)
      return send(res, 200, { ok: true, ...result }, origin)
    }
    if (req.method === 'POST' && url.pathname === '/v1/cancel') {
      room.horizon = []
      return send(res, 200, { ok: true }, origin)
    }

    return send(res, 404, { error: 'not_found' }, origin)
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400
    send(res, status, { error: error instanceof Error ? error.message : 'bad_request' }, origin)
    if (status === 413) req.destroy()
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Farfield relay listening on http://127.0.0.1:${port}`)
})

export { rooms, dispatchRoom }
