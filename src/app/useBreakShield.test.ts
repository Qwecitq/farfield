import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBreakShield } from './useBreakShield.ts'
import type { ShieldRequest } from '../core/breakShield.ts'

const base = { enabled: true, eligible: true, breakKey: 'break-one', phase: 'lookAway' as const, remainingMs: 20_000 }
let requests: ShieldRequest[]; let nativeOverride: (() => void) | undefined
beforeEach(() => {
  requests = []; nativeOverride = undefined; sessionStorage.clear(); localStorage.clear()
  window.farfieldDesktop = {
    setBreakShield: (request) => { requests.push(request) },
    onShieldOverride: cb => { nativeOverride = cb; return () => { nativeOverride = undefined } },
  }
})
afterEach(() => { delete window.farfieldDesktop; sessionStorage.clear(); localStorage.clear(); vi.useRealTimers() })
describe('opt-in local display shield', () => {
  it('never sends active when off, work, or untrusted; only live break activates', () => {
    const h = renderHook(props => useBreakShield(props), { initialProps: { ...base, enabled: false } })
    expect(h.result.current.active).toBe(false)
    h.rerender({ ...base, enabled: true, eligible: false })
    expect(h.result.current.active).toBe(false)
    expect(requests.filter(r => r.active)).toHaveLength(0)
    h.rerender(base)
    expect(h.result.current.active).toBe(true)
    expect(requests.some(r => r.active && r.phase === 'lookAway' && r.durationMs <= 20000)).toBe(true)
    h.rerender({ ...base, eligible: false })
    expect(h.result.current.active).toBe(false)
    expect(requests.at(-1)).toMatchObject({ active: false, breakId:base.breakKey, generation:1 })
    // A stale/offline break cannot unexpectedly relock after safety release.
    h.rerender(base)
    expect(h.result.current.active).toBe(false)
    h.unmount()
  })
  it('Ctrl+Delete, Escape and native override release locally and do not relock same event', () => {
    const h = renderHook(props => useBreakShield(props), { initialProps: base })
    expect(h.result.current.active).toBe(true)
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', ctrlKey: true, cancelable: true })))
    expect(h.result.current.active).toBe(false)
    h.rerender({ ...base, remainingMs: 15000 })
    expect(h.result.current.active).toBe(false)
    const first = requests.find(r => r.active)!
    h.rerender({ ...base, breakKey: 'second' })
    expect(h.result.current.active).toBe(true)
    const second = requests.findLast(r => r.active)!
    expect(second.breakId).toBe('second')
    expect(second.generation).toBeGreaterThan(first.generation)
    act(() => nativeOverride?.())
    expect(h.result.current.active).toBe(false)
    h.rerender({ ...base, breakKey: 'third' })
    expect(h.result.current.active).toBe(true)
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    expect(h.result.current.active).toBe(false)
    h.rerender(base) // A late old episode cannot reactivate a retired identity.
    expect(h.result.current.active).toBe(false)
    h.unmount()
  })
  it('heartbeats decrease monotonically, expiry and reload fail open', () => {
    vi.useFakeTimers()
    const h = renderHook(props => useBreakShield(props), { initialProps: { ...base, remainingMs: 3000 } })
    expect(h.result.current.active).toBe(true)
    act(() => vi.advanceTimersByTime(1000))
    h.rerender({ ...base, remainingMs: 500 })
    // A corrected/extended shared remaining value must not lengthen the local deadline.
    h.rerender({ ...base, remainingMs: 9000 })
    expect(h.result.current.shieldRemaining).toBeLessThanOrEqual(500)
    act(() => vi.advanceTimersByTime(1000))
    h.rerender({ ...base, remainingMs: 1000 })
    const active = requests.filter(r => r.active)
    expect(active.length).toBeGreaterThan(1)
    for (let i=1;i<active.length;i++) {
      expect(active[i]!.durationMs).toBeLessThanOrEqual(active[i-1]!.durationMs)
      expect(active[i]!.breakId).toBe(active[0]!.breakId)
      expect(active[i]!.generation).toBe(active[0]!.generation)
    }
    act(() => vi.advanceTimersByTime(1000))
    h.rerender({ ...base, remainingMs: 0 })
    expect(h.result.current.active).toBe(false)
    h.unmount()
    sessionStorage.clear() // simulate complete desktop process restart; native retirement persists locally
    const reload = renderHook(() => useBreakShield(base))
    expect(reload.result.current.active).toBe(false)
    reload.unmount()
    const newEpisode=renderHook(()=>useBreakShield({...base,breakKey:'new-after-reload'}))
    expect(newEpisode.result.current.active).toBe(true)
    expect(requests.findLast(r=>r.active)!.generation).toBeGreaterThan(active[0]!.generation)
    newEpisode.unmount()
  })
  it('storage failure leaves the native shield fail-open', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable') })
    try {
      const h = renderHook(() => useBreakShield(base))
      expect(h.result.current.active).toBe(true) // optional web overlay is still safe
      expect(requests.some(r=>r.active)).toBe(false)
      h.unmount()
    } finally { spy.mockRestore() }
  })

})
