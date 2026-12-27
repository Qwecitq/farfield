import { applyIdleAwareness } from './idle.ts'
import { isBreakPhase, reconcileSession } from './session.ts'
import type { IdlePolicy, SessionState } from './types.ts'

export interface WakeContext {
  now: number
  suspendedForMs: number
  idleMs: number
  idleThresholdSec: number
  idlePolicy: IdlePolicy
}

export interface WakeResult {
  state: SessionState
  missedBreaks: number
  creditedRestMs: number
  reason: string
}

export function reconcileAfterSuspension(state: SessionState, context: WakeContext): WakeResult {
  if (state.phase === 'idle') {
    return { state, missedBreaks: 0, creditedRestMs: 0, reason: 'No active session.' }
  }

  const beforeBreaks = state.breaks.length
  let next = reconcileSession(state, context.now)
  const newlyClosed = next.breaks.slice(beforeBreaks)
  const missedBreaks = newlyClosed.filter((item) => item.outcome === 'missed').length

  let creditedRestMs = 0
  if (context.suspendedForMs >= 20_000 && (state.phase === 'focus' || state.phase === 'snoozed')) {
    const idle = applyIdleAwareness(
      next,
      context.now,
      Math.max(context.idleMs, context.suspendedForMs),
      context.idleThresholdSec,
      context.idlePolicy,
      state.profile.microDurationSec * 1000,
    )
    next = idle.state
    creditedRestMs = idle.creditedRestMs
  }

  let reason = 'Wall-clock state restored after suspension.'
  if (isBreakPhase(next.phase)) {
    reason = 'A break became due while the app was suspended and is shown now.'
  } else if (missedBreaks > 0) {
    reason = 'Break windows elapsed during suspension and were reconciled from timestamps.'
  }

  return { state: next, missedBreaks, creditedRestMs, reason }
}
