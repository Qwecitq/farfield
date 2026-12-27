import { describe, expect, it } from 'vitest'
import { exportSessionsCsv, exportSessionsJson } from './exportLogs.ts'
import { buildAnalytics, summarizeBreaks } from './stats.ts'
import type { SessionLog } from './types.ts'

const session: SessionLog = {
  id: 's1',
  startedAt: Date.parse('2026-12-27T10:00:00'),
  endedAt: Date.parse('2026-12-27T11:00:00'),
  profileId: 'classic',
  profileName: '20-20-20 Classic',
  taskLabel: 'Literature review',
  screenTimeMs: 40 * 60_000,
  eyeRestMs: 40_000,
  breaks: [
    {
      id: 'b1',
      at: Date.parse('2026-12-27T10:20:00'),
      kind: 'micro',
      outcome: 'completed',
      snoozeCount: 0,
      plannedDurationMs: 20_000,
      actualDurationMs: 20_000,
      profileId: 'classic',
      profileName: '20-20-20 Classic',
      taskLabel: 'Literature review',
    },
    {
      id: 'b2',
      at: Date.parse('2026-12-27T10:45:00'),
      kind: 'micro',
      outcome: 'skipped',
      snoozeCount: 1,
      plannedDurationMs: 20_000,
      actualDurationMs: 2_000,
      profileId: 'classic',
      profileName: '20-20-20 Classic',
      taskLabel: 'Literature review',
    },
  ],
}

describe('adherence stats and export', () => {
  it('summarizes completed, snoozed, and skipped breaks', () => {
    const summary = summarizeBreaks(session.breaks, session.eyeRestMs)
    expect(summary.completed).toBe(1)
    expect(summary.skipped).toBe(1)
    expect(summary.snoozed).toBe(1)
    expect(summary.rate).toBe(0.5)
  })

  it('builds a daily breakdown and streak', () => {
    const analytics = buildAnalytics([session], Date.parse('2026-12-27T18:00:00'))
    expect(analytics.today.screenTimeMs).toBe(40 * 60_000)
    expect(analytics.today.byProfile['20-20-20 Classic']).toBe(40 * 60_000)
    expect(analytics.streakDays).toBe(1)
    expect(analytics.week).toHaveLength(7)
  })

  it('exports JSON and CSV session logs', () => {
    const json = exportSessionsJson([session])
    expect(json).toContain('Literature review')
    const csv = exportSessionsCsv([session])
    expect(csv.split('\n')[0]).toContain('session_id')
    expect(csv).toContain('skipped')
  })
})
