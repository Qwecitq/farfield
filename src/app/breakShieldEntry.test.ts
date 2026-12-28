import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../App.tsx'
import * as audio from '../audio/chime.ts'
import { defaultStore, loadStore, saveStore } from '../core/persistence.ts'
import type { ShieldRequest } from '../core/breakShield.ts'
afterEach(()=>{cleanup();localStorage.clear();sessionStorage.clear();delete window.farfieldDesktop;vi.unstubAllGlobals()})
describe('actual Farfield interface with optional break shield',()=>{
 it('setting is off by default, activates only on break, visible override leaves the break timer running',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:404})))
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore(defaultStore())
  const sent:ShieldRequest[]=[]
  // Optional companion bridge is local and deliberately narrow.
  window.farfieldDesktop={setBreakShield(r){sent.push(r)},onShieldOverride(){return ()=>{}}}
  render(createElement(App))
  fireEvent.click(screen.getByRole('button',{name:'Background'}))
  const shield=screen.getByRole('checkbox',{name:'Use optional break shield on this device'}) as HTMLInputElement
  expect(shield.checked).toBe(false)
  expect((screen.getByRole('slider',{name:'Alert volume'}) as HTMLInputElement).value).toBe('100')
  const stop=vi.spyOn(audio,'stopChime')
  fireEvent.change(screen.getByRole('slider',{name:'Alert volume'}),{target:{value:'37'}})
  expect(loadStore().settings.alertVolume).toBe(37)
  expect(stop).toHaveBeenCalled()
  stop.mockRestore()
  fireEvent.click(shield)
  expect(loadStore().settings.breakShieldEnabled).toBe(true)
  expect(loadStore().settings.nativeShieldCoverageConsentVersion).toBe(1)
  expect(sent.some(x=>x.active)).toBe(false)
  fireEvent.click(screen.getByRole('button',{name:'Focus'}))
  fireEvent.click(screen.getByRole('button',{name:'Try the eye-rest cue'}))
  await waitFor(()=>expect(screen.getByRole('dialog',{name:'Look Away'})).toBeTruthy())
  expect(sent.some(x=>x.active&&x.phase==='lookAway')).toBe(true)
  const before=loadStore().activeSession
  await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Dismiss shield now'})))
  expect(screen.queryByRole('dialog',{name:'Look Away'})).toBeNull()
  expect(screen.getByText(/Look 20 feet away/)).toBeTruthy()
  expect(loadStore().activeSession?.phase).toBe('micro_break')
  expect(loadStore().activeSession?.sessionId).toBe(before?.sessionId)
  expect(sent.at(-1)).toMatchObject({active:false,breakId:expect.any(String),generation:expect.any(Number)})
 })
 it('native Float timer works without browser PiP and stays updated when navigating to another view',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:404})))
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  saveStore(defaultStore())
  const show=vi.fn(async()=>true),update=vi.fn(async()=>true)
  let close:()=>void=()=>{}
  window.farfieldDesktop={setBreakShield(){},onShieldOverride(){return ()=>{}},showFloatTimer:show,updateFloatTimer:update,onFloatTimerClosed(cb){close=cb;return ()=>{}}}
  render(createElement(App))
  fireEvent.click(screen.getByRole('button',{name:'Float timer'}))
  await waitFor(()=>expect(show).toHaveBeenCalledWith(expect.objectContaining({phase:'idle',uncertain:false})))
  fireEvent.click(screen.getByRole('button',{name:'Try the eye-rest cue'}))
  fireEvent.click(screen.getByRole('button',{name:'Log'}))
  await waitFor(()=>expect(update).toHaveBeenCalledWith(expect.objectContaining({phase:'micro_break',uncertain:false})),{timeout:1500})
  await act(async()=>close())
  const count=update.mock.calls.length
  await act(async()=>new Promise(resolve=>setTimeout(resolve,650)))
  expect(update.mock.calls.length).toBe(count)
 })
 it('warns explicitly when an enabled shield preset lasts beyond the local safety cap',()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:404})))
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  const store=defaultStore()
  const profile={...store.profiles[0],id:'long-test',name:'Long custom break',builtIn:false,microDurationSec:90,macroDurationMin:20}
  store.customProfiles=[profile]
  store.settings.activeProfileId=profile.id
  store.settings.breakShieldEnabled=true
  saveStore(store)
  render(createElement(App))
  expect(screen.getByText(/Your timer continues after the shield closes/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Workflows'}))
  expect(screen.getByText(/A longer configured timer continues after the shield automatically closes/)).toBeTruthy()
 })

 it('requires old desktop shield users to read the full-display notice and explicitly re-enable',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('{}',{status:404})))
  vi.stubGlobal('BroadcastChannel',undefined)
  vi.stubGlobal('matchMedia',vi.fn(()=>({matches:false,addEventListener(){},removeEventListener(){}})))
  const old=defaultStore()
  old.settings.breakShieldEnabled=true
  old.settings.alertVolume=37
  saveStore(old)
  const sent:ShieldRequest[]=[]
  window.farfieldDesktop={setBreakShield(r){sent.push(r)},onShieldOverride(){return ()=>{}}}
  render(createElement(App))
  expect(screen.getByRole('button',{name:'Review and re-enable Break Shield'})).toBeTruthy()
  await waitFor(()=>expect(loadStore().settings.breakShieldEnabled).toBe(false))
  expect(loadStore().settings.alertVolume).toBe(37)
  expect(loadStore().settings.nativeShieldNeedsReenable).toBe(true)
  expect(sent.some(x=>x.active)).toBe(false)
  fireEvent.click(screen.getByRole('button',{name:'Review and re-enable Break Shield'}))
  expect(screen.getByText(/Your previous desktop shield setting has been turned off/)).toBeTruthy()
  const box=screen.getByRole('checkbox',{name:'Use optional break shield on this device'}) as HTMLInputElement
  expect(box.checked).toBe(false)
  fireEvent.click(box)
  expect(loadStore().settings.breakShieldEnabled).toBe(true)
  expect(loadStore().settings.nativeShieldCoverageConsentVersion).toBe(1)
  expect(loadStore().settings.nativeShieldNeedsReenable).toBe(false)
  expect(screen.queryByText(/Your previous desktop shield setting has been turned off/)).toBeNull()
 })

})
