import type { SessionLog } from './types.ts'

export function exportSessionsJson(sessions: SessionLog[]): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      sessions,
    },
    null,
    2,
  )
}

function csvEscape(value: string | number): string {
  const text = String(value)
  if (/[",\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`
  return text
}

export function exportSessionsCsv(sessions: SessionLog[]): string {
  const header = [
    'session_id',
    'started_at',
    'ended_at',
    'profile',
    'task',
    'screen_time_ms',
    'eye_rest_ms',
    'break_kind',
    'break_outcome',
    'snooze_count',
    'break_at',
  ]
  const rows = [header.join(',')]
  for (const session of sessions) {
    if (session.breaks.length === 0) {
      rows.push(
        [
          session.id,
          new Date(session.startedAt).toISOString(),
          session.endedAt ? new Date(session.endedAt).toISOString() : '',
          session.profileName,
          session.taskLabel,
          session.screenTimeMs,
          session.eyeRestMs,
          '',
          '',
          '',
          '',
        ]
          .map(csvEscape)
          .join(','),
      )
      continue
    }
    for (const item of session.breaks) {
      rows.push(
        [
          session.id,
          new Date(session.startedAt).toISOString(),
          session.endedAt ? new Date(session.endedAt).toISOString() : '',
          session.profileName,
          session.taskLabel,
          session.screenTimeMs,
          session.eyeRestMs,
          item.kind,
          item.outcome,
          item.snoozeCount,
          new Date(item.at).toISOString(),
        ]
          .map(csvEscape)
          .join(','),
      )
    }
  }
  return rows.join('\n')
}

export function downloadText(filename: string, contents: string, mime: string): void {
  const blob = new Blob([contents], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}
