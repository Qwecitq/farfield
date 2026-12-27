import type { IdlePolicy, SessionState } from './types.ts'
import { creditNaturalRest, pauseSession } from './session.ts'

export interface IdleTransition {
  state: SessionState
  creditedRestMs: number
  paused: boolean
  reason: string | null
}

export function applyIdleAwareness(
  state: SessionState,
  now: number,
  idleMs: number,
  thresholdSec: number,
  policy: IdlePolicy,
  microDurationMs: number,
): IdleTransition {
  if (state.phase !== 'focus' && state.phase !== 'snoozed') {
    return { state, creditedRestMs: 0, paused: false, reason: null }
  }
  if (idleMs < thresholdSec * 1000) {
    return { state, creditedRestMs: 0, paused: false, reason: null }
  }

  if (policy === 'credit_rest') {
    const credited = Math.min(idleMs, Math.max(microDurationMs, 20_000))
    return {
      state: creditNaturalRest(state, now, credited),
      creditedRestMs: credited,
      paused: false,
      reason: 'Idle time counted as natural eye rest.',
    }
  }

  return {
    state: pauseSession(state, now),
    creditedRestMs: 0,
    paused: true,
    reason: 'Session paused after system idle.',
  }
}

export function applySleepWake(
  state: SessionState,
  sleepStartedAt: number,
  wokeAt: number,
): { state: SessionState; sleptMs: number } {
  const sleptMs = Math.max(0, wokeAt - sleepStartedAt)
  if (state.phase === 'idle') return { state, sleptMs }
  if (state.phase === 'paused') return { state, sleptMs }
  return { state: pauseSession(state, sleepStartedAt), sleptMs }
}
