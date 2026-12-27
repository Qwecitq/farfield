import { useEffect, useState } from 'react'

interface DailyRow {
  day: string
  visits: number
  activeUsers: number
  sessionsStarted: number
  breaksCompleted: number
  installs: number
  standaloneLaunches: number
}

interface Summary {
  generatedAt: string
  totals: {
    visits: number
    activeUsers: number
    sessionsStarted: number
    breaksCompleted: number
    installs: number
    appInstalled: number
    installAccepted: number
    standaloneLaunches: number
    standaloneDevices: number
  }
  daily: DailyRow[]
  platforms: Array<{ platform: string; visits: number; activeUsers: number; standaloneLaunches: number }>
  installModes: Array<{ installMode: string; visits: number; standaloneLaunches: number }>
}

const TOTALS: Array<[keyof Summary['totals'], string]> = [
  ['visits', 'Visits'],
  ['activeUsers', 'Active users'],
  ['sessionsStarted', 'Sessions started'],
  ['breaksCompleted', 'Breaks completed'],
  ['installs', 'Installs'],
  ['standaloneLaunches', 'Standalone launches'],
]

export default function StatsView() {
  const [summary, setSummary] = useState<Summary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tokenDraft, setTokenDraft] = useState('')
  const [token, setToken] = useState(() => sessionStorage.getItem('farfield.stats.token') ?? '')

  useEffect(() => {
    document.title = 'Farfield · Stats'
    let cancelled = false
    void fetch('/api/metrics/summary', {
      cache: 'no-store',
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    })
      .then(async (response) => {
        if (response.status === 401) throw new Error('token')
        if (!response.ok) throw new Error('unavailable')
        return (await response.json()) as Summary
      })
      .then((data) => {
        if (!cancelled) setSummary(data)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(
          reason instanceof Error && reason.message === 'token'
            ? 'Usage stats require a matching token.'
            : 'Stats are unavailable on this static host. Open Farfield from a server that stores usage counts to view them.',
        )
      })
    return () => {
      cancelled = true
    }
  }, [token])

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="wordmark">Farfield</div>
        <div className="muted">Usage stats</div>
      </header>
      <main className="main stats-main">
        <p className="eyebrow">Usage</p>
        <h1>Visits, sessions, and installs</h1>
        <p className="muted stats-lead">
          Anonymous counts across everyone who can open Farfield. Reloads and obvious crawlers are left out.
          No names, emails, or cookies are stored.
        </p>
        {error && <p className="stats-error">{error}</p>}
        {error === 'Usage stats require a matching token.' && (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault()
              const next = tokenDraft.trim()
              sessionStorage.setItem('farfield.stats.token', next)
              setError(null)
              setSummary(null)
              setToken(next)
            }}
          >
            <label className="field">
              <span>Stats token</span>
              <input
                type="password"
                autoComplete="off"
                value={tokenDraft}
                onChange={(event) => setTokenDraft(event.target.value)}
              />
            </label>
            <button className="btn" type="submit">Open stats</button>
          </form>
        )}
        {!summary && !error && <p className="muted">Loading counts…</p>}
        {summary && (
          <>
            <section className="stats-totals" aria-label="Totals">
              {TOTALS.map(([key, label]) => (
                <div key={key} className="stats-total">
                  <div className="stats-number tabular">{summary.totals[key]}</div>
                  <div className="muted">{label}</div>
                </div>
              ))}
            </section>
            <p className="muted stats-note">
              Installs count a device once if it accepted the install prompt, fired an app-installed event, or launched as an installed app
              ({summary.totals.installAccepted} prompt accepted, {summary.totals.appInstalled} app installed, {summary.totals.standaloneDevices} standalone-installed devices).
            </p>

            <section className="stats-section">
              <h2>Last 14 days</h2>
              <div className="stats-table-wrap">
                <table className="stats-table">
                  <thead>
                    <tr>
                      <th>Day</th>
                      <th>Visits</th>
                      <th>Active</th>
                      <th>Sessions</th>
                      <th>Breaks</th>
                      <th>Installs</th>
                      <th>Launches</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.daily.map((row) => (
                      <tr key={row.day}>
                        <td>{row.day}</td>
                        <td className="tabular">{row.visits}</td>
                        <td className="tabular">{row.activeUsers}</td>
                        <td className="tabular">{row.sessionsStarted}</td>
                        <td className="tabular">{row.breaksCompleted}</td>
                        <td className="tabular">{row.installs}</td>
                        <td className="tabular">{row.standaloneLaunches}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="stats-split">
              <div>
                <h2>Platform</h2>
                <table className="stats-table">
                  <thead>
                    <tr>
                      <th>Platform</th>
                      <th>Visits</th>
                      <th>Active</th>
                      <th>Standalone</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.platforms.map((row) => (
                      <tr key={row.platform}>
                        <td>{labelPlatform(row.platform)}</td>
                        <td className="tabular">{row.visits}</td>
                        <td className="tabular">{row.activeUsers}</td>
                        <td className="tabular">{row.standaloneLaunches}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div>
                <h2>Install mode</h2>
                <table className="stats-table">
                  <thead>
                    <tr>
                      <th>Mode</th>
                      <th>Visits</th>
                      <th>Standalone launches</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.installModes.map((row) => (
                      <tr key={row.installMode}>
                        <td>{row.installMode === 'standalone' ? 'Installed app' : 'Browser tab'}</td>
                        <td className="tabular">{row.visits}</td>
                        <td className="tabular">{row.standaloneLaunches}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <p className="muted stats-note">Updated {summary.generatedAt.replace('T', ' ').slice(0, 16)} UTC</p>
          </>
        )}
      </main>
    </div>
  )
}

function labelPlatform(platform: string): string {
  if (platform === 'ios') return 'iOS'
  if (platform === 'macos') return 'macOS'
  if (platform === 'android') return 'Android'
  if (platform === 'windows') return 'Windows'
  if (platform === 'linux') return 'Linux'
  return 'Other'
}
