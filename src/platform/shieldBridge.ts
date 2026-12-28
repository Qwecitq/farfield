import type { SessionPhase } from '../core/types.ts'
import type { ShieldRequest } from '../core/breakShield.ts'

export const DESKTOP_RELAY_URL = 'https://farfield-relay.qwecitq.workers.dev'
export const DESKTOP_PAIRING_PAGE = 'https://qwecitq.github.io/farfield/'

export interface NativeShieldBridge {
  setBreakShield(request: ShieldRequest): void | boolean | Promise<void | boolean>
  onShieldOverride(callback: () => void): () => void
}

export interface FloatTimerSnapshot {
  remainingMs: number
  actionToken: string
  phase: SessionPhase
  uncertain: boolean
}

export interface NativeFloatTimerBridge {
  showFloatTimer(snapshot: FloatTimerSnapshot): Promise<boolean>
  updateFloatTimer(snapshot: FloatTimerSnapshot): Promise<boolean>
  onFloatTimerAction?(callback: (phase: SessionPhase, token: string) => void): () => void
  onFloatTimerClosed(callback: () => void): () => void
}

declare global {
  interface Window {
    farfieldDesktop?: NativeShieldBridge & Partial<NativeFloatTimerBridge>
  }
}

export function isTopLevelWindow(target: { readonly top: unknown; readonly self: unknown } | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  try { return !!target && !!target.top && target.top === target.self } catch { return false }
}

export function nativeShieldBridge(): NativeShieldBridge | undefined {
  if (typeof window === 'undefined' || !isTopLevelWindow()) return undefined
  const bridge = window.farfieldDesktop
  return bridge && typeof bridge.setBreakShield === 'function' && typeof bridge.onShieldOverride === 'function'
    ? bridge : undefined
}

export function sendShieldRequest(request: ShieldRequest): void {
  // Native is optional. A faulty/missing bridge cannot prevent a web escape.
  try {
    void Promise.resolve(nativeShieldBridge()?.setBreakShield(request)).catch(() => undefined)
  } catch { /* native watchdog must fail open */ }
}

// Optional capability is separate from the shield and only works in the main frame.
export function nativeFloatTimerBridge(): NativeFloatTimerBridge | undefined {
  if (typeof window === 'undefined' || !isTopLevelWindow()) return undefined
  const bridge = window.farfieldDesktop
  return bridge && typeof bridge.showFloatTimer === 'function' &&
    typeof bridge.updateFloatTimer === 'function' &&
    typeof bridge.onFloatTimerClosed === 'function'
    ? bridge as NativeFloatTimerBridge : undefined
}
