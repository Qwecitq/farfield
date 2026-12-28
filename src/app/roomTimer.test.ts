import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { FarfieldRoom } from '../../server/worker.mjs'
import { useFarfield } from './useFarfield.ts'
import { defaultStore, saveStore } from '../core/persistence.ts'
import { BUILTIN_PROFILES } from '../core/profiles.ts'
import { createIdleSession, pauseSession, practiceEyeRest, resumeSession, startSession } from '../core/session.ts'
import { materializeRoomSession } from '../core/roomTimer.ts'
import { RoomTimerClient } from '../platform/roomTimerSync.ts'
import { playChime } from '../audio/chime.ts'
import * as audio from '../audio/chime.ts'
vi.mock('../audio/chime.ts', async (original) => ({ ...await original<object>(), playChime: vi.fn(async()=>{}) }))

const auth = { relayUrl: 'https://relay.example', roomId: 'room_entrypoint', roomToken: 'timer_test_token_1234' }

function terminalRelay() {
  const rooms = new Map<string, FarfieldRoom>()
  let online = true
  let writes = 0
  let holdClaim: Promise<void> | null = null
  let initialFailures=0
  let missingTimerReads=0
  const registrations:string[]=[]
  const requests: Array<{url:string;token:string|null}> = []
  const env = { ALLOWED_ORIGIN:'http://localhost:3000', ROOMS: {
    idFromName: (name: string) => name,
    get(name: string) {
      if (!rooms.has(name)) {
        const data = new Map()
        rooms.set(name, new FarfieldRoom({ storage: {
          async get(key: string) { return structuredClone(data.get(key)) },
          async put(key: string, value: unknown) { data.set(key, structuredClone(value)) },
          async setAlarm() {}, async deleteAlarm() {},
        } }, env))
      }
      return rooms.get(name)
    },
  } }
  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? String(input) : input.url
    requests.push({url,token:new Headers(init?.headers).get('authorization')})
    if (url.startsWith('/api/metrics')) return new Response('{}',{ status:202 })
    if (!online) throw new Error('test offline')
    if (url.endsWith('/v1/rooms') && init?.method==='POST') registrations.push(JSON.parse(String(init.body)).roomId)
    if (url.endsWith('/v1/timer') && init?.method === 'GET' && missingTimerReads > 0) {
      missingTimerReads-=1;return new Response(JSON.stringify({error:'not_found'}),{status:404})
    }
    if (url.endsWith('/v1/timer') && init?.method === 'GET' && initialFailures > 0) {
      initialFailures-=1
      throw new Error('test transient connection failure')
    }
    if (url.endsWith('/v1/timer') && init?.method === 'POST') writes += 1
    const response = await worker.fetch(new Request(url, init), env)
    if (url.endsWith('/v1/timer-alert') && holdClaim) await holdClaim
    return response
  }
  return { fetcher, requests, registrations, failMissingTimerReads:(n:number)=>{missingTimerReads=n}, failInitialReads: (n:number)=>{initialFailures=n}, setHoldClaim: (value: Promise<void> | null) => { holdClaim = value }, setOnline: (value: boolean) => { online = value }, get writes() { return writes } }
}

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); window.history.replaceState({},'','/') })
describe('Farfield application hook room synchronization', () => {
 it('real app controls communicate through relay to an independent remote client, not local tab storage', async () => {
  const remote = terminalRelay()
  vi.stubGlobal('fetch', remote.fetcher)
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })))
  const store = defaultStore()
  saveStore({ ...store, settings: { ...store.settings, ...auth, lastTaskLabel: 'separate local label' } })
  const create = await remote.fetcher(auth.relayUrl+'/v1/rooms', {
   method:'POST', headers:{'content-type':'application/json','x-room-id':auth.roomId},
   body: JSON.stringify({ roomId:auth.roomId, token:auth.roomToken }),
  })
  expect(create.status).toBe(200)
  const independent = new RoomTimerClient(auth,remote.fetcher)
  const at=Date.now(), remoteState=startSession(createIdleSession(BUILTIN_PROFILES[0], 'private other device'),at)
  expect((await independent.write(0,remoteState,at)).status).toBe('ok')
  const hook=renderHook(()=>useFarfield())
  try {
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   await waitFor(()=>expect(hook.result.current.session.sessionId).toBe(remoteState.sessionId))
   expect(hook.result.current.session.taskLabel).toBe('separate local label')
   await act(async()=>hook.result.current.floatAction('focus',hook.result.current.floatActionToken))
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('paused'))
   const writesAfterPause=remote.writes
   await act(async()=>hook.result.current.floatAction('focus',hook.result.current.floatActionToken))
   expect(remote.writes).toBe(writesAfterPause)
   const paused=await independent.read()
   expect(paused.status).toBe('ok')
   if(paused.status!=='ok'||!paused.observation.envelope.timer) throw new Error('missing paused state')
   expect(paused.observation.envelope.timer.session.phase).toBe('paused')
   const previous=materializeRoomSession(paused.observation.envelope.timer,paused.observation.offsetMs,remoteState,Date.now())
   expect((await independent.write(paused.observation.envelope.timer.revision,resumeSession(previous,Date.now()),Date.now())).status).toBe('ok')
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('focus'),{ timeout:4000 })
   const numWrites=remote.writes
   await act(async()=>window.dispatchEvent(new Event('online')))
   expect(remote.writes).toBe(numWrites)
   // Losing a relay never changes the shared timer or queues an old command.
   remote.setOnline(false)
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('offline'),{ timeout:4000 })
   await act(async()=>hook.result.current.floatAction('focus',hook.result.current.floatActionToken))
   expect(hook.result.current.session.phase).toBe('focus')
   expect(remote.writes).toBe(numWrites)
   remote.setOnline(true)
   const current=await independent.read()
   if(current.status!=='ok'||!current.observation.envelope.timer) throw new Error('missing current state')
   const state=materializeRoomSession(current.observation.envelope.timer,current.observation.offsetMs,remoteState,Date.now())
   const now=Date.now()
   await independent.write(current.observation.envelope.timer.revision,pauseSession(state,now),now)
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('paused'),{ timeout:4000 })
   expect(hook.result.current.roomSyncStatus).toBe('synced')
   await act(async()=>hook.result.current.reset())
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('idle'))
   expect((await independent.read()).status).toBe('ok')
  } finally { hook.unmount() }
 })
 it('rejects an old display token when a new same-phase session or room revision replaces it',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl}})
  await remote.fetcher(auth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':auth.roomId},body:JSON.stringify({roomId:auth.roomId,token:auth.roomToken})})
  const independent=new RoomTimerClient(auth,remote.fetcher)
  const at=Date.now(), first=startSession(createIdleSession(BUILTIN_PROFILES[0]),at)
  const seeded=await independent.write(0,first,at)
  if(seeded.status!=='ok'||!seeded.observation.envelope.timer)throw new Error('missing seeded timer')
  const hook=renderHook(()=>useFarfield())
  try {
   await waitFor(()=>expect(hook.result.current.session.sessionId).toBe(first.sessionId))
   const oldToken=hook.result.current.floatActionToken
   const second=startSession(createIdleSession(BUILTIN_PROFILES[0]),Date.now())
   await independent.write(seeded.observation.envelope.timer.revision,second,Date.now())
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.session.sessionId).toBe(second.sessionId))
   expect(hook.result.current.floatActionToken).not.toBe(oldToken)
   const writes=remote.writes
   await act(async()=>hook.result.current.floatAction('focus',oldToken))
   expect(remote.writes).toBe(writes)
   expect(hook.result.current.session.phase).toBe('focus')
   await act(async()=>hook.result.current.floatAction('focus',hook.result.current.floatActionToken))
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('paused'))
   // A same-phase canonical revision is also a new action context.
   const pausedToken=hook.result.current.floatActionToken
   const latest=await independent.read()
   if(latest.status!=='ok'||!latest.observation.envelope.timer)throw new Error('missing revision')
   const state=materializeRoomSession(latest.observation.envelope.timer,latest.observation.offsetMs,second,Date.now())
   await independent.write(latest.observation.envelope.timer.revision,state,Date.now())
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.floatActionToken).not.toBe(pausedToken))
   const after=remote.writes
   await act(async()=>hook.result.current.floatAction('paused',pausedToken))
   expect(remote.writes).toBe(after)
  } finally {hook.unmount()}
 })
 it('rejects an idle floating Start if a different idle room is joined during audio unlock',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  const other={...auth,roomId:'room_other_idle',roomToken:'other_idle_token_1234'}
  for(const room of [auth,other]){
   await remote.fetcher(room.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':room.roomId},body:JSON.stringify({roomId:room.roomId,token:room.roomToken})})
   await new RoomTimerClient(room,remote.fetcher).write(0,createIdleSession(BUILTIN_PROFILES[0]),Date.now())
  }
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl}})
  const hook=renderHook(()=>useFarfield())
  let release=()=>{}
  let start:Promise<void>|undefined
  const audioDelay=vi.spyOn(audio,'unlockAudio').mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve}))
  try {
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   const initialToken=hook.result.current.floatActionToken
   // Start intentionally remains pending while a user joins another room.
   act(()=>{start=hook.result.current.floatAction('idle',initialToken)})
   expect(audioDelay).toHaveBeenCalled()
   await act(async()=>hook.result.current.joinPairing(other.roomId,other.roomToken,other.relayUrl))
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   await waitFor(()=>expect(hook.result.current.floatTimerUncertain).toBe(false))
   expect(hook.result.current.floatActionToken).not.toBe(initialToken)
   const writes=remote.writes
   await act(async()=>{release();await start})
   expect(remote.writes).toBe(writes)
   expect(hook.result.current.session.phase).toBe('idle')
   await act(async()=>hook.result.current.floatAction('idle',hook.result.current.floatActionToken))
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('focus'))
   const read=await new RoomTimerClient(other,remote.fetcher).read()
   expect(read.status==='ok'&&read.observation.envelope.timer?.session.phase).toBe('focus')
  } finally {release();await start;audioDelay.mockRestore();hook.unmount()}
 })
 it('cold-launch notification action waits for the matching canonical timer and ignores obsolete actions',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl}})
  await remote.fetcher(auth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':auth.roomId},body:JSON.stringify({roomId:auth.roomId,token:auth.roomToken})})
  const independent=new RoomTimerClient(auth,remote.fetcher)
  const at=Date.now(), s=practiceEyeRest(createIdleSession(BUILTIN_PROFILES[0]),at)
  const seed=await independent.write(0,s,at)
  if(seed.status!=='ok'||!seed.observation.envelope.timer) throw new Error('missing seeded break')
  const timer=seed.observation.envelope.timer
  const fragment=new URLSearchParams({room:auth.roomId,rev:String(timer.revision),sid:s.sessionId!,at:String(timer.session.currentBreakStartedAt),kind:'micro'})
  window.history.replaceState({},'', '/?action=snooze#'+fragment)
  const hook=renderHook(()=>useFarfield())
  try {
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('snoozed'))
   expect(window.location.search).not.toContain('action')
   const remoteTimer=await independent.read()
   if(remoteTimer.status!=='ok')throw new Error('read failed')
   expect(remoteTimer.observation.envelope.timer?.revision).toBe(2)
  } finally {hook.unmount()}
  // The identical notification cannot act on a newer revision.
  window.history.replaceState({},'', '/?action=complete#'+fragment)
  const stale=renderHook(()=>useFarfield())
  try{
   await waitFor(()=>expect(stale.result.current.roomSyncMessage).toMatch(/no longer current/))
   expect(stale.result.current.session.phase).toBe('snoozed')
   const latest=await independent.read()
   if(latest.status!=='ok')throw new Error('read failed')
   expect(latest.observation.envelope.timer?.revision).toBe(2)
  } finally{stale.unmount()}
 })
 it('never routes new room credentials to an old relay and suspends a manually changed relay',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl}})
  await remote.fetcher(auth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':auth.roomId},body:JSON.stringify({roomId:auth.roomId,token:auth.roomToken})})
  const hook=renderHook(()=>useFarfield())
  try{
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   const next={relayUrl:'https://new-relay.example',roomId:'room_alternative',roomToken:'new_test_token_5678'}
   await act(async()=>hook.result.current.joinPairing(next.roomId,next.roomToken,next.relayUrl))
   await waitFor(()=>expect(hook.result.current.pairedRelayUrl).toBe(next.relayUrl))
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   await act(async()=>hook.result.current.toggle())
   expect(remote.requests.filter(r=>r.token==='Bearer '+next.roomToken).length).toBeGreaterThan(0)
   expect(remote.requests.filter(r=>r.token==='Bearer '+next.roomToken).every(r=>r.url.startsWith(next.relayUrl+'/'))).toBe(true)
   await act(async()=>hook.result.current.updateSettings({relayUrl:'https://unrelated-relay.example'}))
   await waitFor(()=>expect(hook.result.current.pairedRelayUrl).toBe(''))
   await act(async()=>hook.result.current.toggle())
   expect(remote.requests.filter(r=>r.url.startsWith('https://unrelated-relay.example/')).every(r=>r.token===null)).toBe(true)
   expect(hook.result.current.roomSyncMessage).toMatch(/different relay|not ready/)
  }finally{hook.unmount()}
 })

 it('does not announce a stale break after the accepted foreground claim is in flight during a remote pause',async()=>{
  const remote=terminalRelay()
  vi.mocked(playChime).mockClear()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl}})
  await remote.fetcher(auth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':auth.roomId},body:JSON.stringify({roomId:auth.roomId,token:auth.roomToken})})
  const independent=new RoomTimerClient(auth,remote.fetcher)
  let release!:()=>void
  remote.setHoldClaim(new Promise<void>(resolve=>{release=resolve}))
  const hook=renderHook(()=>useFarfield())
  try{
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   await waitFor(()=>expect(hook.result.current.lease?.role).toBe('primary'),{timeout:5000})
   const at=Date.now(), s=practiceEyeRest(createIdleSession(BUILTIN_PROFILES[0]),at)
   const seeded=await independent.write(0,s,at)
   expect(seeded.status).toBe('ok')
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(remote.requests.some(r=>r.url.endsWith('/v1/timer-alert'))).toBe(true),{timeout:5000})
   const now=Date.now()
   expect((await independent.write(1,pauseSession(s,now),now)).status).toBe('ok')
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('paused'),{timeout:5000})
   await act(async()=>{release();remote.setHoldClaim(null)})
   expect(playChime).not.toHaveBeenCalled()
  } finally {release();hook.unmount()}
 })


 it('creates a room after transient initial timer reads fail, seeds exactly once, and joins the existing revision',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,relayUrl:auth.relayUrl}})
  const hook=renderHook(()=>useFarfield())
  try{
   remote.failInitialReads(2)
   await act(async()=>{await hook.result.current.createPairing()})
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   expect(remote.registrations).toHaveLength(1)
   expect(remote.writes).toBe(1)
   const settings=hook.result.current.store.settings
   expect(settings.roomId).toBe(remote.registrations[0])
   const independent=new RoomTimerClient({relayUrl:auth.relayUrl,roomId:settings.roomId,roomToken:settings.roomToken},remote.fetcher)
   const result=await independent.read()
   expect(result.status).toBe('ok')
   if(result.status==='ok')expect(result.observation.envelope.timer?.revision).toBe(1)
  }finally{hook.unmount()}
 })
 it('bounds permanent first-read failure, shows an actionable message, then reuses the same registered room on retry',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,relayUrl:auth.relayUrl}})
  const hook=renderHook(()=>useFarfield())
  try{
   remote.failInitialReads(3)
   await act(async()=>{await hook.result.current.createPairing()})
   expect(hook.result.current.roomSyncMessage).toMatch(/timer connection timed out/)
   expect(remote.registrations).toHaveLength(1)
   expect(remote.requests.filter(r=>r.url.endsWith('/v1/timer')).length).toBe(3)
   expect(remote.writes).toBe(0)
   await act(async()=>{await hook.result.current.createPairing()})
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   expect(remote.registrations).toHaveLength(2)
   expect(new Set(remote.registrations).size).toBe(1)
   expect(remote.writes).toBe(1)
  }finally{hook.unmount()}
 })


 it('known shared-room reload with three transient 404s stays offline, never falls back to local controls',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl,roomTimerProtocol:1}})
  await remote.fetcher(auth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':auth.roomId},body:JSON.stringify({roomId:auth.roomId,token:auth.roomToken})})
  remote.failMissingTimerReads(3)
  const hook=renderHook(()=>useFarfield())
  try{
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('offline'),{timeout:4000})
   expect(hook.result.current.session.phase).toBe('idle')
   await act(async()=>hook.result.current.toggle())
   expect(hook.result.current.session.phase).toBe('idle')
   expect(remote.writes).toBe(0)
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'),{timeout:4000})
   await act(async()=>hook.result.current.toggle())
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('focus'))
   expect(remote.writes).toBe(1)
  }finally{hook.unmount()}
 })


 it('supports browser fetch with a strict Window receiver when creating and synchronizing a room',async()=>{
  const remote=terminalRelay()
  // Native WebKit rejects fetch invoked on the RoomTimerClient or relay
  // transport object. Model this receiver check in our ordinary hook tests.
  const strictFetch:typeof fetch=function(this:unknown,input,init){
   if(this!==globalThis && this!==undefined) throw new TypeError('Can only call Window.fetch on instances of Window')
   return remote.fetcher(input,init)
  }
  vi.stubGlobal('fetch',strictFetch)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,relayUrl:auth.relayUrl}})
  const hook=renderHook(()=>useFarfield())
  try{
   await act(async()=>{await hook.result.current.createPairing()})
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('synced'))
   expect(remote.writes).toBe(1)
   await waitFor(()=>expect(hook.result.current.lease?.role).toBe('primary'),{timeout:5000})
   await act(async()=>hook.result.current.toggle())
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('focus'))
   expect(remote.writes).toBe(2)
  }finally{hook.unmount()}
 })

 it('unpaired start/pause/reset stays local and makes no timer writes',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch', remote.fetcher)
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('matchMedia', vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore(defaultStore())
  const hook=renderHook(()=>useFarfield())
  try {
   await act(async()=>hook.result.current.toggle())
   expect(hook.result.current.session.phase).toBe('focus')
   await act(async()=>hook.result.current.toggle())
   expect(hook.result.current.session.phase).toBe('paused')
   await act(async()=>hook.result.current.reset())
   expect(hook.result.current.session.phase).toBe('idle')
   expect(remote.writes).toBe(0)
  } finally{hook.unmount()}
 })
 it('a paired shield is eligible only for a fresh canonical break and releases on relay failure',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl,roomTimerProtocol:1,breakShieldEnabled:true}})
  await remote.fetcher(auth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':auth.roomId},body:JSON.stringify({roomId:auth.roomId,token:auth.roomToken})})
  const independent=new RoomTimerClient(auth,remote.fetcher)
  const at=Date.now(), seeded=practiceEyeRest(createIdleSession(BUILTIN_PROFILES[0],''),at)
  expect((await independent.write(0,seeded,at)).status).toBe('ok')
  const hook=renderHook(()=>useFarfield())
  try {
   await waitFor(()=>expect(hook.result.current.shieldEligible).toBe(true))
   expect(hook.result.current.shieldPhase).toBe('lookAway')
   const key=hook.result.current.shieldKey
   await act(async()=>window.dispatchEvent(new Event('online')))
   expect(hook.result.current.shieldKey).toBe(key)
   const n=remote.writes
   remote.setOnline(false)
   await act(async()=>window.dispatchEvent(new Event('online')))
   await waitFor(()=>expect(hook.result.current.roomSyncStatus).toBe('offline'),{timeout:4000})
   expect(hook.result.current.shieldEligible).toBe(false)
   expect(remote.writes).toBe(n)
  }finally{hook.unmount()}
 })

 it('healthy native paired break keeps fresh observations while hidden, ticks without RAF, releases on expiry or offline',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  const vis=vi.spyOn(document,'visibilityState','get').mockReturnValue('visible')
  // Hidden/minimized renderer may suspend animation frames; the one-second fallback must update now.
  vi.stubGlobal('requestAnimationFrame',vi.fn(()=>1))
  vi.useFakeTimers()
  window.farfieldDesktop={setBreakShield(){},onShieldOverride(){return ()=>{}}}
  const nativeAuth={...auth,relayUrl:'https://farfield-relay.qwecitq.workers.dev'}
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...nativeAuth,roomRelayUrl:nativeAuth.relayUrl,roomTimerProtocol:1,breakShieldEnabled:true,nativeShieldCoverageConsentVersion:1}})
  await remote.fetcher(nativeAuth.relayUrl+'/v1/rooms',{method:'POST',headers:{'content-type':'application/json','x-room-id':nativeAuth.roomId},body:JSON.stringify({roomId:nativeAuth.roomId,token:nativeAuth.roomToken})})
  const independent=new RoomTimerClient(nativeAuth,remote.fetcher)
  const at=Date.now(), seeded=practiceEyeRest(createIdleSession(BUILTIN_PROFILES[0],''),at)
  expect((await independent.write(0,seeded,at)).status).toBe('ok')
  const hook=renderHook(()=>useFarfield())
  try {
   await act(async()=>vi.advanceTimersByTimeAsync(100))
   expect(hook.result.current.roomSyncStatus).toBe('synced')
   expect(hook.result.current.shieldEligible).toBe(true)
   vis.mockReturnValue('hidden')
   await act(async()=>document.dispatchEvent(new Event('visibilitychange')))
   for(let i=0;i<9;i++){
    await act(async()=>vi.advanceTimersByTimeAsync(2000))
    expect(hook.result.current.shieldEligible).toBe(true)
    expect(hook.result.current.floatTimerUncertain).toBe(false)
   }
   expect(hook.result.current.remaining).toBeLessThan(3000)
   await act(async()=>vi.advanceTimersByTimeAsync(1000))
   // At 19.1 seconds (last whole displayed second), healthy hidden break remains active.
   expect(hook.result.current.shieldEligible).toBe(true)
   expect(hook.result.current.remaining).toBeGreaterThan(0)
   expect(hook.result.current.remaining).toBeLessThanOrEqual(1000)
   await act(async()=>vi.advanceTimersByTimeAsync(1000))
   // 20.1 seconds: the real 20-second canonical break is finished.
   expect(hook.result.current.shieldEligible).toBe(false)
   // New canonical break; real relay outage still releases promptly.
   const current=await independent.read()
   if(current.status!=='ok'||!current.observation.envelope.timer)throw new Error('missing canonical state')
   expect((await independent.write(current.observation.envelope.timer.revision,practiceEyeRest(createIdleSession(BUILTIN_PROFILES[0],''),Date.now()),Date.now())).status).toBe('ok')
   await act(async()=>vi.advanceTimersByTimeAsync(2200))
   expect(hook.result.current.shieldEligible).toBe(true)
   remote.setOnline(false)
   await act(async()=>vi.advanceTimersByTimeAsync(2200))
   expect(hook.result.current.shieldEligible).toBe(false)
   expect(hook.result.current.floatTimerUncertain).toBe(true)
  }finally{hook.unmount();delete window.farfieldDesktop;vis.mockRestore();vi.useRealTimers()}
 })
 it('native desktop refuses custom relay credentials and keeps pairing isolated',async()=>{
  const remote=terminalRelay()
  vi.stubGlobal('fetch',remote.fetcher)
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  window.farfieldDesktop={setBreakShield(){},onShieldOverride(){return ()=>{}}}
  saveStore({...defaultStore(),settings:{...defaultStore().settings,...auth,roomRelayUrl:auth.relayUrl}})
  const hook=renderHook(()=>useFarfield())
  try {
   expect(hook.result.current.desktopShell).toBe(true)
   expect(hook.result.current.pairedRelayUrl).toBe('')
   await act(async()=>hook.result.current.joinPairing('room_unintended','token_unintended','https://custom.example'))
   expect(hook.result.current.roomSyncMessage).toMatch(/Desktop uses only/)
   expect(remote.requests.filter(x=>x.url.startsWith('https://custom.example')||x.token?.includes(auth.roomToken))).toHaveLength(0)
  }finally{hook.unmount();delete window.farfieldDesktop}
 })

})
