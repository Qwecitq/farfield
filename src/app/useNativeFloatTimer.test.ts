import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNativeFloatTimer } from './useNativeFloatTimer.ts'
import { nativeFloatTimerBridge, type FloatTimerSnapshot } from '../platform/shieldBridge.ts'

afterEach(() => { delete window.farfieldDesktop; vi.useRealTimers() })
describe('native float timer', () => {
  it('opens once, sends bounded current snapshots across phase/status changes, stops on native close', async () => {
    vi.useFakeTimers()
    let close: () => void = () => {}
    const initial: FloatTimerSnapshot = {remainingMs:20000,actionToken:'0123456789abcdef01234567',phase:'focus',uncertain:false}
    const show = vi.fn(async (_s:FloatTimerSnapshot) => true)
    const update = vi.fn(async (_s:FloatTimerSnapshot) => true)
    window.farfieldDesktop = {
      setBreakShield(){}, onShieldOverride(){return ()=>{}},
      showFloatTimer:show, updateFloatTimer:update, onFloatTimerClosed(cb){close=cb;return ()=>{}},
    }
    const hook=renderHook(s=>useNativeFloatTimer(s),{initialProps:initial})
    expect(hook.result.current.supported).toBe(true)
    await act(async()=>hook.result.current.show())
    expect(show).toHaveBeenCalledWith(initial)
    const next:FloatTimerSnapshot={remainingMs:17000,actionToken:'1123456789abcdef01234567',phase:'micro_break',uncertain:true}
    hook.rerender(next)
    await act(async()=>vi.advanceTimersByTimeAsync(500))
    expect(update).toHaveBeenLastCalledWith(next)
    act(()=>close())
    await act(async()=>vi.advanceTimersByTimeAsync(2000))
    expect(update).toHaveBeenCalledTimes(1)
    hook.unmount()
  })
  it('does not mistake shield-only desktop or an unsupported browser for float capability',()=>{
    window.farfieldDesktop={setBreakShield(){},onShieldOverride(){return ()=>{}}}
    expect(nativeFloatTimerBridge()).toBeUndefined()
    delete window.farfieldDesktop
    expect(nativeFloatTimerBridge()).toBeUndefined()
  })
})
