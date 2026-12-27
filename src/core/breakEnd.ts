import { decideAlert, type AlertDecision } from './dnd.ts'
import { isBreakPhase } from './session.ts'
import type { BreakKind, DndPolicy, ReminderStyle, ScheduledAlert, SessionState } from './types.ts'

export interface BreakEndEvent {
  key: string
  kind: BreakKind
  startedAt: number
  endedAt: number
  title: string
  body: string
}

export interface BreakEndPlan {
  event: BreakEndEvent | null
  playChime: boolean
  notification: ScheduledAlert | null
  nextKey: string | null
}

export function breakEndCopy(kind: BreakKind): { title: string; body: string } {
  if (kind === 'macro') {
    return {
      title: 'Break complete — ready to return to focus',
      body: 'The longer rest has finished.',
    }
  }
  return {
    title: 'Eye rest complete — ready to return to focus',
    body: 'The eye rest has finished.',
  }
}

export function breakEndAlertId(kind: BreakKind, endedAt: number): string {
  return `alert_return_${kind}_${endedAt}`
}

export function breakEndTag(kind: BreakKind): string {
  return `farfield-return-${kind}`
}

export function naturalBreakEnd(previous: SessionState, next: SessionState): BreakEndEvent | null {
  if (!isBreakPhase(previous.phase) || next.phase !== 'focus') return null
  if (!previous.currentBreakKind || previous.currentBreakStartedAt == null || !previous.sessionId) return null
  const record = next.breaks[next.breaks.length - 1]
  if (!record || record.outcome !== 'missed' || record.kind !== previous.currentBreakKind) return null
  if (record.at < previous.currentBreakStartedAt) return null
  const copy = breakEndCopy(record.kind)
  return {
    key: `${previous.sessionId}_${record.kind}_${previous.currentBreakStartedAt}`,
    kind: record.kind,
    startedAt: previous.currentBreakStartedAt,
    endedAt: record.at,
    title: copy.title,
    body: copy.body,
  }
}

export const BREAK_END_FRESHNESS_MS = 30_000

export function planBreakEndAlert(input: {
  previous: SessionState
  next: SessionState
  lastKey: string | null
  decision: AlertDecision
  at: number
}): BreakEndPlan {
  const event = naturalBreakEnd(input.previous, input.next)
  if (!event) {
    return { event: null, playChime: false, notification: null, nextKey: input.lastKey }
  }
  if (input.lastKey === event.key) {
    return { event, playChime: false, notification: null, nextKey: input.lastKey }
  }
  if (input.at - event.endedAt > BREAK_END_FRESHNESS_MS) {
    return { event, playChime: false, notification: null, nextKey: event.key }
  }
  return {
    event,
    playChime: input.decision.playChime,
    notification: input.decision.showOsNotification
      ? {
          id: breakEndAlertId(event.kind, event.endedAt),
          fireAt: event.endedAt,
          kind: event.kind,
          title: event.title,
          body: event.body,
          tag: breakEndTag(event.kind),
          cue: 'return',
        }
      : null,
    nextKey: event.key,
  }
}

export function decideBreakEndAlert(input: {
  dndPolicy: DndPolicy
  dndActive: boolean
  presentationActive: boolean
  presentationPolicy: 'defer' | 'downgrade'
  muted: boolean
  chimeEnabled: boolean
  notificationsEnabled: boolean
  permissionGranted: boolean
  isPrimaryDevice: boolean
  tabVisible: boolean
  reminderStyle: ReminderStyle
}): AlertDecision {
  return decideAlert(input)
}
