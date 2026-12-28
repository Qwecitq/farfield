import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import worker, { FarfieldRoom } from './worker.mjs'
import { createRelayRuntime, handleRelayRequest } from './relayHttp.mjs'
import { RelaySyncTransport } from '../src/platform/relaySync.ts'
import { DeviceLeaseCoordinator } from '../src/core/coordinator.ts'
import { RoomTimerClient } from '../src/platform/roomTimerSync.ts'
import { materializeRoomSession, sharedSession } from '../src/core/roomTimer.ts'
import { BUILTIN_PROFILES } from '../src/core/profiles.ts'
import { applyProfile, createIdleSession, pauseSession, remainingForDisplay, resetSession, resumeSession, skipBreak, snoozeBreak, startSession, tickSession } from '../src/core/session.ts'
import { generateHorizon } from '../src/core/horizon.ts'
import { serializeRoom, reviveRoom } from './relayStore.mjs'
import { reserveTimerPush } from './timerCore.mjs'
import { sendWebPush } from './webpushCrypto.mjs'
vi.mock('./webpushCrypto.mjs', async (original) => ({ ...await original(), sendWebPush: vi.fn(async()=>{}) }))

const epoch = 1_800_000_000_000
const room = { relayUrl: 'https://relay.example', roomId: 'room_sync1', roomToken: 'room_token_12345678' }
const otherRoom = { ...room, roomId: 'room_sync2', roomToken: 'room_token_87654321' }

// Independent clients cross this request boundary. No shared browser storage,
// BroadcastChannel or localStorage participates; the only common state is the
// actual Worker Durable Object simulated storage, including eviction/revival.
function harness() {
  const stores = new Map(), instances = new Map()
  let puts = 0
  const env = { ALLOWED_ORIGIN: 'https://qwecitq.github.io', ROOMS: {
    idFromName: (id) => id,
    get(id) {
      if (!stores.has(id)) stores.set(id, new Map())
      if (!instances.has(id)) {
        instances.set(id, new FarfieldRoom({ storage: {
          async get(key) { return structuredClone(stores.get(id).get(key)) },
          async put(key, value) { puts += 1; stores.get(id).set(key, structuredClone(value)) },
          async setAlarm(at) { stores.get(id).set('alarm', at) },
          async deleteAlarm() { stores.get(id).delete('alarm') },
        } }, env))
      }
      return instances.get(id)
    },
  } }
  return { fetcher: (url, init) => worker.fetch(new Request(url, init), env), stores, instances, get puts() { return puts } }
}
const headers = (auth = room) => ({ 'content-type': 'application/json', authorization: `Bearer ${auth.roomToken}`, 'x-room-id': auth.roomId })
async function register(fetcher, auth = room) {
  expect((await fetcher(auth.relayUrl + '/v1/rooms', { method: 'POST', headers: headers(auth), body: JSON.stringify({ roomId: auth.roomId, token: auth.roomToken }) })).status).toBe(200)
}
function observed(result) {
  expect(['ok', 'conflict']).toContain(result.status)
  return result.observation
}
function revive(result, local, time) {
  const obs = observed(result)
  expect(obs.envelope.timer).not.toBeNull()
  return materializeRoomSession(obs.envelope.timer, obs.offsetMs, local, time)
}
afterEach(() => vi.useRealTimers())

describe('shared timer through actual Worker entrypoint', () => {
 it('late join, different clock offsets, pause/resume, preset, snooze, skip, reset, reconnect and no tick writes', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(epoch)
  const h = harness()
  await register(h.fetcher); await register(h.fetcher, otherRoom)
  const macNow = () => Date.now() + 90_000, phoneNow = () => Date.now() - 45_000
  const mac = new RoomTimerClient(room, h.fetcher, macNow), phone = new RoomTimerClient(room, h.fetcher, phoneNow)
  const deskPrivate = createIdleSession(BUILTIN_PROFILES[0], 'private desktop notes')
  const phonePrivate = createIdleSession(BUILTIN_PROFILES[0], 'private phone notes')
  expect(observed(await mac.read()).envelope.timer).toBeNull()
  let a = startSession(deskPrivate, macNow())
  a = revive(await mac.write(0, a, macNow()), a, macNow())
  vi.setSystemTime(epoch + 5000)
  let b = revive(await phone.read(), phonePrivate, phoneNow())
  expect(a.sessionId).toBe(b.sessionId)
  expect(b.phase).toBe('focus')
  expect(remainingForDisplay(a, macNow())).toBe(remainingForDisplay(b, phoneNow()))
  expect(remainingForDisplay(b, phoneNow())).toBe(1_195_000)
  expect(b.taskLabel).toBe('private phone notes')
  expect(JSON.stringify(h.stores.get(room.roomId).get('room').timer)).not.toContain('private desktop notes')
  expect(JSON.stringify(h.stores.get(room.roomId).get('room').timer)).not.toContain('breaks')
  const writes = h.puts
  for (let i = 0; i < 100; i++) { a = tickSession(a, macNow()); b = tickSession(b, phoneNow()) }
  await phone.read()
  expect(h.puts).toBe(writes)

  b = revive(await phone.write(1, pauseSession(b, phoneNow()), phoneNow()), b, phoneNow())
  a = revive(await mac.read(), a, macNow())
  expect(a.phase).toBe('paused')
  vi.setSystemTime(epoch + 10_000)
  expect(remainingForDisplay(a, macNow())).toBe(1_195_000)
  expect(remainingForDisplay(b, phoneNow())).toBe(1_195_000)
  expect(h.stores.get(room.roomId).get('room').horizon).toEqual([])
  expect(h.stores.get(room.roomId).has('alarm')).toBe(false)
  const stale = await mac.write(1, startSession(a, macNow()), macNow())
  expect(stale.status).toBe('conflict')
  expect(observed(stale).envelope.timer.revision).toBe(2)

  a = revive(await mac.write(2, resumeSession(a, macNow()), macNow()), a, macNow())
  b = revive(await phone.read(), b, phoneNow())
  expect(b.phase).toBe('focus')
  const preset = { ...BUILTIN_PROFILES[1], id: 'shared_custom', name: 'Shared reading', description: 'private preset note' }
  a = revive(await mac.write(3, applyProfile(a, preset), macNow()), a, macNow())
  b = revive(await phone.read(), b, phoneNow())
  expect(b.profile.name).toBe('Shared reading')
  expect(b.profile.microIntervalMin).toBe(25)
  expect(b.profile.description).toBe('')
  expect(b.clock.durationMs).toBe(1_200_000)
  vi.setSystemTime(epoch + 1_206_000)
  h.instances.delete(room.roomId)
  b = revive(await new RoomTimerClient(room, h.fetcher, phoneNow).read(), b, phoneNow())
  a = tickSession(a, macNow())
  expect(a.phase).toBe('micro_break')
  expect(b.phase).toBe('micro_break')
  expect(remainingForDisplay(a, macNow())).toBe(remainingForDisplay(b, phoneNow()))
  b = revive(await phone.write(4, snoozeBreak(b, phoneNow(), 2), phoneNow()), b, phoneNow())
  a = revive(await mac.read(), a, macNow())
  expect(a.phase).toBe('snoozed')
  expect(remainingForDisplay(a, macNow())).toBe(120_000)
  vi.setSystemTime(epoch + 1_327_000)
  a = tickSession(a, macNow())
  expect(a.phase).toBe('micro_break')
  a = revive(await mac.write(5, skipBreak(a, macNow()), macNow()), a, macNow())
  b = revive(await phone.read(), b, phoneNow())
  expect(b.phase).toBe('focus')
  b = revive(await phone.write(6, resetSession(b, phoneNow()).state, phoneNow()), b, phoneNow())
  a = revive(await mac.read(), a, macNow())
  expect(a.phase).toBe('idle')
  expect(b.phase).toBe('idle')
  expect(a.profile.id).toBe('shared_custom')
  expect(remainingForDisplay(b, phoneNow())).toBe(25 * 60_000)
  expect(observed(await new RoomTimerClient(otherRoom, h.fetcher).read()).envelope.timer).toBeNull()
 })
 it('rejects malformed/unauthorized/racing writes and protects the notification horizon from stale clients', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(epoch)
  const h = harness(); await register(h.fetcher)
  const start = startSession(createIdleSession(BUILTIN_PROFILES[0]), epoch)
  const raw = { baseRevision: 0, operationId: 'op_a', capturedAt: epoch, session: sharedSession(start), alerts: generateHorizon(start, { now: epoch }).alerts }
  const post = (body, auth = room, path = '/v1/timer') => h.fetcher(auth.relayUrl + path, { method: 'POST', headers: headers(auth), body: JSON.stringify(body) })
  expect((await post(raw, { ...room, roomToken: 'wrong' })).status).toBe(403)
  expect((await h.fetcher(room.relayUrl + '/v1/timer', { headers: { 'x-room-id': room.roomId } })).status).toBe(401)
  expect((await post({ ...raw, session: { ...raw.session, clock: { ...raw.session.clock, runningSince: String(epoch) } } })).status).toBe(400)
  expect((await post({ ...raw, session: { ...raw.session, profile: { ...raw.session.profile, microIntervalMin: -1 } } })).status).toBe(400)
  const [one, two] = await Promise.all([post(raw), post({ ...raw, operationId: 'op_b' })])
  expect([one.status, two.status].sort()).toEqual([200, 409])
  const accepted = await (one.status === 200 ? one : two).json()
  const retry = await post({ ...raw, operationId: accepted.timer.operationId })
  expect(retry.status).toBe(200); expect((await retry.json()).timer.revision).toBe(1)
  const device = { deviceId: 'desktop', name: 'Mac', platform: 'macos', shell: 'web' }
  const claimLease = await post({ device, claim: { inputAgeMs: 0, manual: false } }, room, '/v1/lease')
  const { lease } = await claimLease.json()
  expect(lease.expiresAt).toBe(epoch + 15000)
  const claim = { timerRevision: 1, deviceId: 'desktop', sessionId: start.sessionId, kind: 'micro', cue: 'start', eventAt: epoch, operationId: 'alert_op_1' }
  const claims = await Promise.all([post(claim, room, '/v1/timer-alert'), post({ ...claim, operationId: 'alert_op_2' }, room, '/v1/timer-alert')])
  expect((await Promise.all(claims.map((r) => r.json()))).map((r) => r.claimed).sort()).toEqual([false, true])
  expect((await (await post({ ...claim, deviceId: 'phone' }, room, '/v1/timer-alert')).json()).claimed).toBe(false)
  const claimedRoom = h.stores.get(room.roomId).get('room')
  const holder = { deviceId:'desktop' }
  expect(reserveTimerPush(claimedRoom, { kind:'micro', fireAt:epoch }, holder)).toBe(false)
  expect(reserveTimerPush(claimedRoom, { kind:'micro', fireAt:epoch + 20000, cue:'return' }, holder)).toBe(true)
  expect(reserveTimerPush(claimedRoom, { kind:'micro', fireAt:epoch + 20000, cue:'return' }, holder)).toBe(false)
  expect((await post({ ...claim, timerRevision: 0 }, room, '/v1/timer-alert')).status).toBe(409)
  const oldHorizon = structuredClone(h.stores.get(room.roomId).get('room').horizon)
  expect((await post({ device: { deviceId: 'desktop' }, alerts: [] }, room, '/v1/horizon')).status).toBe(409)
  expect((await post({ device: { deviceId: 'desktop' }, alerts: [], timerRevision: 0 }, room, '/v1/horizon')).status).toBe(409)
  expect((await post({}, room, '/v1/cancel')).status).toBe(409)
  const follower = await post({ device: { deviceId: 'phone' }, alerts: [], timerRevision: 1 }, room, '/v1/horizon')
  expect(await follower.json()).toMatchObject({ accepted: false })
  expect(h.stores.get(room.roomId).get('room').horizon).toEqual(oldHorizon)
  const paused = pauseSession(start, epoch)
  expect((await post({ ...raw, baseRevision: 1, operationId: 'op_pause', session: sharedSession(paused), alerts: [] })).status).toBe(200)
  expect(h.stores.get(room.roomId).get('room').horizon).toEqual([])
  expect(h.stores.get(room.roomId).get('room').lease).toEqual(lease)
 })

 it('actual alarm reserves a single push, rejects replay, and suppresses a previously foreground-claimed event', async () => {
  vi.useFakeTimers({ toFake:['Date'] }); vi.setSystemTime(epoch)
  vi.mocked(sendWebPush).mockClear()
  const h=harness(); await register(h.fetcher)
  const client=new RoomTimerClient(room,h.fetcher)
  const s=startSession(createIdleSession(BUILTIN_PROFILES[0]),epoch)
  expect((await client.write(0,s,epoch)).status).toBe('ok')
  const post=(path,body)=>h.fetcher(room.relayUrl+path,{method:'POST',headers:headers(room),body:JSON.stringify(body)})
  for (const deviceId of ['phone','other_phone']) {
   expect((await post('/v1/subscribe',{ device:{deviceId,name:deviceId,platform:'ios',shell:'pwa'},subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/'+deviceId,keys:{p256dh:'mock',auth:'mock'}} })).status).toBe(200)
  }
  const [first,second]=h.stores.get(room.roomId).get('room').horizon
  vi.setSystemTime(first.fireAt)
  await h.instances.get(room.roomId).alarm()
  expect(sendWebPush).toHaveBeenCalledTimes(1)
  const submitted=JSON.parse(vi.mocked(sendWebPush).mock.calls[0][1])
  expect(submitted.roomTimer).toMatchObject({roomId:room.roomId,revision:1,sessionId:s.sessionId,fireAt:first.fireAt})
  const device={deviceId:'phone',name:'Phone',platform:'ios',shell:'pwa'}
  await post('/v1/lease',{device,claim:{inputAgeMs:0,manual:true}})
  await post('/v1/horizon',{device,alerts:[first,second],timerRevision:1})
  expect(h.stores.get(room.roomId).get('room').horizon.map(a=>a.id)).toEqual([second.id])
  await h.instances.get(room.roomId).alarm()
  expect(sendWebPush).toHaveBeenCalledTimes(1)
  vi.setSystemTime(second.fireAt)
  await post('/v1/lease',{device,claim:{inputAgeMs:0,manual:true}})
  const claimed=await post('/v1/timer-alert',{timerRevision:1,deviceId:'phone',sessionId:s.sessionId,kind:second.kind,cue:second.cue ?? 'start',eventAt:second.fireAt,operationId:'test_fg_claim'})
  expect(await claimed.json()).toMatchObject({claimed:true})
  h.instances.delete(room.roomId)
  await h.fetcher(room.relayUrl+'/v1/timer',{headers:headers(room)})
  await h.instances.get(room.roomId).alarm()
  expect(sendWebPush).toHaveBeenCalledTimes(1)
  expect(h.stores.get(room.roomId).get('room').horizon).toEqual([])
 })


 it('retains the same foreground claim operation after losing two responses',async()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(epoch)
  const h=harness();await register(h.fetcher)
  const s=startSession(createIdleSession(BUILTIN_PROFILES[0]),epoch)
  const device={deviceId:'desk',name:'Desk',platform:'macos',shell:'web'}
  let attempts=0
  const ids=[]
  const client=new RoomTimerClient(room,async(url,init)=>{
   const response=await h.fetcher(url,init)
   if(url.endsWith('/v1/timer-alert')){
    ids.push(JSON.parse(init.body).operationId)
    if (++attempts<=2) throw new Error('response lost after persisted claim')
   }
   return response
  })
  expect((await client.write(0,s,epoch)).status).toBe('ok')
  await h.fetcher(room.relayUrl+'/v1/lease',{method:'POST',headers:headers(room),body:JSON.stringify({device,claim:{inputAgeMs:0,manual:true}})})
  const input={timerRevision:1,deviceId:'desk',sessionId:s.sessionId,kind:'micro',cue:'start',eventAt:epoch}
  expect(await client.claimAlert(input)).toBeNull()
  expect(await client.claimAlert(input)).toBe(true)
  expect(new Set(ids).size).toBe(1)
  expect(await new RoomTimerClient(room,h.fetcher).claimAlert(input)).toBe(false)
 })

 it('rejects mismatched victim-room registration even after Durable Object eviction', async () => {
  vi.useFakeTimers({ toFake:['Date'] }); vi.setSystemTime(epoch)
  const h = harness(); await register(h.fetcher)
  const client = new RoomTimerClient(room,h.fetcher)
  const s = startSession(createIdleSession(BUILTIN_PROFILES[0]),epoch)
  expect((await client.write(0,s,epoch)).status).toBe('ok')
  const attacked = await h.fetcher(room.relayUrl+'/v1/rooms', { method:'POST', headers:headers(room),
   body:JSON.stringify({ roomId:otherRoom.roomId,token:otherRoom.roomToken }) })
  expect(attacked.status).toBe(400)
  h.instances.delete(room.roomId)
  expect(observed(await client.read()).envelope.timer.revision).toBe(1)
  expect(h.stores.get(room.roomId).get('room').roomId).toBe(room.roomId)
 })
 it('server-authoritative real coordinator lease is correct on +/- clock skew and stale legacy writes', async () => {
  vi.useFakeTimers({ toFake:['Date'] }); vi.setSystemTime(epoch)
  const h = harness(); await register(h.fetcher)
  const macNow=()=>Date.now()+90000, phoneNow=()=>Date.now()-45000
  const macDevice={deviceId:'desk',name:'Mac',platform:'macos',shell:'web'}
  const phoneDevice={deviceId:'phone',name:'iPhone',platform:'ios',shell:'pwa'}
  const macTransport=new RelaySyncTransport(macDevice,room,h.fetcher,macNow)
  const phoneTransport=new RelaySyncTransport(phoneDevice,room,h.fetcher,phoneNow)
  const mac=new DeviceLeaseCoordinator(macDevice,macTransport), phone=new DeviceLeaseCoordinator(phoneDevice,phoneTransport)
  try {
   mac.noteInput(macNow()); phone.noteInput(phoneNow())
   expect((await phone.heartbeat(phoneNow())).role).toBe('primary')
   expect(h.stores.get(room.roomId).get('room').lease.expiresAt).toBe(epoch+15000)
   expect((await mac.heartbeat(macNow())).role).toBe('primary')
   expect((await phone.heartbeat(phoneNow())).role).toBe('follower')
   expect(h.stores.get(room.roomId).get('room').lease.holderId).toBe('desk')
   expect(h.stores.get(room.roomId).get('room').lease.expiresAt).toBe(epoch+15000)
   const epochBefore=h.stores.get(room.roomId).get('room').lease.epoch
   expect((await phone.takeControl(phoneNow())).role).toBe('primary')
   expect(h.stores.get(room.roomId).get('room').lease.epoch).toBe(epochBefore+1)
   expect(h.stores.get(room.roomId).get('room').lease.expiresAt).toBe(epoch+15000)
   const legacy=await h.fetcher(room.relayUrl+'/v1/lease',{method:'POST',headers:headers(),body:JSON.stringify({device:macDevice,lease:{holderId:'desk',expiresAt:epoch+999999}})})
   expect(legacy.status).toBe(200)
   expect(h.stores.get(room.roomId).get('room').lease.holderId).toBe('phone')
  } finally{mac.stop();phone.stop();macTransport.dispose();phoneTransport.dispose()}
 })
 it('distinguishes offline, legacy, and rejected relays', async () => {
  const unavailable = new RoomTimerClient(room, async () => { throw new Error('offline') })
  expect(await unavailable.read()).toEqual({ status: 'unavailable' })
  expect(await new RoomTimerClient(room, async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })).read()).toEqual({ status: 'unsupported' })
  expect(await new RoomTimerClient(room, async () => new Response(JSON.stringify({ error: 'invalid_room_token' }), { status: 403 })).read()).toEqual({ status: 'rejected' })
 })
})

describe('same timer protocol on actual local HTTP relay', () => {
 it('concurrent writes serialize and persisted timer survives revival', async () => {
  const persisted = new Map()
  const runtime = createRelayRuntime({ vapid: { publicKey: 'test-public', privateKey: 'test-private' },
   persistRoom: async (r) => { persisted.set(r.roomId, structuredClone(serializeRoom(r))) } })
  const server = createServer((req, res) => { void handleRelayRequest(req, res, runtime) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
   const auth = { ...room, relayUrl: 'http://127.0.0.1:' + server.address().port }
   await register(fetch, auth)
   const a = new RoomTimerClient(auth), b = new RoomTimerClient(auth)
   expect(observed(await a.read()).envelope.timer).toBeNull()
   const t = Date.now(), s = startSession(createIdleSession(BUILTIN_PROFILES[0]), t)
   const results = await Promise.all([a.write(0, s, t), b.write(0, s, t)])
   expect(results.map((r) => r.status).sort()).toEqual(['conflict', 'ok'])
   expect(observed(await b.read()).envelope.timer.revision).toBe(1)
   const attack=await fetch(auth.relayUrl+'/v1/rooms',{method:'POST',headers:headers(auth),body:JSON.stringify({roomId:otherRoom.roomId,token:otherRoom.roomToken})})
   expect(attack.status).toBe(400)
   expect(runtime.rooms.has(otherRoom.roomId)).toBe(false)
   runtime.rooms.set(auth.roomId, reviveRoom(persisted.get(auth.roomId)))
   expect(observed(await b.read()).envelope.timer.revision).toBe(1)
   expect(runtime.rooms.get(auth.roomId).horizon.length).toBeGreaterThan(0)
  } finally { await new Promise((resolve) => server.close(resolve)) }
 })
})
