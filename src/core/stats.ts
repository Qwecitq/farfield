import { dayKey, startOfDay } from './format.ts'
import type { BreakRecord, SessionLog } from './types.ts'

export interface AdherenceSummary {
  completed: number
  snoozed: number
  skipped: number
  missed: number
  total: number
  rate: number
  eyeRestMs: number
}

export interface DayBreakdown {
  day: string
  screenTimeMs: number
  eyeRestMs: number
  byProfile: Record<string, number>
  adherence: AdherenceSummary
}

export interface AnalyticsSnapshot {
  today: DayBreakdown
  week: DayBreakdown[]
  weekScreenTimeMs: number
  weekEyeRestMs: number
  adherence: AdherenceSummary
  streakDays: number
}

function emptyAdherence(): AdherenceSummary {
  return { completed: 0, snoozed: 0, skipped: 0, missed: 0, total: 0, rate: 0, eyeRestMs: 0 }
}

export function summarizeBreaks(breaks: BreakRecord[], eyeRestMs = 0): AdherenceSummary {
  const summary = emptyAdherence()
  summary.eyeRestMs = eyeRestMs
  for (const item of breaks) {
    summary.total += 1
    if (item.snoozeCount > 0) summary.snoozed += 1
    if (item.outcome === 'completed') summary.completed += 1
    else if (item.outcome === 'skipped') summary.skipped += 1
    else summary.missed += 1
  }
  const denom = summary.completed + summary.skipped + summary.missed
  summary.rate = denom === 0 ? 0 : summary.completed / denom
  return summary
}

function sessionsForDay(sessions: SessionLog[], dayStart: number): SessionLog[] {
  const dayEnd = dayStart + 24 * 60 * 60 * 1000
  return sessions.filter((session) => session.startedAt >= dayStart && session.startedAt < dayEnd)
}

export function breakdownForDay(sessions: SessionLog[], dayStart: number): DayBreakdown {
  const daySessions = sessionsForDay(sessions, dayStart)
  const byProfile: Record<string, number> = {}
  let screenTimeMs = 0
  let eyeRestMs = 0
  const breaks: BreakRecord[] = []
  for (const session of daySessions) {
    screenTimeMs += session.screenTimeMs
    eyeRestMs += session.eyeRestMs
    byProfile[session.profileName] = (byProfile[session.profileName] ?? 0) + session.screenTimeMs
    breaks.push(...session.breaks)
  }
  return {
    day: dayKey(dayStart),
    screenTimeMs,
    eyeRestMs,
    byProfile,
    adherence: summarizeBreaks(breaks, eyeRestMs),
  }
}

export function computeStreak(sessions: SessionLog[], now: number): number {
  const completedDays = new Set<string>()
  for (const session of sessions) {
    if (session.breaks.some((item) => item.outcome === 'completed' && item.kind === 'micro')) {
      completedDays.add(dayKey(session.startedAt))
    }
  }
  let streak = 0
  let cursor = startOfDay(now)
  if (!completedDays.has(dayKey(cursor))) {
    cursor -= 24 * 60 * 60 * 1000
  }
  while (completedDays.has(dayKey(cursor))) {
    streak += 1
    cursor -= 24 * 60 * 60 * 1000
  }
  return streak
}

export function buildAnalytics(sessions: SessionLog[], now: number): AnalyticsSnapshot {
  const todayStart = startOfDay(now)
  const week: DayBreakdown[] = []
  for (let i = 6; i >= 0; i -= 1) {
    week.push(breakdownForDay(sessions, todayStart - i * 24 * 60 * 60 * 1000))
  }
  const weekSessions = sessions.filter((session) => session.startedAt >= todayStart - 6 * 24 * 60 * 60 * 1000)
  const weekBreaks = weekSessions.flatMap((session) => session.breaks)
  const weekEyeRestMs = weekSessions.reduce((sum, session) => sum + session.eyeRestMs, 0)
  return {
    today: breakdownForDay(sessions, todayStart),
    week,
    weekScreenTimeMs: week.reduce((sum, day) => sum + day.screenTimeMs, 0),
    weekEyeRestMs,
    adherence: summarizeBreaks(weekBreaks, weekEyeRestMs),
    streakDays: computeStreak(sessions, now),
  }
}

export function mergeLiveSession(sessions: SessionLog[], live: SessionLog | null): SessionLog[] {
  if (!live) return sessions
  const without = sessions.filter((session) => session.id !== live.id)
  return [...without, live]
}
