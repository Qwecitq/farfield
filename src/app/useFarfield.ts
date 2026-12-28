import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { installAudioUnlock, playChime, stopChime, unlockAudio } from '../audio/chime.ts'
import { breakIdentity, freshSharedBreak, freshSharedSnapshot, shieldPhase } from '../core/breakShield.ts'
import { decideBreakEndAlert, planBreakEndAlert } from '../core/breakEnd.ts'
import { DeviceLeaseCoordinator } from '../core/coordinator.ts'
import { decideAlert } from '../core/dnd.ts'
import { formatCountdown } from '../core/format.ts'
import { scheduledHorizon, shouldClearScheduledAlerts } from '../core/horizonDispatch.ts'
import { statusNoteForLeaseRole } from '../core/leaseNote.ts'
import { clearPairingSearch, pendingPairingFromSearch, type PendingPairing } from '../core/pairing.ts'
import { applyIdleAwareness, applySleepWake } from '../core/idle.ts'
import {
  allProfiles,
  appendSession,
  loadStore,
  migrateNativeShieldConsent,
  persistProfiles,
  saveStore,
  sanitizeAlertVolume,
  withActiveSession,
} from '../core/persistence.ts'
import { findProfile } from '../core/profiles.ts'
import {
  createCustomProfile,
  deleteCustomProfile,
  resetBuiltinProfile,
  upsertProfile,
} from '../core/profiles.ts'
import { listenForInstallMetrics, recordAppOpen, recordMetric } from '../platform/metrics.ts'
import { reconcileAfterSuspension } from '../core/reconcile.ts'
import { materializeRoomSession, type TimerObservation } from '../core/roomTimer.ts'
import { RoomTimerClient, type TimerResult } from '../platform/roomTimerSync.ts'
import {
  applyProfile,
  completeBreak,
  createIdleSession,
  deferActiveBreak,
  isBreakPhase,
  pauseSession,
  practiceEyeRest,
  reconcileSession,
  remainingForDisplay,
  resetSession,
  resumeSession,
  setTaskLabel,
  skipBreak,
  snoozeBreak,
  startSession,
  tickSession,
  titleForState,
  toSessionLog,
} from '../core/session.ts'
import { buildAnalytics, mergeLiveSession } from '../core/stats.ts'
import type {
  AppSettings,
  HorizonPlan,
  LeaseSnapshot,
  PermissionHealth,
  Profile,
  SessionState,
  SimulationState,
  Theme,
} from '../core/types.ts'
import { createPlatform } from '../platform/createPlatform.ts'
import { DESKTOP_RELAY_URL, nativeShieldBridge } from '../platform/shieldBridge.ts'
import { WebDesktopBridge } from '../platform/desktopBridge.ts'
import { appBasePath, serviceWorkerUrl } from '../platform/appPaths.ts'
import {
  configuredDefaultRelayUrl,
  fetchRelayHealth,
  persistedRelayUrl,
  registerRoom,
  resolveRelayUrl,
  subscribeWebPush,
  uploadHorizon,
} from '../platform/relaySync.ts'
import { releaseDeferredBreak } from '../core/session.ts'

function clearPairingLocation(): void {
  if (typeof window === 'undefined') return
  const next = `${window.location.pathname}${clearPairingSearch(window.location.search)}${window.location.hash}`
  window.history.replaceState({}, '', next)
}

function randomToken(length: number): string {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, length)
}

const defaultSimulation = (): SimulationState => ({
  suspended: false,
  idleMs: null,
  sleeping: false,
  presentationActive: false,
  dndActive: false,
  permissionOverride: null,
  virtualPeer: null,
  virtualPeerHoldsLease: false,
})

export type AppView = 'focus' | 'profiles' | 'log' | 'platform'

type RoomSyncStatus = 'unpaired' | 'connecting' | 'synced' | 'offline' | 'unsupported'
interface NotificationAction {
  action: 'snooze' | 'complete'
  alert?: { kind?: string; roomTimer?: { roomId: string; revision: number; sessionId: string; fireAt: number } }
}
interface RoomConnection {
  auth: { relayUrl: string; roomId: string; roomToken: string }
  client: RoomTimerClient
  status: RoomSyncStatus
  revision: number | null
  offsetMs: number
  pending: boolean
  requestEpoch: number
  expectsTimer: boolean
  lastObservedAt: number | null
  observedBreakKey: string | null
  observedPhase: SessionState['phase'] | null
}
const timerStatusText: Record<RoomSyncStatus, string> = {
  unpaired: '',
  connecting: 'Connecting to the shared timer…',
  synced: 'Shared room timer connected.',
  offline: 'Room timer offline. Countdown continues; reconnect before changing the shared timer.',
  unsupported: 'This relay supports alerts only. Timer changes are local until the relay is updated.',
}

export function useFarfield() {
  // Apply the versioned native-only consent migration before any shield hook
  // can see persisted settings. The ordinary browser preference is unchanged.
  const [store, setStore] = useState(() => migrateNativeShieldConsent(loadStore(), Boolean(nativeShieldBridge())))
  const [session, setSession] = useState<SessionState>(() => {
    const loaded = loadStore()
    if (loaded.activeSession) return loaded.activeSession
    return createIdleSession(findProfile(allProfiles(loaded), loaded.settings.activeProfileId), loaded.settings.lastTaskLabel)
  })
  // Show the active room preset, including custom presets not installed on
  // this device. Do not overwrite the local preset library on receipt.
  const profiles = useMemo(() => {
    const local = allProfiles(store)
    if (!store.settings.roomId || !store.settings.roomToken) return local
    const index = local.findIndex((profile) => profile.id === session.profile.id)
    if (index === -1) return [...local, session.profile]
    return local.map((profile, i) => i === index ? session.profile : profile)
  }, [store, session.profile])
  const [now, setNow] = useState(() => Date.now())
  const [view, setView] = useState<AppView>('focus')
  const [simulation, setSimulation] = useState<SimulationState>(defaultSimulation)
  const [horizon, setHorizon] = useState<HorizonPlan | null>(null)
  const [lease, setLease] = useState<LeaseSnapshot | null>(null)
  const [health, setHealth] = useState<PermissionHealth | null>(null)
  const [relayOk, setRelayOk] = useState(false)
  const [relayBuiltIn, setRelayBuiltIn] = useState(false)
  const [relayDefault, setRelayDefault] = useState(false)
  const desktopShell = Boolean(nativeShieldBridge())
  const savedRelayForRuntime = desktopShell ? DESKTOP_RELAY_URL : store.settings.relayUrl
  const [activeRelayUrl, setActiveRelayUrl] = useState(savedRelayForRuntime)
  const [statusNote, setStatusNote] = useState<string | null>(null)
  const [installHint, setInstallHint] = useState(false)
  const [presenting, setPresenting] = useState(false)
  const [debugMode, setDebugMode] = useState(false)
  const [pendingPairing, setPendingPairing] = useState<PendingPairing | null>(null)
  const [pipSupported, setPipSupported] = useState(false)
  const [networkOnline, setNetworkOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const update = () => setNetworkOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  const [roomSyncStatus, setRoomSyncStatus] = useState<RoomSyncStatus>('unpaired')
  const [roomSyncMessage, setRoomSyncMessage] = useState('')
  const [roomActionNotice, setRoomActionNotice] = useState('')
  const [pendingNotificationAction, setPendingNotificationAction] = useState<NotificationAction | null>(null)
  const roomConnection = useRef<RoomConnection | null>(null)
  const pairedRef = useRef(false)
  const pairingAttempt = useRef<AbortController | null>(null)
  const retryRoom = useRef<{relayUrl:string;roomId:string;roomToken:string}|null>(null)
  useEffect(() => () => pairingAttempt.current?.abort(), [])

  const configuredRelay = (savedRelayForRuntime.trim() || configuredDefaultRelayUrl() || window.location.origin).replace(/\/$/, '')
  const boundRelay = (store.settings.roomRelayUrl || (desktopShell && store.settings.relayUrl.trim() ? store.settings.relayUrl.trim() : configuredRelay)).replace(/\/$/, '')
  const pairedRelayUrl = activeRelayUrl.replace(/\/$/, '') === configuredRelay && configuredRelay === boundRelay ? boundRelay : ''
  const relayAuth = {
    relayUrl: pairedRelayUrl,
    roomId: pairedRelayUrl ? store.settings.roomId : '',
    roomToken: pairedRelayUrl ? store.settings.roomToken : '',
  }
  const relayAuthRef = useRef(relayAuth)
  relayAuthRef.current = relayAuth
  const [initialPlatform] = useState(() => createPlatform(store.device, relayAuth))
  const platformRef = useRef(initialPlatform)
  const presentingRef = useRef(presenting)
  presentingRef.current = presenting
  const [initialCoordinator] = useState(() => new DeviceLeaseCoordinator(store.device, initialPlatform.sync))
  const coordinatorRef = useRef(initialCoordinator)
  const sessionRef = useRef(session)
  const previousSessionRef = useRef(session)
  const settingsRef = useRef(store.settings)
  const activeRelayRef = useRef(activeRelayUrl)
  const simulationRef = useRef(simulation)
  const suspendedAtRef = useRef<number | null>(null)
  const sleepStartedRef = useRef<number | null>(null)
  const lastAlertKey = useRef<string | null>(null)
  const alertRetryAfter = useRef(0)
  const lastBreakEndKey = useRef<string | null>(null)
  const lastInputAt = useRef(Date.now())

  sessionRef.current = session
  settingsRef.current = store.settings
  activeRelayRef.current = activeRelayUrl
  simulationRef.current = simulation
  pairedRef.current = !!(store.settings.roomId && store.settings.roomToken)

  const storeRef = useRef(store)
  storeRef.current = store

  const persist = useCallback((nextSession = sessionRef.current) => {
    const current = storeRef.current
    const saved = withActiveSession(
      { ...current, settings: { ...current.settings, lastTaskLabel: nextSession.taskLabel } },
      nextSession.phase === 'idle' ? null : nextSession,
    )
    saveStore(saved)
  }, [])

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    if ('muted' in patch || 'alertVolume' in patch) {
      // Audio decisions after an awaited relay claim must see immediate local mute/volume.
      const priorAudio = settingsRef.current
      settingsRef.current = { ...settingsRef.current,
        muted: patch.muted ?? settingsRef.current.muted,
        alertVolume: 'alertVolume' in patch ? sanitizeAlertVolume(patch.alertVolume) : settingsRef.current.alertVolume,
      }
      if (settingsRef.current.muted || settingsRef.current.alertVolume === 0 || priorAudio.muted !== settingsRef.current.muted || priorAudio.alertVolume !== settingsRef.current.alertVolume) stopChime()
    }
    if ('relayUrl' in patch || 'roomId' in patch || 'roomToken' in patch || 'roomRelayUrl' in patch) {
      pairingAttempt.current?.abort()
      retryRoom.current = null
    }
    setStore((current) => {
      const previous = current.settings
      const legacyBoundRelay = previous.roomId && previous.roomToken && !previous.roomRelayUrl
        ? (previous.relayUrl.trim() || configuredDefaultRelayUrl() || window.location.origin).replace(/\/$/, '')
        : previous.roomRelayUrl
      const next = migrateNativeShieldConsent({ ...current, settings: { ...previous, roomRelayUrl: legacyBoundRelay, ...patch,
        alertVolume: 'alertVolume' in patch ? sanitizeAlertVolume(patch.alertVolume) : previous.alertVolume,
        breakShieldEnabled: 'breakShieldEnabled' in patch ? patch.breakShieldEnabled === true : previous.breakShieldEnabled,
      } }, Boolean(nativeShieldBridge()))
      saveStore(withActiveSession(next, sessionRef.current.phase === 'idle' ? null : sessionRef.current))
      return next
    })
  }, [])

  const connectionMatches = useCallback((connection: RoomConnection | null) => {
    const auth = relayAuthRef.current
    return !!connection && connection.auth.relayUrl === auth.relayUrl && connection.auth.roomId === auth.roomId && connection.auth.roomToken === auth.roomToken
  }, [])
  const managedTimer = useCallback(() => pairedRef.current && !(connectionMatches(roomConnection.current) && roomConnection.current?.status === 'unsupported'), [connectionMatches])

  const updateRoomStatus = useCallback((connection: RoomConnection, status: RoomSyncStatus, note = timerStatusText[status]) => {
    if (roomConnection.current !== connection || !connectionMatches(connection)) return
    connection.status = status
    setRoomSyncStatus(status)
    setRoomSyncMessage(note)
  }, [connectionMatches])

  const acceptTimer = useCallback((connection: RoomConnection, observation: TimerObservation) => {
    if (roomConnection.current !== connection || !connectionMatches(connection)) return
    connection.expectsTimer = true
    const incoming = observation.envelope.timer
    const revision = incoming?.revision ?? 0
    if (connection.revision !== null && revision < connection.revision) return
    const changed = revision !== connection.revision
    const offsetChanged = Math.abs(observation.offsetMs - connection.offsetMs) >= 1000
    connection.revision = revision
    if (changed || offsetChanged) connection.offsetMs = observation.offsetMs
    // Derive the current break from a fresh canonical snapshot even when its
    // revision is unchanged (the authoritative deadline can advance locally).
    const observedAt = Date.now()
    const observed = incoming ? materializeRoomSession(incoming, connection.offsetMs, sessionRef.current, observedAt) : null
    connection.lastObservedAt = observedAt
    connection.observedPhase = observed?.phase ?? null
    connection.observedBreakKey = observed && shieldPhase(observed) ? breakIdentity(observed, connection.offsetMs) : null
    if (observed && (changed || offsetChanged)) {
      sessionRef.current = observed
      setSession(observed)
    }
    updateRoomStatus(connection, 'synced', incoming ? timerStatusText.synced : 'Room connected. Start or change a timer to initialize shared timing.')
  }, [updateRoomStatus, connectionMatches])

  const handleTimerResult = useCallback((connection: RoomConnection, result: TimerResult) => {
    if (roomConnection.current !== connection || !connectionMatches(connection)) return
    if (result.status === 'ok' || result.status === 'conflict') {
      if (settingsRef.current.roomTimerProtocol !== 1) updateSettings({roomTimerProtocol:1})
      acceptTimer(connection, result.observation)
      if (result.status === 'conflict') setRoomActionNotice('Another device changed the timer first. Its latest state is shown; retry your action if needed.')
    } else if (result.status === 'unsupported' && connection.revision === null && !connection.expectsTimer) {
      updateRoomStatus(connection, 'unsupported')
    } else {
      updateRoomStatus(connection, 'offline', result.status === 'rejected' ? 'Room timer request rejected. Reconnect or check the pairing code.' : timerStatusText.offline)
    }
  }, [acceptTimer, updateRoomStatus, connectionMatches, updateSettings])

  useEffect(() => {
    if (!store.settings.roomId || !store.settings.roomToken) {
      roomConnection.current = null
      setRoomSyncStatus('unpaired')
      setRoomSyncMessage('')
      return
    }
    if (!pairedRelayUrl) {
      setRoomSyncStatus('connecting')
      setRoomSyncMessage(activeRelayUrl && configuredRelay !== boundRelay ? 'This room belongs to a different relay. Rejoin it on the selected relay before syncing.' : timerStatusText.connecting)
      return
    }
    const auth = { relayUrl: pairedRelayUrl, roomId: store.settings.roomId, roomToken: store.settings.roomToken }
    const connection: RoomConnection = {
      auth,
      client: new RoomTimerClient(auth),
      status: 'connecting', revision: null, offsetMs: 0, pending: false, requestEpoch: 0,
      expectsTimer: store.settings.roomTimerProtocol === 1 || auth.relayUrl === 'https://farfield-relay.qwecitq.workers.dev',
      lastObservedAt: null, observedBreakKey: null, observedPhase: null,
    }
    roomConnection.current = connection
    updateRoomStatus(connection, 'connecting')
    let stopped = false
    const initialAbort = new AbortController()
    let reading = false
    let retry: number | undefined
    const poll = async () => {
      if (stopped || reading || connection.pending) return
      reading = true
      const requestEpoch = connection.requestEpoch
      let result = connection.revision === null
        ? await connection.client.readInitial(initialAbort.signal)
        : await connection.client.read()
      if (result.status === 'unsupported' && !connection.expectsTimer && connection.revision === null) {
        const health = await fetchRelayHealth(auth.relayUrl, initialAbort.signal)
        connection.expectsTimer = health.timerSync === 1
        if (!health.ok) result = {status:'unavailable'}
      }
      reading = false
      if (stopped || connection.pending || requestEpoch !== connection.requestEpoch) return
      handleTimerResult(connection, result)
    }
    const schedule = () => {
      if (stopped) return
      // Foreground tablets and computers catch up within a few seconds;
      // background tabs poll less often and reconcile immediately on return.
      retry = window.setTimeout(async () => {
        await poll()
        schedule()
      }, desktopShell || document.visibilityState === 'visible' ? 2000 : 15000)
    }
    const wake = () => { if (desktopShell || document.visibilityState === 'visible') void poll() }
    const online = () => { void poll() }
    void poll()
    schedule()
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', online)
    return () => {
      stopped = true
      initialAbort.abort()
      if (retry !== undefined) window.clearTimeout(retry)
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', online)
      if (roomConnection.current === connection) roomConnection.current = null
    }
  }, [pairedRelayUrl, activeRelayUrl, configuredRelay, boundRelay, store.settings.roomId, store.settings.roomToken, handleTimerResult, updateRoomStatus, desktopShell])

  const changeTimer = useCallback(async (
    transform: (current: SessionState, at: number) => SessionState,
    afterAccept?: (previous: SessionState, next: SessionState, at: number) => void,
  ) => {
    const at = Date.now()
    setRoomActionNotice('')
    const connection = roomConnection.current
    if (!managedTimer()) {
      const previous = sessionRef.current
      const next = transform(previous, at)
      sessionRef.current = next
      setSession(next)
      afterAccept?.(previous, next, at)
      return
    }
    // No optimistic timer changes and no replay of offline actions. A stale
    // browser cannot overwrite the newer state on another device.
    if (!connection || !connectionMatches(connection) || connection.status !== 'synced' || connection.revision === null || connection.pending) {
      setRoomSyncMessage(connection?.pending ? 'Waiting for the previous room timer change.' : 'Room timer is not ready. Reconnect before making changes.')
      return
    }
    const local = sessionRef.current
    const previous = reconcileSession(local.deferredBreak && local.phase !== 'paused' ? releaseDeferredBreak(local, at) : local, at)
    const next = transform(previous, at)
    if (next === previous && connection.revision !== 0) return
    connection.pending = true
    connection.requestEpoch += 1
    setRoomSyncMessage('Updating the shared timer…')
    const result = await connection.client.write(connection.revision, next, at)
    connection.pending = false
    if (roomConnection.current !== connection || !connectionMatches(connection)) return
    // Preserve this device's own accepted break record. The shared payload
    // intentionally excludes all logs and task labels.
    if (result.status === 'ok') sessionRef.current = next
    handleTimerResult(connection, result)
    if (result.status === 'ok') afterAccept?.(previous, sessionRef.current, at)
  }, [managedTimer, handleTimerResult, connectionMatches])

  const notificationAction = useCallback((action: unknown, alert?: NotificationAction['alert']) => {
    if (action !== 'snooze' && action !== 'complete') return
    if (!pairedRef.current || roomConnection.current?.status === 'unsupported') {
      void changeTimer((current, at) => action === 'snooze' ? snoozeBreak(current, at, 2) : completeBreak(current, at))
      return
    }
    // Only an explicitly clicked notification action waits for the first
    // canonical read; normal offline timer controls are never queued.
    setPendingNotificationAction({ action, alert })
    setRoomActionNotice('Checking the shared timer before applying the notification action.')
  }, [changeTimer])

  useEffect(() => {
    if (!pendingNotificationAction) return
    if (roomSyncStatus === 'unsupported') {
      setPendingNotificationAction(null)
      void changeTimer((current, at) => pendingNotificationAction.action === 'snooze' ? snoozeBreak(current, at, 2) : completeBreak(current, at))
      return
    }
    const connection = roomConnection.current
    if (roomSyncStatus !== 'synced' || !connection || !connectionMatches(connection)) return
    if (connection.pending) { setPendingNotificationAction(null); setRoomActionNotice('A shared timer change is already in progress. Use the on-screen controls after it completes.'); return }
    const alert = pendingNotificationAction.alert
    const identity = alert?.roomTimer
    const current = sessionRef.current
    const auth = relayAuthRef.current
    const valid = !!identity && identity.roomId === auth.roomId && identity.revision === connection.revision &&
      identity.sessionId === current.sessionId && alert?.kind === current.currentBreakKind &&
      isBreakPhase(current.phase) && current.currentBreakStartedAt !== null &&
      Number.isFinite(identity.fireAt) && Math.abs(identity.fireAt - (current.currentBreakStartedAt - connection.offsetMs)) <= 10000
    setPendingNotificationAction(null)
    if (!valid) {
      setRoomActionNotice('That notification is no longer current. Use the on-screen room timer controls if needed.')
      return
    }
    void changeTimer((state, at) => pendingNotificationAction.action === 'snooze' ? snoozeBreak(state, at, 2) : completeBreak(state, at))
  }, [pendingNotificationAction, roomSyncStatus, session.phase, session.currentBreakStartedAt, changeTimer, connectionMatches])

  const refreshHorizon = useCallback(async (state: SessionState, at: number) => {
    const connection = roomConnection.current
    const managed = managedTimer()
    const revision = connection?.revision
    const offset = connection?.offsetMs ?? 0
    if (managed && (!connection || !connectionMatches(connection) || connection.status !== 'synced' || !connection.revision)) {
      await platformRef.current.notifications.cancelAll()
      return scheduledHorizon(state, at, { presenting: true })
    }
    const presentingNow = presentingRef.current || simulationRef.current.presentationActive
    const plan = scheduledHorizon(state, at, { presenting: presentingNow })
    setHorizon(plan)
    const snapshot = coordinatorRef.current.snapshot(at)
    const sim = simulationRef.current
    const clearAlerts = shouldClearScheduledAlerts({
      presenting: presentingNow,
      follower: (managed ? snapshot.role !== 'primary' : snapshot.role === 'follower') || sim.virtualPeerHoldsLease,
    })
    if (clearAlerts) {
      await platformRef.current.notifications.cancelAll()
      const auth = relayAuthRef.current
      if (!managed && auth.relayUrl && auth.roomId && auth.roomToken) {
        await uploadHorizon(
          auth,
          store.device,
          [],
        )
      }
      return plan
    }
    if (managed) await platformRef.current.notifications.cancelAll()
    else await platformRef.current.notifications.scheduleHorizon(plan)
    if (managed && (roomConnection.current !== connection || !connectionMatches(connection) || connection?.status !== 'synced' || connection.revision !== revision)) return plan
    const auth = relayAuthRef.current
    if (auth.relayUrl && auth.roomId && auth.roomToken) {
      await uploadHorizon(
        auth,
        store.device,
        managed && connection
          ? plan.alerts.map((alert) => ({ ...alert, fireAt: Math.round(alert.fireAt - offset) }))
          : plan.alerts,
        managed ? revision ?? undefined : undefined,
      )
    }
    return plan
  }, [store.device, managedTimer, connectionMatches])

  const announceBreak = useCallback(async (state: SessionState, at: number) => {
    if (!isBreakPhase(state.phase)) return
    if (managedTimer() && (roomConnection.current?.status !== 'synced' || !roomConnection.current.revision)) return
    const connectionAtStart = roomConnection.current
    const revisionAtStart = connectionAtStart?.revision
    const snapshot = coordinatorRef.current.snapshot(at)
    if (managedTimer() && snapshot.role !== 'primary') return
    const isCurrent = () => {
      const current = sessionRef.current
      return !managedTimer() || (connectionAtStart === roomConnection.current && revisionAtStart === connectionAtStart?.revision &&
        current.sessionId === state.sessionId && current.phase === state.phase && current.currentBreakStartedAt === state.currentBreakStartedAt)
    }
    const key = `${state.sessionId}_${state.currentBreakKind}_${state.currentBreakStartedAt}`
    if (lastAlertKey.current === key || at < alertRetryAfter.current) return
    lastAlertKey.current = key
    const permission = simulationRef.current.permissionOverride ?? (await platformRef.current.notifications.getPermission())
    if (!isCurrent()) return
    const decision = decideAlert({
      dndPolicy: settingsRef.current.dndPolicy,
      dndActive: simulationRef.current.dndActive,
      presentationActive: presentingRef.current || simulationRef.current.presentationActive,
      presentationPolicy: settingsRef.current.presentationPolicy,
      muted: settingsRef.current.muted || settingsRef.current.alertVolume === 0,
      chimeEnabled: state.profile.chimeEnabled,
      notificationsEnabled: settingsRef.current.notificationsEnabled && state.profile.notificationsEnabled,
      permissionGranted: permission === 'granted',
      isPrimaryDevice: (managedTimer() ? snapshot.role === 'primary' : snapshot.role !== 'follower') && !simulationRef.current.virtualPeerHoldsLease,
      tabVisible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      reminderStyle: state.profile.reminderStyle,
    })
    setStatusNote(decision.reason)
    if (managedTimer() && (decision.playChime || decision.showOsNotification)) {
      const connection = roomConnection.current
      if (!connection?.revision || !connectionMatches(connection) || !state.sessionId || !state.currentBreakKind || state.currentBreakStartedAt === null) return
      const claimed = await connection.client.claimAlert({ timerRevision: connection.revision, deviceId: storeRef.current.device.deviceId,
        sessionId: state.sessionId, kind: state.currentBreakKind, cue: 'start', eventAt: Math.round(state.currentBreakStartedAt - connection.offsetMs) })
      if (claimed === null && isCurrent()) {
        // Permit a bounded retry while the same break is still current.
        alertRetryAfter.current = Date.now() + 3000
        if (lastAlertKey.current === key) lastAlertKey.current = null
      }
      if (!claimed || !isCurrent()) return
    }
    if (decision.playChime && !settingsRef.current.muted) await playChime(state.profile.chimeTone, 'break-start', settingsRef.current.alertVolume)
    if (decision.showOsNotification && isCurrent()) {
      await platformRef.current.notifications.showImmediate({
        id: `farfield-${state.currentBreakKind ?? 'micro'}`,
        fireAt: at,
        kind: state.currentBreakKind ?? 'micro',
        title: state.currentBreakKind === 'macro' ? 'Time for a longer rest' : '20-20-20 eye rest',
        body: 'Look about 20 feet away. Soften your gaze and blink slowly.',
        ...(managedTimer() && connectionAtStart?.revision && state.sessionId && state.currentBreakStartedAt !== null
          ? { roomTimer: { roomId: relayAuthRef.current.roomId, revision: connectionAtStart.revision, sessionId: state.sessionId, fireAt: Math.round(state.currentBreakStartedAt - connectionAtStart.offsetMs) } } : {}),
      })
    }
  }, [managedTimer, connectionMatches])

  useEffect(() => {
    document.documentElement.dataset.theme = store.settings.theme
  }, [store.settings.theme])

  useEffect(() => {
    const platform = platformRef.current
    void coordinatorRef.current.start()
    void platform.getPermissionHealth().then(setHealth)
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker
        .register(serviceWorkerUrl(), { scope: appBasePath() })
        .then(() => platform.getPermissionHealth().then(setHealth))
    }
    const onMessage = (event: MessageEvent) => {
      const data = event.data
      if (!data || data.type !== 'FARFIELD_NOTIFICATION_ACTION') return
      notificationAction(data.action, data.alert)
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    const params = new URLSearchParams(window.location.search)
    setDebugMode(params.get('debug') === '1')
    setPipSupported('documentPictureInPicture' in window)
    const action = params.get('action')
    if (action === 'snooze' || action === 'complete') {
      const identity = new URLSearchParams(window.location.hash.replace(/^#/, ''))
      const revision = Number(identity.get('rev')), fireAt = Number(identity.get('at'))
      const roomId = identity.get('room'), sessionId = identity.get('sid'), kind = identity.get('kind')
      const alert = roomId && sessionId && kind && Number.isSafeInteger(revision) && revision > 0 && Number.isFinite(fireAt) && fireAt > 0
        ? { kind, roomTimer: { roomId, revision, sessionId, fireAt } } : undefined
      // Consume the launch action once; do not replay on reload.
      params.delete('action')
      const query = params.toString()
      window.history.replaceState({}, '', window.location.pathname + (query ? '?' + query : ''))
      notificationAction(action, alert)
    }
    void resolveRelayUrl(nativeShieldBridge() ? DESKTOP_RELAY_URL : settingsRef.current.relayUrl, window.location.origin).then((resolved) => {
      setActiveRelayUrl(resolved.relayUrl)
      setRelayBuiltIn(resolved.builtIn)
      setRelayDefault(resolved.defaultRelay)
      setRelayOk(resolved.ok)
      const candidate = pendingPairingFromSearch(window.location.search, resolved.relayUrl || settingsRef.current.relayUrl)
      setPendingPairing(nativeShieldBridge() && candidate?.status === 'confirm' && candidate.relay.replace(/\/$/, '') !== DESKTOP_RELAY_URL
        ? { status: 'invalid', error: 'The desktop app uses only Farfield’s public relay. Join custom-relay rooms in the web app.' } : candidate)
    })
    const standalone = window.matchMedia('(display-mode: standalone)').matches
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent)
    setInstallHint(ios && !standalone)
    recordAppOpen()
    const stopInstallMetrics = listenForInstallMetrics()
    const stopAudioUnlock = installAudioUnlock()
    return () => {
      coordinatorRef.current.stop()
      navigator.serviceWorker?.removeEventListener('message', onMessage)
      stopInstallMetrics()
      stopAudioUnlock()
    }
  }, [notificationAction])

  const announceBreakEnd = useCallback(async (previous: SessionState, next: SessionState, at: number) => {
    if (managedTimer() && (roomConnection.current?.status !== 'synced' || !roomConnection.current.revision)) return
    const connectionAtStart = roomConnection.current
    const revisionAtStart = connectionAtStart?.revision
    const isCurrent = () => {
      const current = sessionRef.current
      return !managedTimer() || (connectionAtStart === roomConnection.current && revisionAtStart === connectionAtStart?.revision &&
        current.sessionId === next.sessionId && current.phase === next.phase && current.clock.runningSince === next.clock.runningSince)
    }
    const permission = simulationRef.current.permissionOverride ?? (await platformRef.current.notifications.getPermission())
    if (!isCurrent()) return
    const snapshot = coordinatorRef.current.snapshot(at)
    const decision = decideBreakEndAlert({
      dndPolicy: settingsRef.current.dndPolicy,
      dndActive: simulationRef.current.dndActive,
      presentationActive: presentingRef.current || simulationRef.current.presentationActive,
      presentationPolicy: settingsRef.current.presentationPolicy,
      muted: settingsRef.current.muted || settingsRef.current.alertVolume === 0,
      chimeEnabled: next.profile.chimeEnabled,
      notificationsEnabled: settingsRef.current.notificationsEnabled && next.profile.notificationsEnabled,
      permissionGranted: permission === 'granted',
      isPrimaryDevice: (managedTimer() ? snapshot.role === 'primary' : snapshot.role !== 'follower') && !simulationRef.current.virtualPeerHoldsLease,
      tabVisible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      reminderStyle: next.profile.reminderStyle,
    })
    const plan = planBreakEndAlert({
      previous,
      next,
      lastKey: lastBreakEndKey.current,
      decision,
      at,
    })
    lastBreakEndKey.current = plan.nextKey
    if (!plan.event) return
    if (managedTimer() && (plan.playChime || plan.notification)) {
      const connection = roomConnection.current
      if (!connection?.revision || !connectionMatches(connection) || !previous.sessionId) return
      const claimed = await connection.client.claimAlert({ timerRevision: connection.revision, deviceId: storeRef.current.device.deviceId,
        sessionId: previous.sessionId, kind: plan.event.kind, cue: 'return', eventAt: Math.round(plan.event.endedAt - connection.offsetMs) })
      if (!claimed || !isCurrent()) return
    }
    if (plan.playChime && !settingsRef.current.muted) await playChime(next.profile.chimeTone, 'break-end', settingsRef.current.alertVolume)
    if (plan.notification && isCurrent()) await platformRef.current.notifications.showImmediate(plan.notification)
  }, [managedTimer, connectionMatches])

  useEffect(() => {
    const previous = previousSessionRef.current
    previousSessionRef.current = session
    if (previous.phase === 'idle' && session.phase === 'focus') void recordMetric('session_started')
    const completed = session.breaks.filter((item) => item.outcome === 'completed').length
    const previouslyCompleted = previous.breaks.filter((item) => item.outcome === 'completed').length
    if (completed > previouslyCompleted) void recordMetric('break_completed')
    void announceBreakEnd(previous, session, Date.now())
  }, [session, announceBreakEnd])

  useEffect(() => {
    let frame = 0
    const loop = () => {
      const at = Date.now()
      setNow(at)
      if (!simulationRef.current.suspended && !simulationRef.current.sleeping) {
        setSession((current) =>
          tickSession(current, at, {
            deferBreaks: !managedTimer() && (presentingRef.current || simulationRef.current.presentationActive),
          }),
        )
      }
      frame = window.requestAnimationFrame(loop)
    }
    frame = window.requestAnimationFrame(loop)
    const interval = window.setInterval(() => {
      const at = Date.now()
      setNow(at)
      if (!simulationRef.current.suspended && !simulationRef.current.sleeping) {
        setSession((current) =>
          tickSession(current, at, {
            deferBreaks: !managedTimer() && (presentingRef.current || simulationRef.current.presentationActive),
          }),
        )
      }
      document.title = titleForState(sessionRef.current, at)
      document.documentElement.dataset.farfieldRemaining = formatCountdown(remainingForDisplay(sessionRef.current, at))
      void platformRef.current.desktop.setTrayTitle(titleForState(sessionRef.current, at))
    }, 1000)
    const onVis = () => {
      const at = Date.now()
      setSession((current) =>
        reconcileSession(current, at, {
          deferBreaks: !managedTimer() && (presentingRef.current || simulationRef.current.presentationActive),
        }),
      )
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [managedTimer])

  useEffect(() => {
    document.title = titleForState(session, now)
    if (isBreakPhase(session.phase)) void announceBreak(session, now)
  }, [session, now, announceBreak])

  useEffect(() => {
    persist(session)
  }, [session, persist])

  useEffect(() => {
    void refreshHorizon(session, Date.now())
  }, [
    session.phase,
    session.pendingBreak,
    session.profile.id,
    session.clock.durationMs,
    session.focusIntervalsCompleted,
    refreshHorizon,
    session,
    simulation.virtualPeerHoldsLease,
    simulation.presentationActive,
    presenting,
    lease?.role,
    roomSyncStatus,
  ])

  useEffect(() => {
    const beat = window.setInterval(() => {
      const at = Date.now()
      coordinatorRef.current.noteInput(lastInputAt.current)
      void coordinatorRef.current.heartbeat(at).then((snapshot) => {
        setLease(snapshot)
        setStatusNote((current) => statusNoteForLeaseRole(current, snapshot.role))
      })
    }, 5000)
    void coordinatorRef.current.heartbeat(Date.now()).then((snapshot) => {
      setLease(snapshot)
      setStatusNote((current) => statusNoteForLeaseRole(current, snapshot.role))
    })
    return () => window.clearInterval(beat)
  }, [])

  useEffect(() => {
    const stopDesktop = platformRef.current.desktop.onAction((action) => {
      const at = Date.now()
      if (action.type === 'pause') void changeTimer((current) => pauseSession(current, at))
      if (action.type === 'resume') void changeTimer((current) => resumeSession(current, at))
      if (action.type === 'snooze') void changeTimer((current) => snoozeBreak(current, at, action.minutes))
      if (action.type === 'switch_mode') {
        const profile = findProfile(allProfiles(storeRef.current), action.profileId)
        void changeTimer((current) => applyProfile(current, profile))
      }
    })
    const desktopPoll = window.setInterval(() => {
      void platformRef.current.desktop.getStatus().then((status) => {
        if (!status.available) return
        if (status.presentationActive) setPresenting(true)
        if (managedTimer()) return
        if (status.idleMs >= settingsRef.current.idleThresholdSec * 1000) {
          setSession((current) => {
            const result = applyIdleAwareness(
              current,
              Date.now(),
              status.idleMs,
              settingsRef.current.idleThresholdSec,
              settingsRef.current.idlePolicy,
              current.profile.microDurationSec * 1000,
            )
            if (result.reason) setStatusNote(result.reason)
            return result.state
          })
        }
        if (status.sleeping) {
          if (sleepStartedRef.current == null) sleepStartedRef.current = Date.now()
          setSession((current) => pauseSession(current, Date.now()))
        } else if (sleepStartedRef.current != null && !simulationRef.current.sleeping) {
          const woke = Date.now()
          setSession((current) => applySleepWake(current, sleepStartedRef.current ?? woke, woke).state)
          sleepStartedRef.current = null
        }
      })
    }, 2000)
    const mark = () => {
      lastInputAt.current = Date.now()
      coordinatorRef.current.noteInput(lastInputAt.current)
    }
    window.addEventListener('pointerdown', mark)
    window.addEventListener('keydown', mark)
    return () => {
      stopDesktop()
      window.clearInterval(desktopPoll)
      window.removeEventListener('pointerdown', mark)
      window.removeEventListener('keydown', mark)
    }
  }, [changeTimer, managedTimer])

  useEffect(() => {
    const idleMs = simulation.idleMs
    if (idleMs == null || managedTimer()) return
    setSession((current) => {
      const result = applyIdleAwareness(
        current,
        Date.now(),
        idleMs,
        store.settings.idleThresholdSec,
        store.settings.idlePolicy,
        current.profile.microDurationSec * 1000,
      )
      if (result.reason) setStatusNote(result.reason)
      return result.state
    })
  }, [simulation.idleMs, store.settings.idlePolicy, store.settings.idleThresholdSec, managedTimer])

  useEffect(() => {
    if (managedTimer()) return
    if (simulation.sleeping) {
      sleepStartedRef.current = Date.now()
      return
    }
    if (sleepStartedRef.current) {
      const woke = Date.now()
      setSession((current) => applySleepWake(current, sleepStartedRef.current ?? woke, woke).state)
      setStatusNote('Reconciled after simulated sleep / wake.')
      sleepStartedRef.current = null
    }
  }, [simulation.sleeping, managedTimer])

  useEffect(() => {
    if (managedTimer()) return
    if (simulation.suspended) {
      suspendedAtRef.current = Date.now()
      return
    }
    if (suspendedAtRef.current) {
      const woke = Date.now()
      const result = reconcileAfterSuspension(sessionRef.current, {
        now: woke,
        suspendedForMs: woke - suspendedAtRef.current,
        idleMs: woke - suspendedAtRef.current,
        idleThresholdSec: store.settings.idleThresholdSec,
        idlePolicy: store.settings.idlePolicy,
      })
      setSession(result.state)
      setStatusNote(result.reason)
      suspendedAtRef.current = null
    }
  }, [simulation.suspended, store.settings.idlePolicy, store.settings.idleThresholdSec, managedTimer])

  useEffect(() => {
    coordinatorRef.current.stop()
    const previousPlatform = platformRef.current
    previousPlatform.sync.dispose?.()
    platformRef.current = createPlatform(store.device, relayAuthRef.current)
    const coordinator = new DeviceLeaseCoordinator(store.device, platformRef.current.sync)
    coordinatorRef.current = coordinator
    const platform = platformRef.current
    void coordinator.start()
    if (!activeRelayUrl) setRelayOk(false)
    else void fetchRelayHealth(activeRelayUrl).then((result) => {
      if (coordinatorRef.current === coordinator) setRelayOk(result.ok)
    })
    return () => { coordinator.stop(); platform.sync.dispose?.() }
  }, [store.device, activeRelayUrl, pairedRelayUrl, store.settings.roomId, store.settings.roomToken])

  useEffect(() => {
    let cancelled = false
    void resolveRelayUrl(savedRelayForRuntime, window.location.origin).then((resolved) => {
      if (cancelled) return
      setActiveRelayUrl(resolved.relayUrl)
      setRelayBuiltIn(resolved.builtIn)
      setRelayDefault(resolved.defaultRelay)
      setRelayOk(resolved.ok)
    })
    return () => {
      cancelled = true
    }
  }, [savedRelayForRuntime])

  useEffect(() => {
    const at = Date.now()
    if (managedTimer()) return
    if (presenting || simulation.presentationActive) {
      setSession((current) => deferActiveBreak(current, at))
      return
    }
    setSession((current) => (current.deferredBreak ? releaseDeferredBreak(current, at) : current))
  }, [presenting, simulation.presentationActive, managedTimer])

  const start = useCallback(async () => {
    await unlockAudio()
    await changeTimer((current, at) => startSession(current, at))
  }, [changeTimer])

  const toggle = useCallback(async () => {
    await unlockAudio()
    await changeTimer((current, at) => {
      if (current.phase === 'idle') return startSession(current, at)
      if (current.phase === 'paused') return resumeSession(current, at)
      return pauseSession(current, at)
    })
  }, [changeTimer])

  // Only the opaque token crosses into the mini window. Its private context
  // changes on session/phase transitions, room replacement or revision changes.
  const floatContext = useRef<{ key: string; connection: RoomConnection | null; token: string } | null>(null)
  const currentFloatToken = useCallback(() => {
    const current = sessionRef.current
    const conn = roomConnection.current
    const auth = relayAuthRef.current
    const key = JSON.stringify([
      current.sessionId, current.phase, current.profile.id, current.pausedFrom,
      pairedRef.current, auth.relayUrl, auth.roomId, auth.roomToken, conn?.revision, conn?.status, conn?.pending,
      navigator.onLine, simulationRef.current.suspended, simulationRef.current.sleeping, Boolean(pairingAttempt.current),
      // Local transitions change the clock; paired clocks are materialized
      // from each relay observation and may differ slightly with offset jitter.
      ...(pairedRef.current ? [] : [current.clock.durationMs, current.clock.accumulatedMs, current.clock.runningSince]),
    ])
    if (!floatContext.current || floatContext.current.key !== key || floatContext.current.connection !== conn) {
      floatContext.current = { key, connection: conn, token: randomToken(24) }
    }
    return floatContext.current.token
  }, [])
  const floatActionToken = currentFloatToken()

  const floatAction = useCallback(async (expected: SessionState['phase'], token: string) => {
    if (!['idle','focus','paused','snoozed'].includes(expected)) return
    const requestedSession = sessionRef.current.sessionId
    const requestedAt = Date.now()
    const trusted = () => {
      const conn = roomConnection.current
      if (pairingAttempt.current || simulationRef.current.suspended || simulationRef.current.sleeping) return false
      return !pairedRef.current || freshSharedSnapshot({
        matched: connectionMatches(conn), synced: conn?.status === 'synced', pending: conn?.pending ?? true,
        online: navigator.onLine, observedAt: conn?.lastObservedAt ?? null, now: Date.now(),
      })
    }
    if (token !== currentFloatToken() || !trusted() || sessionRef.current.phase !== expected) return
    await unlockAudio()
    if (token !== currentFloatToken() || !trusted() || Date.now() - requestedAt > 3000) return
    await changeTimer((current, at) => {
      if (simulationRef.current.suspended || simulationRef.current.sleeping || current.phase !== expected ||
          current.sessionId !== requestedSession ||
          (current.phase !== 'idle' && remainingForDisplay(current, at) <= 0)) return current
      if (expected === 'idle') return startSession(current, at)
      if (expected === 'paused') return resumeSession(current, at)
      return pauseSession(current, at)
    })
  }, [changeTimer, connectionMatches, currentFloatToken])

  const reset = useCallback(() => {
    void changeTimer((current, at) => resetSession(current, at).state, (previous, _next, at) => {
      const result = resetSession(previous, at)
      if (result.log) {
        setStore((existing) => {
          const next = appendSession(existing, result.log)
          saveStore(withActiveSession(next, null))
          return next
        })
      }
    })
  }, [changeTimer])

  const selectProfile = useCallback((profile: Profile) => {
    void changeTimer((current) => applyProfile(current, profile), () => updateSettings({ activeProfileId: profile.id }))
  }, [changeTimer, updateSettings])

  const saveProfile = useCallback((profile: Profile) => {
    setStore((current) => {
      const nextProfiles = upsertProfile(allProfiles(current), profile)
      const next = persistProfiles(current, nextProfiles)
      saveStore(next)
      return next
    })
    if (sessionRef.current.profile.id === profile.id) void changeTimer((current) => applyProfile(current, profile))
  }, [changeTimer])

  const addProfile = useCallback((base: Profile, name: string) => {
    const created = createCustomProfile(base, name)
    saveProfile(created)
    selectProfile(created)
    return created
  }, [saveProfile, selectProfile])

  const removeProfile = useCallback((id: string) => {
    setStore((current) => {
      const next = persistProfiles(current, deleteCustomProfile(allProfiles(current), id))
      saveStore(next)
      return next
    })
    if (sessionRef.current.profile.id === id) void changeTimer((current) => applyProfile(current, findProfile(profiles.filter((profile) => profile.id !== id), 'classic')))
  }, [profiles, changeTimer])

  const restoreProfile = useCallback((id: string) => {
    setStore((current) => {
      const next = persistProfiles(current, resetBuiltinProfile(allProfiles(current), id))
      saveStore(next)
      return next
    })
  }, [])

  const enableNotifications = useCallback(async () => {
    const permission = await platformRef.current.requestNotificationPermission()
    const healthNow = await platformRef.current.getPermissionHealth()
    setHealth({ ...healthNow, notifications: permission })
    const auth = relayAuthRef.current
    const relay = await fetchRelayHealth(auth.relayUrl || activeRelayRef.current)
    setRelayOk(relay.ok)
    if (
      relay.ok &&
      relay.vapidPublicKey &&
      permission === 'granted' &&
      auth.relayUrl && auth.roomId && auth.roomToken && auth.relayUrl === relayAuthRef.current.relayUrl && auth.roomId === relayAuthRef.current.roomId && auth.roomToken === relayAuthRef.current.roomToken
    ) {
      await subscribeWebPush(
        auth,
        store.device,
        relay.vapidPublicKey,
      )
    }
    updateSettings({ onboardingComplete: true, notificationsEnabled: permission === 'granted' })
  }, [store.device, store.settings.roomId, store.settings.roomToken, updateSettings])

  const analytics = useMemo(() => {
    const live = toSessionLog(session, now)
    return buildAnalytics(mergeLiveSession(store.sessions, live), now)
  }, [store.sessions, session, now])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('[data-farfield-break-shield]')) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input,textarea,select,button,a,[contenteditable="true"]')) return
      if (event.code === 'Space') {
        event.preventDefault()
        void toggle()
      }
      if (event.key === 'r' || event.key === 'R') reset()
      if ((event.key === 's' || event.key === 'S') && isBreakPhase(sessionRef.current.phase)) {
        void changeTimer((current, at) => snoozeBreak(current, at, 2))
      }
      if (event.key === 'm' || event.key === 'M') updateSettings({ muted: !settingsRef.current.muted })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reset, toggle, updateSettings, changeTimer])

  const remaining = remainingForDisplay(session, now)
  const conn = roomConnection.current
  const paired = Boolean(store.settings.roomId && store.settings.roomToken)
  const shieldKey = breakIdentity(session, paired ? conn?.offsetMs ?? 0 : 0)
  const snapshotTrust = {
    matched: connectionMatches(conn), synced: roomSyncStatus === 'synced' && conn?.status === 'synced',
    pending: conn?.pending ?? true, online: networkOnline, observedAt: conn?.lastObservedAt ?? null,
    now: Date.now(),
  }
  // A native device must see an actual trusted focus/idle state (or explicit
  // local re-enable) before it may shield a new break after startup/reconnect.
  const shieldContextTrusted = (!paired || freshSharedSnapshot({ ...snapshotTrust, pending: false })) &&
    !presenting && !simulation.presentationActive && !simulation.suspended && !simulation.sleeping && !pendingPairing
  const shieldNonBreakObserved = shieldContextTrusted && (session.phase === 'idle' || session.phase === 'focus') &&
    (!paired || (freshSharedSnapshot(snapshotTrust) && conn?.observedPhase === session.phase))
  const shieldTrusted = !paired || freshSharedBreak({ ...snapshotTrust,
    observedKey: conn?.observedBreakKey ?? null, currentKey: shieldKey,
  })
  const shieldEligible = shieldTrusted && !presenting && !simulation.presentationActive &&
    !simulation.suspended && !simulation.sleeping && !pendingPairing &&
    shieldPhase(session) !== null && session.clock.runningSince !== null
  const desktop = platformRef.current.desktop
  if (desktop instanceof WebDesktopBridge) {
    desktop.simulate({
      idleMs: simulation.idleMs ?? 0,
      sleeping: simulation.sleeping,
      presentationActive: simulation.presentationActive,
    })
  }

  return {
    store,
    profiles,
    session,
    now,
    remaining,
    shieldKey, shieldEligible, shieldPhase: shieldPhase(session), shieldContextTrusted, shieldNonBreakObserved, desktopShell,
    floatTimerUncertain: paired && !freshSharedSnapshot(snapshotTrust) || simulation.suspended || simulation.sleeping,
    view,
    setView,
    simulation,
    setSimulation,
    horizon,
    lease,
    health,
    relayOk,
    roomSyncStatus,
    roomSyncMessage: [roomSyncMessage, roomActionNotice].filter(Boolean).join(' '),
    relayBuiltIn,
    relayDefault,
    activeRelayUrl,
    pairedRelayUrl,
    statusNote,
    installHint,
    presenting,
    setPresenting,
    debugMode,
    pendingPairing,
    pipSupported,
    analytics,
    start,
    toggle,
    floatAction,
    floatActionToken,
    reset,
    pause: () => void changeTimer((current, at) => pauseSession(current, at)),
    resume: () => void changeTimer((current, at) => resumeSession(current, at)),
    snooze: (minutes: 2 | 5) => void changeTimer((current, at) => snoozeBreak(current, at, minutes)),
    skip: () => void changeTimer((current, at) => skipBreak(current, at)),
    complete: () => void changeTimer((current, at) => completeBreak(current, at)),
    practice: () => {
      void unlockAudio()
      void changeTimer((current, at) => practiceEyeRest(current, at))
    },
    testChime: async (tone: Profile['chimeTone']) => {
      await unlockAudio()
      if (!settingsRef.current.muted) await playChime(tone, 'break-start', settingsRef.current.alertVolume)
    },
    setTask: (label: string) => setSession((current) => setTaskLabel(current, label)),
    selectProfile,
    saveProfile,
    addProfile,
    removeProfile,
    restoreProfile,
    updateSettings,
    setTheme: (theme: Theme) => updateSettings({ theme }),
    enableNotifications,
    takeControl: () =>
      coordinatorRef.current.takeControl(Date.now()).then((snapshot) => {
        setLease(snapshot)
        setStatusNote((current) => statusNoteForLeaseRole(current, snapshot.role))
        return snapshot
      }),
    refreshHealth: () => platformRef.current.getPermissionHealth().then(setHealth),
    checkRelay: async (relayUrl: string) => {
      const target = desktopShell ? DESKTOP_RELAY_URL : relayUrl.trim() || activeRelayRef.current || configuredDefaultRelayUrl() || window.location.origin
      const result = await fetchRelayHealth(target)
      if (!relayUrl.trim() || target === activeRelayRef.current) setRelayOk(result.ok)
      return result
    },
    createPairing: async () => {
      if (pairingAttempt.current) return {roomId:'',roomToken:''}
      const attempt = new AbortController()
      pairingAttempt.current = attempt
      const empty = {roomId:'',roomToken:''}
      try {
        const resolved = await resolveRelayUrl(savedRelayForRuntime, window.location.origin, undefined, attempt.signal)
        if (attempt.signal.aborted) return empty
        const sameRelay = (!store.settings.roomId && !store.settings.roomToken) || boundRelay === resolved.relayUrl
        const previousAttempt = retryRoom.current?.relayUrl === resolved.relayUrl ? retryRoom.current : null
        const roomId = (sameRelay && store.settings.roomId) || previousAttempt?.roomId || `room_${randomToken(8)}`
        const roomToken = (sameRelay && store.settings.roomToken) || previousAttempt?.roomToken || randomToken(24)
        retryRoom.current = { relayUrl: resolved.relayUrl, roomId, roomToken }
        if (!resolved.relayUrl || !await registerRoom({ relayUrl: resolved.relayUrl, roomId, roomToken },attempt.signal)) {
          if(attempt.signal.aborted) return empty
          setRoomSyncMessage('Could not create the room. Check the relay connection.')
          return { roomId: '', roomToken: '' }
        }
        if (attempt.signal.aborted) return empty
        const client = new RoomTimerClient({ relayUrl: resolved.relayUrl, roomId, roomToken })
        setRoomSyncMessage('Connecting to the shared room timer…')
        const read = await client.readInitial(attempt.signal)
        if (attempt.signal.aborted) return empty
        if (read.status === 'ok' && !read.observation.envelope.timer) {
          const at = Date.now()
          const local = sessionRef.current
          const seeded = await client.write(0, reconcileSession(local.deferredBreak && local.phase !== 'paused' ? releaseDeferredBreak(local, at) : local, at), at, attempt.signal)
          if (seeded.status !== 'ok' && seeded.status !== 'conflict') {
            // A response can be lost after the relay accepted revision 1.
            // Read back before reporting failure, without overwriting any state.
            const recovered = await client.readInitial(attempt.signal)
            if (attempt.signal.aborted) return empty
            if (recovered.status !== 'ok' || !recovered.observation.envelope.timer) {
              setRoomSyncMessage('Room created, but the shared timer was not initialized. Check the relay connection and retry the pairing code.')
              return { roomId: '', roomToken: '' }
            }
          }
        } else if (read.status !== 'ok' && (read.status !== 'unsupported' || resolved.timerSync === 1 || !resolved.ok)) {
          setRoomSyncMessage(read.status === 'unavailable'
            ? 'Room registered, but the timer connection timed out or failed. Check Background → Relay and retry.'
            : 'Room registered, but the relay rejected its timer request ('+(client.failureReason || 'timer unavailable')+'). Check Background → Relay and retry.')
          return { roomId: '', roomToken: '' }
        }
        if (attempt.signal.aborted) return empty
        updateSettings({ roomId, roomToken, roomRelayUrl: resolved.relayUrl, roomTimerProtocol: read.status === 'ok' || resolved.timerSync === 1 ? 1 : undefined })
        setActiveRelayUrl(resolved.relayUrl)
        setRelayBuiltIn(resolved.builtIn)
        setRelayDefault(resolved.defaultRelay)
        setRelayOk(resolved.ok)
        return { roomId, roomToken }
      } finally { if (pairingAttempt.current === attempt) pairingAttempt.current = null }
    },
    joinPairing: async (roomId: string, roomToken: string, relayUrl?: string) => {
      pairingAttempt.current?.abort()
      const attempt = new AbortController()
      pairingAttempt.current=attempt
      retryRoom.current=null
      try {
        const nextRelay = relayUrl || activeRelayRef.current || savedRelayForRuntime
        if (desktopShell && nextRelay.replace(/\/$/, '') !== DESKTOP_RELAY_URL) {
          setRoomSyncMessage('Desktop uses only Farfield’s public relay. Join this custom-relay room in the web app.')
          return
        }
        if (!nextRelay || !await registerRoom({ relayUrl: nextRelay, roomId, roomToken },attempt.signal)) {
          if(attempt.signal.aborted) return
          setRoomSyncMessage('Could not join the room. Check the pairing code and relay.')
          return
        }
        if(attempt.signal.aborted) return
        updateSettings({ roomId, roomToken, roomRelayUrl: nextRelay.replace(/\/$/, ''), roomTimerProtocol: undefined, relayUrl: persistedRelayUrl(nextRelay) })
        setActiveRelayUrl(nextRelay.replace(/\/$/, ''))
      } finally {if(pairingAttempt.current===attempt) pairingAttempt.current=null}
    },
    confirmPendingPairing: async () => {
      pairingAttempt.current?.abort()
      retryRoom.current=null
      if (!pendingPairing || pendingPairing.status !== 'confirm') return
      const attempt=new AbortController()
      pairingAttempt.current=attempt
      try {
        const nextRelay = pendingPairing.relay
        if (desktopShell && nextRelay.replace(/\/$/, '') !== DESKTOP_RELAY_URL) {
          setRoomSyncMessage('Desktop uses only Farfield’s public relay. Join this custom-relay room in the web app.')
          return
        }
        if (!nextRelay || !await registerRoom({
          relayUrl: nextRelay, roomId: pendingPairing.roomId, roomToken: pendingPairing.token,
        },attempt.signal)) {
          if(attempt.signal.aborted) return
          setRoomSyncMessage('Could not join the room. Check the pairing code and relay.')
          return
        }
        if(attempt.signal.aborted) return
        updateSettings({
          roomId: pendingPairing.roomId,
          roomToken: pendingPairing.token,
          roomRelayUrl: nextRelay.replace(/\/$/, ''),
          roomTimerProtocol: undefined,
          relayUrl: persistedRelayUrl(nextRelay),
        })
        setActiveRelayUrl(nextRelay.replace(/\/$/, ''))
        setPendingPairing(null)
        clearPairingLocation()
      } finally {if(pairingAttempt.current===attempt) pairingAttempt.current=null}
    },
    cancelPendingPairing: () => {
      pairingAttempt.current?.abort()
      setPendingPairing(null)
      clearPairingLocation()
    },
  }
}
