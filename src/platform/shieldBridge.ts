import type { ShieldRequest } from '../core/breakShield.ts'

export const DESKTOP_RELAY_URL = 'https://farfield-relay.qwecitq.workers.dev'
export const DESKTOP_PAIRING_PAGE = 'https://qwecitq.github.io/farfield/'

export interface NativeShieldBridge {
  setBreakShield(request: ShieldRequest): void | boolean | Promise<void | boolean>
  onShieldOverride(callback: () => void): () => void
}

declare global {
  interface Window {
    farfieldDesktop?: NativeShieldBridge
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
