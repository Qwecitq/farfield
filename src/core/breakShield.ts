import type { SessionState } from './types.ts'

export type ShieldPhase = 'lookAway' | 'walkAway'
export type ShieldRequest =
  | { active: false }
  | { active: false; breakId: string; generation: number }
  | { active: true; durationMs: number; phase: ShieldPhase; breakId: string; generation: number }

// A break override is device-local and never an instruction to the shared timer.
export function breakIdentity(state: SessionState, offsetMs = 0): string | null {
  if (!state.sessionId || !state.currentBreakKind || state.currentBreakStartedAt == null ||
      !Number.isFinite(state.currentBreakStartedAt) || !Number.isFinite(offsetMs)) return null
  return JSON.stringify([state.sessionId, state.currentBreakKind, Math.round(state.currentBreakStartedAt - offsetMs)])
}

export function shieldPhase(state: SessionState): ShieldPhase | null {
  if (state.phase === 'micro_break') return 'lookAway'
  if (state.phase === 'macro_break') return 'walkAway'
  return null
}

export function boundedShieldDuration(phase: ShieldPhase, remainingMs: number): number {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return 0
  return Math.max(0, Math.floor(Math.min(remainingMs, phase === 'lookAway' ? 60_000 : 900_000)))
}

export function isShieldOverrideKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey'> & Partial<Pick<KeyboardEvent, 'altKey' | 'metaKey' | 'shiftKey'>>): boolean {
  // Preserve OS/browser shortcuts, including secure attention combinations.
  if (event.altKey || event.metaKey || event.shiftKey) return false
  return (!event.ctrlKey && event.key === 'Escape') || (event.ctrlKey && (event.key === 'Delete' || event.key === 'Backspace'))
}

// A fresh canonical observation is required for paired devices. A known
// alerts-only or offline room does not authorize a shield.
export function freshSharedSnapshot(input: {
  matched: boolean; synced: boolean; pending: boolean; online: boolean
  observedAt: number | null; now: number
}): boolean {
  return input.matched && input.synced && !input.pending && input.online &&
    input.observedAt !== null && input.now >= input.observedAt && input.now - input.observedAt <= 5000
}
export function freshSharedBreak(input: Parameters<typeof freshSharedSnapshot>[0] & {
  observedKey: string | null; currentKey: string | null
}): boolean {
  return freshSharedSnapshot(input) && input.observedKey !== null && input.observedKey === input.currentKey
}
