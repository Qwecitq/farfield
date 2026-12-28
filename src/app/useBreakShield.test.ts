import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBreakShield } from './useBreakShield.ts'
import type { ShieldRequest } from '../core/breakShield.ts'

const base = { enabled: true, eligible: true, breakKey: 'break-one', phase: 'lookAway' as const, remainingMs: 20_000 }
let requests: ShieldRequest[]; let nativeOverride: (() => void) | undefined
beforeEach(() => {
  requests = []; nativeOverride = undefined; sessionStorage.clear()
  window.farfieldDesktop = {
    setBreakShield: (request) => { requests.push(request) },
    onShieldOverride: cb => { nativeOverride = cb; return () => { nativeOverride = undefined } },
  }
})
afterEach(() => { delete window.farfieldDesktop; sessionStorage.clear(); vi.useRealTimers() })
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
    expect(requests.at(-1)).toEqual({ active: false })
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
    h.rerender({ ...base, breakKey: 'second' })
    expect(h.result.current.active).toBe(true)
    act(() => nativeOverride?.())
    expect(h.result.current.active).toBe(false)
    h.rerender({ ...base, breakKey: 'third' })
    expect(h.result.current.active).toBe(true)
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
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
    for (let i=1;i<active.length;i++) expect(active[i]!.durationMs).toBeLessThanOrEqual(active[i-1]!.durationMs)
    act(() => vi.advanceTimersByTime(1000))
    h.rerender({ ...base, remainingMs: 0 })
    expect(h.result.current.active).toBe(false)
    h.unmount()
    const reload = renderHook(() => useBreakShield(base))
    expect(reload.result.current.active).toBe(false)
    reload.unmount()
  })
})
