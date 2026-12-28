import { sql } from './db.mjs'
import { generateVapidKeys } from './webpushCrypto.mjs'

export function serializeRoom(room) {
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

export function reviveRoom(saved) {
  return {
    roomId: saved.roomId,
    token: saved.token,
    lease: saved.lease ?? null,
    leaseProtocol: saved.leaseProtocol ?? 0,
    timer: saved.timer ?? null,
    timerAlertClaims: saved.timerAlertClaims ?? [],
    devices: new Map(saved.devices || []),
    subscriptions: new Map(saved.subscriptions || []),
    horizon: saved.horizon || [],
    dispatchLog: saved.dispatchLog || [],
  }
}

export async function loadPersistedVapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
    }
  }
  const rows = await sql('select value from relay_settings where key = $1', ['vapid'])
  if (rows[0]?.value) return JSON.parse(rows[0].value)
  const keys = await generateVapidKeys()
  await sql(
    `insert into relay_settings (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value`,
    ['vapid', JSON.stringify(keys)],
  )
  return keys
}

export async function loadPersistedRooms(store) {
  const rows = await sql('select room_id, token, state from relay_rooms')
  for (const row of rows) {
    const saved = JSON.parse(row.state)
    store.set(row.room_id, reviveRoom({ ...saved, roomId: row.room_id, token: row.token }))
  }
}

export async function persistRoom(room) {
  await sql(
    `insert into relay_rooms (room_id, token, state, updated_at)
     values ($1, $2, $3, $4)
     on conflict (room_id) do update set token = excluded.token, state = excluded.state, updated_at = excluded.updated_at`,
    [room.roomId, room.token, JSON.stringify(serializeRoom(room)), Date.now()],
  )
}
