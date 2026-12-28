import type { SessionState } from './types.ts'
import { reconcileSession } from './session.ts'

// Only current timer and active preset parameters are shared. Task labels,
// preset descriptions, historical logs, device settings and notifications
// permissions remain local to each device.
export type RoomSession = Omit<SessionState, 'taskLabel' | 'breaks'>
export interface RoomTimer {
  revision: number
  operationId: string
  updatedAt: number
  session: RoomSession
}
export interface TimerEnvelope {
  protocol: 1
  timer: RoomTimer | null
  serverNow: number
}
export interface TimerObservation {
  envelope: TimerEnvelope
  // local wall clock minus relay wall clock (estimated halfway through RTT).
  offsetMs: number
}

export function sharedSession(s: SessionState): RoomSession {
  const { taskLabel: _task, breaks: _breaks, ...timer } = s
  return { ...timer, clock: { ...timer.clock }, profile: { ...timer.profile, description: '', macroInterval: { ...timer.profile.macroInterval } } }
}

export function materializeRoomSession(timer: RoomTimer, offsetMs: number, local: SessionState, now: number): SessionState {
  const s = timer.session
  const shift = (value: number | null) => value === null ? null : value + offsetMs
  // Preserve private local history only for the same session, and only through
  // the authoritative snapshot. Anything later is deterministically replayed.
  const localBreaks = local.sessionId === s.sessionId
    ? local.breaks.filter((b) => b.at <= timer.updatedAt + offsetMs)
    : []
  const next: SessionState = {
    ...s,
    taskLabel: local.taskLabel,
    breaks: localBreaks,
    profile: { ...s.profile, description: s.profile.id === local.profile.id ? local.profile.description : '', macroInterval: { ...s.profile.macroInterval } },
    clock: { ...s.clock, runningSince: shift(s.clock.runningSince) },
    sessionStartedAt: shift(s.sessionStartedAt),
    screenRunningSince: shift(s.screenRunningSince),
    eyeRestRunningSince: shift(s.eyeRestRunningSince),
    currentBreakStartedAt: shift(s.currentBreakStartedAt),
    lastReconciledAt: shift(s.lastReconciledAt),
  }
  return reconcileSession(next, now)
}
