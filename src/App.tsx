import { useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { useFarfield } from './app/useFarfield.ts'
import { useNativeFloatTimer } from './app/useNativeFloatTimer.ts'
import { useBreakShield } from './app/useBreakShield.ts'
import { DESKTOP_PAIRING_PAGE, DESKTOP_RELAY_URL, nativeShieldBridge } from './platform/shieldBridge.ts'
import { downloadText, exportSessionsCsv, exportSessionsJson } from './core/exportLogs.ts'
import { formatBreakCountdown, formatCountdown, formatDurationShort } from './core/format.ts'
import { resolvePairingJoin } from './core/pairing.ts'
import { appRootUrl } from './platform/appPaths.ts'
import { isBreakPhase } from './core/session.ts'
import { NATIVE_FULL_DISPLAY_CONSENT_VERSION } from './core/persistence.ts'
import type { Profile, ReminderStyle } from './core/types.ts'

function BreakSurface({
  app, gentleOnly = false,
}: {
  app: ReturnType<typeof useFarfield>
  gentleOnly?: boolean
}) {
  const { session, remaining } = app
  if (!isBreakPhase(session.phase) || app.presenting) return null
  const style = gentleOnly ? 'gentle' : session.profile.reminderStyle
  const seconds = formatBreakCountdown(remaining)
  const progress = session.clock.durationMs === 0 ? 1 : 1 - remaining / session.clock.durationMs
  const circumference = 2 * Math.PI * 78
  const isMacro = session.phase === 'macro_break'

  const actions = (
    <div className="controls" style={{ justifyContent: 'center' }}>
      <button className="btn" onClick={() => app.snooze(2)}>Snooze 2m</button>
      <button className="btn" onClick={() => app.snooze(5)}>Snooze 5m</button>
      <button className="btn" onClick={app.complete}>Complete</button>
      <button className="btn" onClick={app.skip}>Skip</button>
      <button className="btn" onClick={app.pause}>Pause</button>
    </div>
  )

  if (style === 'gentle') {
    return (
      <div className="banner" role="status">
        <div>
          <strong>{isMacro ? 'Longer rest' : 'Look 20 feet away'}</strong>
          <div className="muted tabular">{seconds}s remaining · blink slowly</div>
        </div>
        {actions}
      </div>
    )
  }

  return (
    <div className={`overlay ${style === 'strict' ? 'strict' : ''}`} role="dialog" aria-modal="true">
      <div className="break-card">
        <div className="ring-wrap">
          <svg width="180" height="180" viewBox="0 0 180 180" aria-hidden="true">
            <circle cx="90" cy="90" r="78" fill="none" stroke="var(--line)" strokeWidth="2" />
            <circle
              cx="90"
              cy="90"
              r="78"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * progress}
            />
          </svg>
          <div className="ring-label tabular">{seconds}</div>
        </div>
        <h2>{isMacro ? 'Step away from the screen' : 'Look toward the far field'}</h2>
        <p className="muted">
          {isMacro
            ? 'Stand, stretch, and let your eyes recover before the next block.'
            : 'Soften your gaze. Look about 20 feet away and blink slowly.'}
        </p>
        {actions}
      </div>
    </div>
  )
}

function BreakShieldSurface({ shield }: { shield: ReturnType<typeof useBreakShield> }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    button.current?.focus({ preventScroll: true })
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  return (
    <div className="overlay break-shield" data-farfield-break-shield role="dialog" aria-modal="true" aria-labelledby="break-shield-title" aria-describedby="break-shield-description">
      <div className="break-card">
        <p className="shield-kicker">Time for a screen break</p>
        <h2 id="break-shield-title">{shield.phase === 'walkAway' ? 'Walk Away' : 'Look Away'}</h2>
        <div className="shield-countdown tabular" aria-label="Shield countdown">{formatCountdown(shield.shieldRemaining)}</div>
        <p id="break-shield-description">{shield.phase === 'walkAway' ? 'Stand up, stretch and step away from the screen.' : 'Look toward something about 20 feet away and blink gently.'}</p>
        <button ref={button} className="btn primary shield-override" type="button" onClick={shield.override}>Dismiss shield now</button>
        <p className="muted">Ctrl + Delete or Esc · closes this shield only; the break timer continues.</p>
      </div>
    </div>
  )
}

function FocusView({ app, floatSupported, openFloatTimer, floatError }: { app: ReturnType<typeof useFarfield>; floatSupported: boolean; openFloatTimer: () => Promise<void>; floatError: string }) {
  const { session, remaining } = app
  const idle = session.phase === 'idle'
  const paused = session.phase === 'paused'
  const caption = idle
    ? 'until the session begins'
    : paused
      ? 'paused'
      : session.phase === 'snoozed'
        ? 'snoozed · break returns shortly'
        : session.deferredBreak
          ? 'break deferred while presenting'
          : isBreakPhase(session.phase)
            ? 'eye rest'
            : 'until eye rest'

  return (
    <section className="focus-stage">
      <div className="mode-name">{session.profile.name}</div>
      {app.roomSyncMessage && <p className="muted" role="status">{app.roomSyncMessage}</p>}
      <input
        className="task-input"
        value={session.taskLabel}
        placeholder="Optional task, e.g. Literature review"
        onChange={(event) => app.setTask(event.target.value)}
      />
      <div className="countdown tabular">{formatCountdown(remaining)}</div>
      <div className="caption">{caption}</div>
      {app.desktopShell && app.store.settings.nativeShieldNeedsReenable && (
        <p className="muted" role="note">Break Shield now covers the full display, including normal system bars. Your previous desktop shield was switched off for this upgrade. <button type="button" className="text-btn" onClick={() => app.setView('platform')}>Review and re-enable Break Shield</button></p>
      )}
      {app.store.settings.breakShieldEnabled && (session.profile.microDurationSec > 60 || session.profile.macroDurationMin > 15) && (
        <p className="muted" role="note">This preset includes a longer break than the shield safety limit (60 seconds Look Away or 15 minutes Walk Away). Your timer continues after the shield closes.</p>
      )}
      <div className="controls">
        <button className="btn primary" onClick={() => void app.toggle()}>
          {idle ? 'Start' : paused ? 'Resume' : 'Pause'}
        </button>
        {!idle && (
          <button className="btn" onClick={app.reset}>
            Reset
          </button>
        )}
        {isBreakPhase(session.phase) && (
          <button className="btn" onClick={() => app.snooze(2)}>
            Snooze
          </button>
        )}
      </div>
      <div className="quiet-row">
        {app.profiles.map((profile) => (
          <button
            key={profile.id}
            className={profile.id === session.profile.id ? 'active' : ''}
            onClick={() => app.selectProfile(profile)}
          >
            {profile.name.replace('20-20-20 ', '')}
          </button>
        ))}
      </div>
      <div className="quiet-row">
        <button className={app.presenting ? 'active' : ''} onClick={() => app.setPresenting(!app.presenting)}>
          {app.presenting ? 'Presenting · on' : 'Presenting'}
        </button>
        {floatSupported && (
          <button onClick={() => void openFloatTimer()}>Float timer</button>
        )}
      </div>
      {floatError && <p className="muted" role="status">{floatError}</p>}
      {idle && (
        <button className="text-btn" style={{ marginTop: '1.2rem' }} onClick={app.practice}>
          Try the eye-rest cue
        </button>
      )}
      <p className="hint">Space start or pause · R reset · S snooze · M mute</p>
    </section>
  )
}

function ProfilesView({ app }: { app: ReturnType<typeof useFarfield> }) {
  const [selectedId, setSelectedId] = useState(app.session.profile.id)
  const selected = app.profiles.find((profile) => profile.id === selectedId) ?? app.profiles[0]
  const [draft, setDraft] = useState<Profile>(selected)

  const choose = (profile: Profile) => {
    setSelectedId(profile.id)
    setDraft(profile)
  }

  const update = (patch: Partial<Profile>) => setDraft((current) => ({ ...current, ...patch }))

  return (
    <section className="panel">
      <h1>Workflows</h1>
      <p className="muted">Edit a research preset or save a custom profile. Changes stay on this device.</p>
      <div className="profile-list">
        {app.profiles.map((profile) => (
          <button
            key={profile.id}
            className={profile.id === selected.id ? 'active' : ''}
            onClick={() => choose(profile)}
          >
            <strong>{profile.name}</strong>
            <div className="muted">{profile.description}</div>
          </button>
        ))}
      </div>
      <div className="card stack">
        <label className="field">
          <span>Name</span>
          <input value={draft.name} onChange={(event) => update({ name: event.target.value })} />
        </label>
        <div className="row">
          <label className="field">
            <span>Micro-break interval (min)</span>
            <input
              type="number"
              min={0.1}
              step={1}
              value={draft.microIntervalMin}
              onChange={(event) => update({ microIntervalMin: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            <span>Micro-break duration (sec)</span>
            <input
              type="number"
              min={5}
              value={draft.microDurationSec}
              onChange={(event) => update({ microDurationSec: Number(event.target.value) })}
            />
          </label>
        </div>
        <div className="row">
          <label className="field">
            <span>Macro-break interval</span>
            <select
              value={draft.macroInterval.kind}
              onChange={(event) =>
                update({
                  macroInterval: {
                    kind: event.target.value as 'cycles' | 'minutes',
                    every: draft.macroInterval.every,
                  },
                })
              }
            >
              <option value="cycles">Every N cycles</option>
              <option value="minutes">Every N minutes</option>
            </select>
          </label>
          <label className="field">
            <span>Macro interval value</span>
            <input
              type="number"
              min={1}
              value={draft.macroInterval.every}
              onChange={(event) =>
                update({ macroInterval: { ...draft.macroInterval, every: Number(event.target.value) } })
              }
            />
          </label>
          <label className="field">
            <span>Macro-break duration (min)</span>
            <input
              type="number"
              min={1}
              value={draft.macroDurationMin}
              onChange={(event) => update({ macroDurationMin: Number(event.target.value) })}
            />
          </label>
        </div>
        {(draft.microDurationSec > 60 || draft.macroDurationMin > 15) && (
          <p className="muted" role="note">Break Shield covers at most 60 seconds for Look Away or 15 minutes for Walk Away. A longer configured timer continues after the shield automatically closes.</p>
        )}
        <div className="row">
          <label className="field">
            <span>Reminder style</span>
            <select
              value={draft.reminderStyle}
              onChange={(event) => update({ reminderStyle: event.target.value as ReminderStyle })}
            >
              <option value="gentle">Gentle banner</option>
              <option value="standard">Standard overlay</option>
              <option value="strict">Strict rest curtain</option>
            </select>
          </label>
          <label className="field">
            <span>Chime</span>
            <select
              value={draft.chimeTone}
              onChange={(event) => update({ chimeTone: event.target.value as Profile['chimeTone'] })}
            >
              <option value="soft">Soft</option>
              <option value="bell">Bell</option>
              <option value="wood">Wood</option>
            </select>
          </label>
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.chimeEnabled}
            onChange={(event) => update({ chimeEnabled: event.target.checked })}
          />
          Play chime
        </label>
        <div className="row">
          <button className="text-btn" type="button" onClick={() => void app.testChime(draft.chimeTone)}>
            Test chime
          </button>
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={draft.notificationsEnabled}
            onChange={(event) => update({ notificationsEnabled: event.target.checked })}
          />
          Allow notifications for this workflow
        </label>
        <div className="row">
          <button className="btn primary" onClick={() => { app.saveProfile(draft); app.selectProfile(draft) }}>
            Save
          </button>
          <button className="btn" onClick={() => app.addProfile(draft, `${draft.name} copy`)}>
            Save as new
          </button>
          {draft.builtIn ? (
            <button className="btn" onClick={() => app.restoreProfile(draft.id)}>Restore preset</button>
          ) : (
            <button className="btn" onClick={() => app.removeProfile(draft.id)}>Delete</button>
          )}
        </div>
      </div>
    </section>
  )
}

function LogView({ app }: { app: ReturnType<typeof useFarfield> }) {
  const { analytics } = app
  const max = Math.max(1, ...analytics.week.map((day) => day.screenTimeMs))
  const profiles = Object.entries(analytics.today.byProfile)
  const [selectedDay, setSelectedDay] = useState<string | null>(null)

  return (
    <section className="panel">
      <h1>Log</h1>
      <p className="muted">Screen time, eye-rest adherence, and a seven-day view. Stored only on this device.</p>
      <div className="card stack">
        <h2>Today</h2>
        <p>
          {formatDurationShort(analytics.today.screenTimeMs)} screen time · {formatDurationShort(analytics.today.eyeRestMs)} eye rest
        </p>
        {profiles.length === 0 ? (
          <p className="muted">No completed intervals yet today.</p>
        ) : (
          profiles.map(([name, ms]) => (
            <div key={name} className="row" style={{ justifyContent: 'space-between' }}>
              <span>{name}</span>
              <span className="tabular muted">{formatDurationShort(ms)}</span>
            </div>
          ))
        )}
      </div>
      <div className="card stack">
        <h2>Seven-day trend</h2>
        <p className="muted">Screen time, minutes</p>
        <div className="chart">
          <div className="y-axis tabular">
            <span>{Math.round(max / 60000)}</span>
            <span>{Math.round(max / 120000)}</span>
            <span>0</span>
          </div>
          <div className="bars">
            {analytics.week.map((day) => (
              <button
                key={day.day}
                className="bar"
                title={`${day.day}: ${formatDurationShort(day.screenTimeMs)}`}
                onClick={() => setSelectedDay(day.day)}
                onMouseEnter={() => setSelectedDay(day.day)}
              >
                <i style={{ height: `${(day.screenTimeMs / max) * 100}%` }} />
                <em className="tabular">{Math.round(day.screenTimeMs / 60000)}</em>
              </button>
            ))}
          </div>
        </div>
        <div className="chart-days">
          {analytics.week.map((day) => (
            <span key={day.day} className="muted" style={{ flex: 1, textAlign: 'center', fontSize: '0.75rem' }}>
              {day.day.slice(5)}
            </span>
          ))}
        </div>
        {selectedDay && (
          <p className="muted">
            {selectedDay}: {formatDurationShort(analytics.week.find((day) => day.day === selectedDay)?.screenTimeMs ?? 0)} screen time
          </p>
        )}
      </div>
      <div className="card stack">
        <h2>Adherence</h2>
        <p>
          {Math.round(analytics.adherence.rate * 100)}% completed
          {' · '}
          {analytics.adherence.completed} completed
          {' · '}
          {analytics.adherence.snoozed} snoozed
          {' · '}
          {analytics.adherence.skipped} skipped
          {' · '}
          {analytics.adherence.missed} missed
        </p>
        <p className="muted">
          Consecutive days with a completed eye rest: {analytics.streakDays}
        </p>
        <div className="row">
          <button
            className="btn"
            onClick={() => downloadText('farfield-sessions.json', exportSessionsJson(app.store.sessions), 'application/json')}
          >
            Export JSON
          </button>
          <button
            className="btn"
            onClick={() => downloadText('farfield-sessions.csv', exportSessionsCsv(app.store.sessions), 'text/csv')}
          >
            Export CSV
          </button>
        </div>
      </div>
    </section>
  )
}

function PlatformView({ app }: { app: ReturnType<typeof useFarfield> }) {
  const ios = useMemo(() => /iPhone|iPad|iPod/i.test(navigator.userAgent), [])
  const horizon = app.horizon
  const [relayDraft, setRelayDraft] = useState(app.desktopShell ? DESKTOP_RELAY_URL : app.store.settings.relayUrl)
  const [relayMessage, setRelayMessage] = useState<string | null>(null)
  const [joinCode, setJoinCode] = useState('')
  const [joinMessage, setJoinMessage] = useState<string | null>(null)
  const [qrSvg, setQrSvg] = useState('')

  const pairingLink =
    app.store.settings.roomId && app.store.settings.roomToken && app.pairedRelayUrl
      ? `${app.desktopShell ? DESKTOP_PAIRING_PAGE : appRootUrl()}?pair=${encodeURIComponent(app.store.settings.roomId)}&token=${encodeURIComponent(app.store.settings.roomToken)}&relay=${encodeURIComponent(app.pairedRelayUrl)}`
      : ''

  useEffect(() => {
    if (!pairingLink) {
      setQrSvg('')
      return
    }
    void QRCode.toString(pairingLink, { type: 'svg', margin: 1, width: 168, color: { dark: '#1c1b18', light: '#faf8f4' } }).then(
      setQrSvg,
    )
  }, [pairingLink])

  return (
    <section className="panel">
      <h1>Background</h1>
      <p className="muted">
        Notification health, the scheduled break horizon, relay connection, and device pairing.
      </p>
      {app.installHint || ios ? (
        <div className="card stack">
          <h2>iPhone and iPad setup</h2>
          <p>
            On iOS 16.4 or later, add Farfield to the Home Screen, open it from that icon, then enable notifications.
            A Safari tab alone cannot receive Web Push.
          </p>
        </div>
      ) : null}
      <div className="card stack">
        <h2>Relay</h2>
        <label className="field">
          <span>Relay URL</span>
          <input
            value={relayDraft}
            disabled={app.desktopShell}
            placeholder={app.relayBuiltIn ? 'Built-in relay' : app.relayDefault ? 'Default relay' : 'https://your-relay.example'}
            onChange={(event) => setRelayDraft(event.target.value)}
          />
        </label>
        <p className="muted">{app.desktopShell ? 'Desktop uses Farfield’s built-in public relay. Custom relay URLs remain available in the web app.' : 'Leave this field empty and save to use the default relay.'}</p>
        <div className="row">
          <button
            className="btn primary" disabled={app.desktopShell}
            onClick={() => {
              app.updateSettings({ relayUrl: relayDraft.trim() })
              setRelayMessage('Relay URL saved.')
            }}
          >
            Save
          </button>
          <button
            className="btn"
            onClick={() => {
              void app.checkRelay(relayDraft.trim()).then((result) => {
                setRelayMessage(result.ok ? 'Relay is reachable.' : 'Relay is not reachable.')
              })
            }}
          >
            Check connection
          </button>
        </div>
        <p className="muted">{relayMessage ?? (app.relayBuiltIn && app.relayOk ? 'Built-in relay reachable' : app.relayDefault && app.relayOk ? 'Default relay reachable' : app.activeRelayUrl ? (app.relayOk ? 'Relay reachable' : 'Relay not checked yet') : 'No relay configured. Local timing still works.')}</p>
      </div>
      <div className="card stack">
        <h2>Pair another device</h2>
        <p className="muted">Create a room on this device, then scan the code or enter it on the other device. The countdown, controls, and active preset are shared; your task labels and log stay on this device.</p>
        {app.roomSyncMessage && <p className="muted" role="status">{app.roomSyncMessage}</p>}
        <div className="row">
          <button className="btn primary" onClick={() => void app.createPairing()}>
            Create pairing code
          </button>
        </div>
        {app.store.settings.roomId && (
          <>
            <p>Sync code: <span className="tabular">{app.store.settings.roomId}</span></p>
            <p className="muted">Room token: {app.store.settings.roomToken}</p>
            {qrSvg ? <div className="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} /> : <p className="muted">A reachable relay is needed to render a pairing QR code.</p>}
          </>
        )}
        <label className="field">
          <span>Join with code</span>
          <input
            value={joinCode}
            placeholder="Paste a pairing link or room:token"
            onChange={(event) => setJoinCode(event.target.value)}
          />
        </label>
        <button
          className="btn"
          onClick={() => {
            const resolved = resolvePairingJoin(joinCode, relayDraft.trim() || app.activeRelayUrl || app.store.settings.relayUrl)
            if (!resolved.ok) {
              setJoinMessage(resolved.error)
              return
            }
            setJoinMessage(null)
            void app.joinPairing(resolved.roomId, resolved.token, resolved.relay)
          }}
        >
          Join room
        </button>
        {joinMessage && <p className="muted">{joinMessage}</p>}
      </div>
      <div className="card">
        <h2>Runtime</h2>
        <div className="status-grid">
          <div><div className="muted">Shell</div>{app.desktopShell ? 'Desktop companion' : app.store.device.shell}</div>
          <div><div className="muted">Platform</div>{app.store.device.platform}</div>
          <div><div className="muted">Device</div>{app.store.device.name}</div>
          <div><div className="muted">Relay</div>{app.relayOk ? 'Reachable' : 'Local only'}</div>
        </div>
      </div>
      <div className="card stack">
        <h2>Notifications</h2>
        <p>Permission: {app.health?.notifications ?? 'unknown'}</p>
        <p className="muted">Service worker: {app.health?.serviceWorker ?? 'unknown'}</p>
        <p className="muted">Background alerts use standards-based Web Push after this device is paired to a relay room.</p>
        <button className="btn primary" onClick={() => void app.enableNotifications()}>
          Enable notifications
        </button>
        {(app.health?.guidance ?? []).map((line) => (
          <p key={line} className="muted">{line}</p>
        ))}
      </div>
      <div className="card stack">
        <h2>Schedule horizon</h2>
        <p className="muted">
          {horizon ? `${horizon.alerts.length} upcoming alerts · rolling window ${horizon.rollingWindow} · iOS cap ${horizon.iosLimit}` : 'No horizon yet'}
        </p>
        {(horizon?.alerts ?? []).slice(0, 6).map((alert) => (
          <div key={alert.id} className="row" style={{ justifyContent: 'space-between' }}>
            <span>{alert.title}</span>
            <span className="muted tabular">{new Date(alert.fireAt).toLocaleTimeString()}</span>
          </div>
        ))}
      </div>
      <div className="card stack">
        <h2>Device lease</h2>
        <p>Role: {app.debugMode && app.simulation.virtualPeerHoldsLease ? 'follower' : (app.lease?.role ?? 'unclaimed')}</p>
        <p className="muted">
          Holder:{' '}
          {app.debugMode && app.simulation.virtualPeerHoldsLease
            ? (app.simulation.virtualPeer?.name ?? 'Idle phone')
            : (app.lease?.lease?.holderName ?? 'none')}
        </p>
        <button className="btn" onClick={() => void app.takeControl()}>Take control on this device</button>
      </div>
      <div className="card stack">
        <h2>Focus and idle</h2>
        <label className="row">
          <input type="checkbox" checked={app.store.settings.breakShieldEnabled} onChange={event => {
            const enabled = event.target.checked
            app.updateSettings({ breakShieldEnabled: enabled, ...(app.desktopShell ? {
              nativeShieldCoverageConsentVersion: enabled ? NATIVE_FULL_DISPLAY_CONSENT_VERSION : 0,
              nativeShieldNeedsReenable: false,
            } : {}) })
          }} />
          <span>Use optional break shield on this device</span>
        </label>
        {app.desktopShell && app.store.settings.nativeShieldNeedsReenable && (
          <p className="muted" role="note">Full-display coverage is new. Your previous desktop shield setting has been turned off. Re-enable it above only if you want the entire display covered.</p>
        )}
        <p className="muted">
          {nativeShieldBridge()
            ? 'The desktop app covers each full display, including the ordinary Dock or taskbar where supported, during Look Away and Walk Away. It releases automatically or immediately with Ctrl + Delete / Esc. Protected system screens and recovery controls remain available.'
            : 'In your browser, Farfield can cover only its own page during Look Away and Walk Away. It cannot lock other apps.'}
          {' '}Dismiss at any time; this never changes the shared timer. The local shield is capped at 60 seconds for Look Away and 15 minutes for Walk Away.
        </p>
        <label className="field">
          <span>Alert volume · {app.store.settings.alertVolume}%</span>
          <input type="range" min="0" max="100" step="1" value={app.store.settings.alertVolume}
            onChange={event => app.updateSettings({ alertVolume: Number(event.target.value) })} aria-label="Alert volume" />
        </label>
        <label className="row">
          <input type="checkbox" checked={app.store.settings.muted} onChange={event => app.updateSettings({ muted: event.target.checked })} />
          <span>Mute Farfield chimes</span>
        </label>
        <button className="btn" type="button" onClick={() => void app.testChime(app.session.profile.chimeTone)} disabled={app.store.settings.muted || app.store.settings.alertVolume === 0}>Test alert chime</button>
        <p className="muted">100% uses Farfield’s bounded, more audible pulsing chime. Very low system volume, muted audio or small speakers may still make it hard to hear. Farfield does not change system volume or notification sound settings.</p>
        <label className="field">
          <span>Do Not Disturb policy</span>
          <select
            value={app.store.settings.dndPolicy}
            onChange={(event) => app.updateSettings({ dndPolicy: event.target.value as 'respect' | 'allow_alerts' })}
          >
            <option value="respect">Respect OS Focus / DND</option>
            <option value="allow_alerts">Allow alerts anyway</option>
          </select>
        </label>
        <label className="field">
          <span>Idle policy</span>
          <select
            value={app.store.settings.idlePolicy}
            onChange={(event) => app.updateSettings({ idlePolicy: event.target.value as 'pause' | 'credit_rest' })}
          >
            <option value="pause">Pause when idle</option>
            <option value="credit_rest">Credit natural eye rest</option>
          </select>
        </label>
        {app.statusNote && <p className="muted">{app.statusNote}</p>}
      </div>
      {app.debugMode && (
        <div className="card stack">
          <h2>Reviewer simulations</h2>
          <div className="row">
            <button className="btn" onClick={() => app.setSimulation((current) => ({ ...current, suspended: true }))}>
              Simulate mobile suspension
            </button>
            <button className="btn" onClick={() => app.setSimulation((current) => ({ ...current, suspended: false }))}>
              Resume from suspension
            </button>
          </div>
          <div className="row">
            <button className="btn" onClick={() => app.setSimulation((current) => ({ ...current, idleMs: 120_000 }))}>
              Simulate desktop idle
            </button>
            <button className="btn" onClick={() => app.setSimulation((current) => ({ ...current, sleeping: true }))}>
              Simulate sleep
            </button>
            <button className="btn" onClick={() => app.setSimulation((current) => ({ ...current, sleeping: false, idleMs: null }))}>
              Wake
            </button>
            <button
              className="btn"
              onClick={() => app.setSimulation((current) => ({ ...current, presentationActive: !current.presentationActive }))}
            >
              Toggle presentation
            </button>
            <button
              className="btn"
              onClick={() => app.setSimulation((current) => ({ ...current, dndActive: !current.dndActive }))}
            >
              Toggle Focus / DND
            </button>
          </div>
          <div className="row">
            <button
              className="btn"
              onClick={() =>
                app.setSimulation((current) => ({
                  ...current,
                  virtualPeer: {
                    deviceId: 'peer_phone',
                    platform: 'ios',
                    name: 'Idle phone',
                    shell: 'pwa',
                  },
                  virtualPeerHoldsLease: true,
                }))
              }
            >
              Simulate secondary device lease
            </button>
            <button
              className="btn"
              onClick={() => app.setSimulation((current) => ({ ...current, virtualPeerHoldsLease: false, virtualPeer: null }))}
            >
              Clear secondary device
            </button>
          </div>
        </div>
      )}
      <div className="card stack">
        <h2>Setup</h2>
        <p>1. Host the relay, then paste its address above and check the connection.</p>
        <p>2. Create a pairing code on the first device and join from the Mac, PC, or phone.</p>
        <p>3. On iPhone or iPad, add Farfield to the Home Screen before enabling notifications.</p>
        <p>4. In the desktop companion, choose Float timer in Focus to keep the current countdown above other apps. In a supporting desktop browser, Float timer uses the browser’s picture-in-picture window.</p>
      </div>
    </section>
  )
}

async function openMiniTimer(read: () => ReturnType<typeof useFarfield>, allowed: () => boolean) {
  const pipApi = (window as Window & {
    documentPictureInPicture?: { requestWindow: (options?: { width?: number; height?: number }) => Promise<Window> }
  }).documentPictureInPicture
  if (!pipApi) return
  const pip = await pipApi.requestWindow({ width: 280, height: 200 })
  const style = pip.document.createElement('style')
  style.textContent = `
    body { margin: 0; background: #f4f1ea; color: #1c1b18; font-family: Georgia, serif; display: flex; align-items: center; justify-content: center; height: 100vh; }
    .time { font-size: 42px; font-variant-numeric: tabular-nums; }
    .label { font-family: sans-serif; font-size: 12px; color: #6f6a62; text-align: center; }
  `
  pip.document.head.append(style)
  const root = pip.document.createElement('div')
  root.innerHTML = `<div><div class="time" id="pip-time">--:--</div><div class="label" id="pip-phase">Farfield</div><button id="pip-action" disabled>Start</button></div>`
  pip.document.body.append(root)
  const action = pip.document.getElementById('pip-action') as HTMLButtonElement
  let observed: {phase: ReturnType<typeof read>['session']['phase']; token: string} | null = null
  action.addEventListener('click', () => {
    const current = read()
    if (observed && allowed() && !current.floatTimerUncertain && observed.phase === current.session.phase && observed.token === current.floatActionToken) void current.floatAction(observed.phase, observed.token)
  })
  const tick = () => {
    const node = pip.document.getElementById('pip-time')
    const app = read()
    if (node) node.textContent = app.floatTimerUncertain ? '--:--' : formatCountdown(app.remaining)
    observed = allowed() && !app.floatTimerUncertain && ['idle','focus','paused','snoozed'].includes(app.session.phase) ? {phase: app.session.phase, token: app.floatActionToken} : null
    action.disabled = !observed
    action.textContent = app.session.phase === 'idle' ? 'Start' : app.session.phase === 'paused' ? 'Resume' : 'Pause'
    const status = pip.document.getElementById('pip-phase')
    if (status) status.textContent = app.floatTimerUncertain ? 'Sync uncertain' : app.session.phase
  }
  tick()
  const handle = window.setInterval(() => {
    if (pip.closed) {
      window.clearInterval(handle)
      return
    }
    tick()
  }, 250)
}

export default function App() {
  const app = useFarfield()
  const latestApp = useRef(app)
  latestApp.current = app
  const shieldActive = useRef(false)
  const nativeFloat = useNativeFloatTimer({
    remainingMs: Math.max(0, Math.floor(app.remaining)), phase: app.session.phase,
    uncertain: app.floatTimerUncertain, actionToken: app.floatActionToken,
  }, (phase, token) => { if (!shieldActive.current && !latestApp.current.pendingPairing) void latestApp.current.floatAction(phase, token) })
  const [webFloatError, setWebFloatError] = useState('')
  const openFloatTimer = async () => {
    if (nativeFloat.supported) return nativeFloat.show()
    setWebFloatError('')
    try { await openMiniTimer(() => latestApp.current, () => !shieldActive.current && !latestApp.current.pendingPairing) }
    catch { setWebFloatError('Could not open the browser float timer. Check picture-in-picture permissions.') }
  }
  const shield = useBreakShield({
    enabled: app.store.settings.breakShieldEnabled, eligible: app.shieldEligible,
    breakKey: app.shieldKey, phase: app.shieldPhase, remainingMs: app.remaining,
    contextTrusted: app.shieldContextTrusted, nonBreakObserved: app.shieldNonBreakObserved,
  })

  shieldActive.current = shield.active
  return (
    <div className="app-shell">
      <header className="topbar" inert={shield.active || undefined}>
        <div className="wordmark">Farfield</div>
        <nav className="nav">
          {([
            ['focus', 'Focus'],
            ['profiles', 'Workflows'],
            ['log', 'Log'],
            ['platform', 'Background'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              aria-current={app.view === id ? 'page' : undefined}
              onClick={() => app.setView(id)}
            >
              {label}
            </button>
          ))}
          <button onClick={() => app.setTheme(app.store.settings.theme === 'light' ? 'dark' : app.store.settings.theme === 'dark' ? 'sepia' : 'light')}>
            {app.store.settings.theme === 'light' ? 'Light' : app.store.settings.theme === 'dark' ? 'Dark' : 'Sepia'}
          </button>
        </nav>
      </header>
      <main className="main" inert={shield.active || undefined}>
        {app.view === 'focus' && <FocusView app={app} floatSupported={nativeFloat.supported || (!app.desktopShell && app.pipSupported)} openFloatTimer={openFloatTimer} floatError={nativeFloat.error || webFloatError} />}
        {app.view === 'profiles' && <ProfilesView app={app} />}
        {app.view === 'log' && <LogView app={app} />}
        {app.view === 'platform' && <PlatformView app={app} />}
      </main>
      {shield.active ? <BreakShieldSurface shield={shield} /> : app.view === 'focus' && <BreakSurface app={app} gentleOnly={app.store.settings.breakShieldEnabled} />}
      {app.pendingPairing && <PairingConfirm app={app} />}
    </div>
  )
}

function PairingConfirm({ app }: { app: ReturnType<typeof useFarfield> }) {
  const pending = app.pendingPairing
  if (!pending) return null
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="pairing-confirm-title">
      <div className="break-card pairing-card">
        {pending.status === 'confirm' ? (
          <>
            <h2 id="pairing-confirm-title">Confirm relay connection</h2>
            <p>Farfield will connect this device to the relay below. Check the address before continuing.</p>
            <p className="pairing-label">Origin</p>
            <p className="pairing-origin">{pending.origin}</p>
            <p className="pairing-label">Relay URL</p>
            <p className="pairing-url">{pending.relay}</p>
            <div className="controls">
              <button className="btn primary" onClick={() => void app.confirmPendingPairing()}>
                Confirm
              </button>
              <button className="btn" onClick={() => app.cancelPendingPairing()}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 id="pairing-confirm-title">Pairing link not used</h2>
            <p>{pending.error}</p>
            <div className="controls">
              <button className="btn" onClick={() => app.cancelPendingPairing()}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
