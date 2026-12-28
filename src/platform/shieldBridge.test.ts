import { describe,expect,it,vi } from 'vitest'
import { isTopLevelWindow,nativeShieldBridge,sendShieldRequest } from './shieldBridge.ts'
describe('top frame restriction',()=>{
 it('rejects iframe and inaccessible top/frame references; genuine top frame permitted',()=>{
  const same={} as Window
  expect(isTopLevelWindow({top:same,self:same})).toBe(true)
  expect(isTopLevelWindow({top:{} as Window,self:same})).toBe(false)
  expect(isTopLevelWindow({get top(){throw new Error('cross-origin')},self:same})).toBe(false)
  expect(isTopLevelWindow({top:null,self:same})).toBe(false)
 })
 it('iframe cannot access native bridge through renderer helper',()=>{
  const fake={setBreakShield:vi.fn(),onShieldOverride:vi.fn(()=>()=>{})}
  const original=window
  const embedded={self:{},top:original,farfieldDesktop:fake}
  vi.stubGlobal('window',embedded)
  try {
   expect(nativeShieldBridge()).toBeUndefined()
   sendShieldRequest({active:false})
   expect(fake.setBreakShield).not.toHaveBeenCalled()
  } finally {vi.unstubAllGlobals()}
 })
})
