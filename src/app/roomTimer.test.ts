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
vi.mock('../audio/chime.ts', async (original) => ({ ...await original<object>(), playChime: vi.fn(async()=>{}) }))

const auth = { relayUrl: 'https://relay.example', roomId: 'room_entrypoint', roomToken: 'timer_test_token_1234' }

function terminalRelay() {
  const rooms = new Map<string, FarfieldRoom>()
  let online = true
  let writes = 0
  let holdClaim: Promise<void> | null = null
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
    if (url.endsWith('/v1/timer') && init?.method === 'POST') writes += 1
    const response = await worker.fetch(new Request(url, init), env)
    if (url.endsWith('/v1/timer-alert') && holdClaim) await holdClaim
    return response
  }
  return { fetcher, requests, setHoldClaim: (value: Promise<void> | null) => { holdClaim = value }, setOnline: (value: boolean) => { online = value }, get writes() { return writes } }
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
   await act(async()=>hook.result.current.toggle())
   await waitFor(()=>expect(hook.result.current.session.phase).toBe('paused'))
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
   await act(async()=>hook.result.current.toggle())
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
})
