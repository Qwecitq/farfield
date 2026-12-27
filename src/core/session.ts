import {
  createClock,
  elapsedMs,
  pauseClock,
  remainingMs,
  startClock,
} from './clock.ts'
import { uid } from './format.ts'
import { cloneProfile } from './profiles.ts'
import type {
  BreakKind,
  BreakOutcome,
  BreakRecord,
  Profile,
  SessionLog,
  SessionPhase,
  SessionState,
} from './types.ts'

export function createIdleSession(profile: Profile, taskLabel = ''): SessionState {
  return {
    phase: 'idle',
    pausedFrom: null,
    profile: cloneProfile(profile),
    taskLabel,
    clock: createClock(profile.microIntervalMin * 60_000),
    sessionId: null,
    sessionStartedAt: null,
    screenAccumulatedMs: 0,
    screenRunningSince: null,
    eyeRestAccumulatedMs: 0,
    eyeRestRunningSince: null,
    focusIntervalsCompleted: 0,
    screenSinceMacroMs: 0,
    pendingBreak: null,
    currentBreakKind: null,
    currentBreakSnoozeCount: 0,
    currentBreakStartedAt: null,
    deferredBreak: null,
    breaks: [],
    lastReconciledAt: null,
  }
}

export function screenTimeMs(state: SessionState, now: number): number {
  if (state.screenRunningSince == null) return state.screenAccumulatedMs
  return state.screenAccumulatedMs + Math.max(0, now - state.screenRunningSince)
}

export function eyeRestMs(state: SessionState, now: number): number {
  if (state.eyeRestRunningSince == null) return state.eyeRestAccumulatedMs
  return state.eyeRestAccumulatedMs + Math.max(0, now - state.eyeRestRunningSince)
}

export function nextBreakKind(state: SessionState): BreakKind {
  if (state.pendingBreak) return state.pendingBreak
  const { profile } = state
  if (profile.macroInterval.kind === 'minutes') {
    const macroMs = profile.macroInterval.every * 60_000
    if (state.screenSinceMacroMs >= macroMs) return 'macro'
    return 'micro'
  }
  const nextCount = state.focusIntervalsCompleted + 1
  return nextCount % profile.macroInterval.every === 0 ? 'macro' : 'micro'
}

export function nextFocusDurationMs(state: SessionState): number {
  const microMs = state.profile.microIntervalMin * 60_000
  if (state.profile.macroInterval.kind !== 'minutes') return microMs
  const remainingMacro = state.profile.macroInterval.every * 60_000 - state.screenSinceMacroMs
  if (remainingMacro <= 0) return 0
  return Math.min(microMs, remainingMacro)
}

function foldScreen(state: SessionState, now: number): SessionState {
  if (state.screenRunningSince == null) return state
  return {
    ...state,
    screenAccumulatedMs: screenTimeMs(state, now),
    screenRunningSince: null,
  }
}

function foldRest(state: SessionState, now: number): SessionState {
  if (state.eyeRestRunningSince == null) return state
  return {
    ...state,
    eyeRestAccumulatedMs: eyeRestMs(state, now),
    eyeRestRunningSince: null,
  }
}

function runScreen(state: SessionState, now: number): SessionState {
  if (state.screenRunningSince != null) return state
  return { ...state, screenRunningSince: now }
}

function runRest(state: SessionState, now: number): SessionState {
  if (state.eyeRestRunningSince != null) return state
  return { ...state, eyeRestRunningSince: now }
}

function beginFocus(state: SessionState, now: number, durationMs: number): SessionState {
  const next = foldRest(state, now)
  return runScreen(
    {
      ...next,
      phase: 'focus',
      pausedFrom: null,
      pendingBreak: null,
      currentBreakKind: null,
      currentBreakSnoozeCount: 0,
      currentBreakStartedAt: null,
      clock: startClock(createClock(Math.max(1, durationMs)), now),
    },
    now,
  )
}

function beginBreak(state: SessionState, now: number, kind: BreakKind): SessionState {
  const folded = foldScreen(state, now)
  const durationMs =
    kind === 'macro'
      ? state.profile.macroDurationMin * 60_000
      : state.profile.microDurationSec * 1000
  return runRest(
    {
      ...folded,
      phase: kind === 'macro' ? 'macro_break' : 'micro_break',
      pausedFrom: null,
      pendingBreak: null,
      currentBreakKind: kind,
      currentBreakStartedAt: now,
      clock: startClock(createClock(durationMs), now),
    },
    now,
  )
}

function recordBreak(
  state: SessionState,
  now: number,
  outcome: BreakOutcome,
  actualDurationMs: number,
): SessionState {
  if (!state.currentBreakKind) return state
  const record: BreakRecord = {
    id: uid('break'),
    at: now,
    kind: state.currentBreakKind,
    outcome,
    snoozeCount: state.currentBreakSnoozeCount,
    plannedDurationMs: state.clock.durationMs,
    actualDurationMs,
    profileId: state.profile.id,
    profileName: state.profile.name,
    taskLabel: state.taskLabel,
  }
  return { ...state, breaks: [...state.breaks, record] }
}

function afterBreakConsumed(state: SessionState, kind: BreakKind): SessionState {
  if (kind === 'macro') {
    return {
      ...state,
      screenSinceMacroMs: 0,
      focusIntervalsCompleted:
        state.profile.macroInterval.kind === 'cycles' ? 0 : state.focusIntervalsCompleted,
    }
  }
  return state
}

function completeCurrentBreak(state: SessionState, now: number, outcome: BreakOutcome): SessionState {
  const kind = state.currentBreakKind
  if (!kind) return state
  const actual = elapsedMs(state.clock, now)
  let next = foldRest(state, now)
  next = recordBreak(next, now, outcome, actual)
  next = afterBreakConsumed(next, kind)
  const focusMs = nextFocusDurationMs(next)
  if (focusMs <= 0) return beginBreak(next, now, 'macro')
  return beginFocus(next, now, focusMs)
}

function clockEndsAt(clock: SessionState['clock']): number | null {
  if (clock.runningSince == null) return null
  return clock.runningSince + Math.max(0, clock.durationMs - clock.accumulatedMs)
}

function onFocusSliceComplete(state: SessionState, now: number): SessionState {
  const sliceElapsed = elapsedMs(state.clock, now)
  let next = foldScreen(state, now)
  next = {
    ...next,
    screenSinceMacroMs: next.screenSinceMacroMs + sliceElapsed,
    focusIntervalsCompleted: next.focusIntervalsCompleted + (state.pendingBreak ? 0 : 1),
  }
  const kind = state.pendingBreak ?? inferBreakAfterSlice(next)
  return beginBreak(next, now, kind)
}

function deferDueBreak(state: SessionState, at: number): SessionState {
  const sliceElapsed = elapsedMs(state.clock, at)
  let next = foldScreen(state, at)
  next = {
    ...next,
    screenSinceMacroMs: next.screenSinceMacroMs + sliceElapsed,
    focusIntervalsCompleted: next.focusIntervalsCompleted + (state.pendingBreak ? 0 : 1),
  }
  const kind = state.pendingBreak ?? inferBreakAfterSlice(next)
  return {
    ...next,
    phase: 'focus',
    deferredBreak: kind,
    pendingBreak: null,
    currentBreakKind: null,
    clock: {
      durationMs: next.clock.durationMs,
      accumulatedMs: next.clock.durationMs,
      runningSince: null,
    },
  }
}

function inferBreakAfterSlice(state: SessionState): BreakKind {
  if (state.profile.macroInterval.kind === 'minutes') {
    return state.screenSinceMacroMs >= state.profile.macroInterval.every * 60_000 ? 'macro' : 'micro'
  }
  return state.focusIntervalsCompleted % state.profile.macroInterval.every === 0 ? 'macro' : 'micro'
}

export function practiceEyeRest(state: SessionState, now: number): SessionState {
  const seeded =
    state.sessionId == null
      ? {
          ...createIdleSession(state.profile, state.taskLabel),
          sessionId: uid('session'),
          sessionStartedAt: now,
        }
      : state
  return beginBreak(seeded, now, 'micro')
}

export function startSession(state: SessionState, now: number, profile?: Profile): SessionState {
  const nextProfile = profile ? cloneProfile(profile) : state.profile
  const idle = createIdleSession(nextProfile, state.taskLabel)
  const started: SessionState = {
    ...idle,
    sessionId: uid('session'),
    sessionStartedAt: now,
    lastReconciledAt: now,
  }
  const focusMs = nextFocusDurationMs(started)
  if (focusMs <= 0) return beginBreak(started, now, 'macro')
  return beginFocus(started, now, focusMs)
}

export function pauseSession(state: SessionState, now: number): SessionState {
  if (state.phase === 'idle' || state.phase === 'paused') return state
  const pausedFrom = state.phase
  let next = foldScreen(state, now)
  next = foldRest(next, now)
  return {
    ...next,
    phase: 'paused',
    pausedFrom,
    clock: pauseClock(next.clock, now),
  }
}

export function resumeSession(state: SessionState, now: number): SessionState {
  if (state.phase !== 'paused' || !state.pausedFrom) return state
  const phase = state.pausedFrom
  let next: SessionState = {
    ...state,
    phase,
    pausedFrom: null,
    clock: startClock(state.clock, now),
  }
  if (phase === 'focus' || phase === 'snoozed') next = runScreen(next, now)
  if (phase === 'micro_break' || phase === 'macro_break') next = runRest(next, now)
  return next
}

export function resetSession(state: SessionState, now: number): { state: SessionState; log: SessionLog | null } {
  const log = toSessionLog(state, now)
  return { state: createIdleSession(state.profile, state.taskLabel), log }
}

export function snoozeBreak(state: SessionState, now: number, minutes: 2 | 5): SessionState {
  if (state.phase !== 'micro_break' && state.phase !== 'macro_break') return state
  const kind = state.currentBreakKind
  if (!kind) return state
  let next = foldRest(state, now)
  next = {
    ...next,
    phase: 'snoozed',
    pendingBreak: kind,
    currentBreakSnoozeCount: next.currentBreakSnoozeCount + 1,
    currentBreakKind: kind,
    clock: startClock(createClock(minutes * 60_000), now),
  }
  return runScreen(next, now)
}

export function skipBreak(state: SessionState, now: number): SessionState {
  if (state.phase !== 'micro_break' && state.phase !== 'macro_break') return state
  return completeCurrentBreak(state, now, 'skipped')
}

export function completeBreak(state: SessionState, now: number): SessionState {
  if (state.phase !== 'micro_break' && state.phase !== 'macro_break') return state
  return completeCurrentBreak(state, now, 'completed')
}

export function setTaskLabel(state: SessionState, taskLabel: string): SessionState {
  return { ...state, taskLabel }
}

export function applyProfile(state: SessionState, profile: Profile): SessionState {
  if (state.phase !== 'idle') {
    return { ...state, profile: cloneProfile(profile) }
  }
  return createIdleSession(profile, state.taskLabel)
}

export function creditNaturalRest(state: SessionState, now: number, restMs: number): SessionState {
  if (state.phase !== 'focus' && state.phase !== 'snoozed') return state
  return {
    ...state,
    eyeRestAccumulatedMs: eyeRestMs(state, now) + Math.max(0, restMs),
  }
}

export function deferBreak(state: SessionState, kind: BreakKind): SessionState {
  return { ...state, deferredBreak: kind }
}

export function deferActiveBreak(state: SessionState, now: number): SessionState {
  if (state.phase !== 'micro_break' && state.phase !== 'macro_break') return state
  const kind = state.currentBreakKind
  if (!kind) return state
  if (state.deferredBreak === kind && state.clock.runningSince == null && state.eyeRestRunningSince == null) {
    return state
  }
  let next = foldRest(state, now)
  next = {
    ...next,
    deferredBreak: kind,
    clock: pauseClock(next.clock, now),
  }
  return next
}

export function releaseDeferredBreak(state: SessionState, now: number): SessionState {
  if (!state.deferredBreak) return state
  if (state.phase === 'micro_break' || state.phase === 'macro_break') {
    const resumed = runRest(
      {
        ...state,
        deferredBreak: null,
        clock: startClock(state.clock, now),
      },
      now,
    )
    return resumed
  }
  if (state.phase !== 'focus' && state.phase !== 'snoozed') {
    return { ...state, deferredBreak: null }
  }
  const kind = state.deferredBreak
  return beginBreak({ ...state, deferredBreak: null }, now, kind)
}

export interface TickOptions {
  deferBreaks?: boolean
}

export function tickSession(state: SessionState, now: number, options: TickOptions = {}): SessionState {
  if (state.phase === 'idle' || state.phase === 'paused') {
    return state
  }
  if (options.deferBreaks && (state.phase === 'micro_break' || state.phase === 'macro_break')) {
    return deferActiveBreak(state, now)
  }
  if (state.deferredBreak && options.deferBreaks) {
    return state
  }

  let next: SessionState = state
  let guard = 0
  while (guard < 512 && next.phase !== 'idle' && next.phase !== 'paused') {
    if (options.deferBreaks && (next.phase === 'micro_break' || next.phase === 'macro_break')) {
      next = deferActiveBreak(next, now)
      break
    }
    const endsAt = clockEndsAt(next.clock)
    if (endsAt == null || endsAt > now) break
    guard += 1
    next = { ...next, lastReconciledAt: endsAt }
    if (next.phase === 'focus' || next.phase === 'snoozed') {
      if (options.deferBreaks) {
        next = deferDueBreak(next, endsAt)
        break
      }
      next = onFocusSliceComplete(next, endsAt)
    } else if (next.phase === 'micro_break' || next.phase === 'macro_break') {
      next = completeCurrentBreak(next, endsAt, 'missed')
    } else {
      break
    }
  }
  return next
}

export function reconcileSession(state: SessionState, now: number, options: TickOptions = {}): SessionState {
  return tickSession(state, now, options)
}

export function remainingForDisplay(state: SessionState, now: number): number {
  if (state.phase === 'idle') return state.profile.microIntervalMin * 60_000
  return remainingMs(state.clock, now)
}

export function isBreakPhase(phase: SessionPhase): boolean {
  return phase === 'micro_break' || phase === 'macro_break'
}

export function toSessionLog(state: SessionState, now: number): SessionLog | null {
  if (!state.sessionId || state.sessionStartedAt == null) return null
  return {
    id: state.sessionId,
    startedAt: state.sessionStartedAt,
    endedAt: now,
    profileId: state.profile.id,
    profileName: state.profile.name,
    taskLabel: state.taskLabel,
    screenTimeMs: screenTimeMs(state, now),
    eyeRestMs: eyeRestMs(state, now),
    breaks: state.breaks,
  }
}

export function titleForState(state: SessionState, now: number): string {
  if (state.phase === 'idle') return 'Farfield'
  if (state.phase === 'paused') return `Paused · ${formatTitleTime(remainingForDisplay(state, now))} · Farfield`
  if (isBreakPhase(state.phase)) {
    return `Look away · ${Math.ceil(remainingForDisplay(state, now) / 1000)}s`
  }
  if (state.phase === 'snoozed') {
    return `Snoozed · ${formatTitleTime(remainingForDisplay(state, now))} · Farfield`
  }
  return `${formatTitleTime(remainingForDisplay(state, now))} · Farfield`
}

function formatTitleTime(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
