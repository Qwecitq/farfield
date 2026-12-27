import { remainingMs } from './clock.ts'
import type { BreakKind, HorizonPlan, ScheduledAlert, SessionState } from './types.ts'
import { nextFocusDurationMs } from './session.ts'
import { breakEndAlertId, breakEndCopy, breakEndTag } from './breakEnd.ts'

export const IOS_PENDING_NOTIFICATION_LIMIT = 64
export const DEFAULT_ROLLING_WINDOW = 48
export const DEFAULT_HORIZON_MS = 8 * 60 * 60 * 1000

export interface HorizonOptions {
  now: number
  horizonMs?: number
  maxAlerts?: number
  iosLimit?: number
}

interface Projection {
  at: number
  phase: 'focus' | 'break'
  remainingMs: number
  focusIntervalsCompleted: number
  screenSinceMacroMs: number
  pendingBreak: BreakKind | null
}

function alertCopy(kind: BreakKind): { title: string; body: string } {
  if (kind === 'macro') {
    return {
      title: 'Time for a longer rest',
      body: 'Step away from the screen. Stand, stretch, and let your eyes recover.',
    }
  }
  return {
    title: '20-20-20 eye rest',
    body: 'Look about 20 feet away for 20 seconds. Soften your gaze and blink slowly.',
  }
}

function breakDurationMs(state: SessionState, kind: BreakKind): number {
  return kind === 'macro'
    ? state.profile.macroDurationMin * 60_000
    : state.profile.microDurationSec * 1000
}

function inferKind(state: SessionState, projection: Projection): BreakKind {
  if (projection.pendingBreak) return projection.pendingBreak
  if (state.profile.macroInterval.kind === 'minutes') {
    return projection.screenSinceMacroMs >= state.profile.macroInterval.every * 60_000 ? 'macro' : 'micro'
  }
  return projection.focusIntervalsCompleted % state.profile.macroInterval.every === 0 ? 'macro' : 'micro'
}

export function generateHorizon(state: SessionState, options: HorizonOptions): HorizonPlan {
  const now = options.now
  const horizonMs = options.horizonMs ?? DEFAULT_HORIZON_MS
  const iosLimit = options.iosLimit ?? IOS_PENDING_NOTIFICATION_LIMIT
  const rollingWindow = Math.min(options.maxAlerts ?? DEFAULT_ROLLING_WINDOW, iosLimit)
  const horizonEnd = now + horizonMs

  if (
    state.phase === 'idle' ||
    state.phase === 'paused' ||
    !state.profile.notificationsEnabled
  ) {
    return {
      generatedAt: now,
      alerts: [],
      capped: false,
      iosLimit,
      rollingWindow,
    }
  }

  const alerts: ScheduledAlert[] = []
  let projection: Projection = {
    at: now,
    phase: state.phase === 'micro_break' || state.phase === 'macro_break' ? 'break' : 'focus',
    remainingMs: remainingMs(state.clock, now),
    focusIntervalsCompleted: state.focusIntervalsCompleted,
    screenSinceMacroMs: state.screenSinceMacroMs,
    pendingBreak: state.pendingBreak,
  }

  if (projection.phase === 'break' && state.currentBreakKind) {
    projection.pendingBreak = state.currentBreakKind
  }

  let guard = 0
  let uncappedCount = 0

  while (projection.at < horizonEnd && guard < 512) {
    guard += 1
    const fireAt = projection.at + Math.max(0, projection.remainingMs)

    if (projection.phase === 'focus') {
      const slice = projection.remainingMs
      const nextScreen = projection.screenSinceMacroMs + slice
      const nextIntervals = projection.pendingBreak
        ? projection.focusIntervalsCompleted
        : projection.focusIntervalsCompleted + 1
      const kind = inferKind(state, {
        ...projection,
        screenSinceMacroMs: nextScreen,
        focusIntervalsCompleted: nextIntervals,
      })
      uncappedCount += 1
      if (fireAt > now && fireAt <= horizonEnd && alerts.length < rollingWindow) {
        const copy = alertCopy(kind)
        alerts.push({
          id: `alert_${kind}_${fireAt}`,
          fireAt,
          kind,
          title: copy.title,
          body: copy.body,
        })
      }
      projection = {
        at: fireAt,
        phase: 'break',
        remainingMs: breakDurationMs(state, kind),
        focusIntervalsCompleted: nextIntervals,
        screenSinceMacroMs: kind === 'macro' ? 0 : nextScreen,
        pendingBreak: kind,
      }
      continue
    }

    const kind = projection.pendingBreak ?? 'micro'
    uncappedCount += 1
    if (fireAt > now && fireAt <= horizonEnd && alerts.length < rollingWindow) {
      const copy = breakEndCopy(kind)
      alerts.push({
        id: breakEndAlertId(kind, fireAt),
        fireAt,
        kind,
        title: copy.title,
        body: copy.body,
        tag: breakEndTag(kind),
        cue: 'return',
      })
    }
    const afterBreak: SessionState = {
      ...state,
      focusIntervalsCompleted:
        kind === 'macro' && state.profile.macroInterval.kind === 'cycles'
          ? 0
          : projection.focusIntervalsCompleted,
      screenSinceMacroMs: kind === 'macro' ? 0 : projection.screenSinceMacroMs,
      pendingBreak: null,
    }
    const focusMs = Math.max(1, nextFocusDurationMs(afterBreak))
    projection = {
      at: fireAt,
      phase: 'focus',
      remainingMs: focusMs,
      focusIntervalsCompleted: afterBreak.focusIntervalsCompleted,
      screenSinceMacroMs: afterBreak.screenSinceMacroMs,
      pendingBreak: null,
    }
  }

  return {
    generatedAt: now,
    alerts,
    capped: uncappedCount > alerts.length,
    iosLimit,
    rollingWindow,
  }
}

export function nextAlert(plan: HorizonPlan, now: number): ScheduledAlert | null {
  return plan.alerts.find((alert) => alert.fireAt > now) ?? plan.alerts[0] ?? null
}
