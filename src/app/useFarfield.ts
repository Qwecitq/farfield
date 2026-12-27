import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { installAudioUnlock, playChime, unlockAudio } from '../audio/chime.ts'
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
  persistProfiles,
  saveStore,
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

export function useFarfield() {
  const [store, setStore] = useState(() => loadStore())
  const profiles = useMemo(() => allProfiles(store), [store])
  const [session, setSession] = useState<SessionState>(() => {
    const loaded = loadStore()
    if (loaded.activeSession) return loaded.activeSession
    return createIdleSession(findProfile(allProfiles(loaded), loaded.settings.activeProfileId), loaded.settings.lastTaskLabel)
  })
  const [now, setNow] = useState(() => Date.now())
  const [view, setView] = useState<AppView>('focus')
  const [simulation, setSimulation] = useState<SimulationState>(defaultSimulation)
  const [horizon, setHorizon] = useState<HorizonPlan | null>(null)
  const [lease, setLease] = useState<LeaseSnapshot | null>(null)
  const [health, setHealth] = useState<PermissionHealth | null>(null)
  const [relayOk, setRelayOk] = useState(false)
  const [relayBuiltIn, setRelayBuiltIn] = useState(false)
  const [relayDefault, setRelayDefault] = useState(false)
  const [activeRelayUrl, setActiveRelayUrl] = useState(store.settings.relayUrl)
  const [statusNote, setStatusNote] = useState<string | null>(null)
  const [installHint, setInstallHint] = useState(false)
  const [presenting, setPresenting] = useState(false)
  const [debugMode, setDebugMode] = useState(false)
  const [pendingPairing, setPendingPairing] = useState<PendingPairing | null>(null)
  const [pipSupported, setPipSupported] = useState(false)

  const relayAuth = {
    relayUrl: activeRelayUrl,
    roomId: store.settings.roomId,
    roomToken: store.settings.roomToken,
  }
  const platformRef = useRef(createPlatform(store.device, relayAuth))
  const presentingRef = useRef(presenting)
  presentingRef.current = presenting
  const coordinatorRef = useRef(new DeviceLeaseCoordinator(store.device, platformRef.current.sync))
  const sessionRef = useRef(session)
  const previousSessionRef = useRef(session)
  const settingsRef = useRef(store.settings)
  const activeRelayRef = useRef(activeRelayUrl)
  const simulationRef = useRef(simulation)
  const suspendedAtRef = useRef<number | null>(null)
  const sleepStartedRef = useRef<number | null>(null)
  const lastAlertKey = useRef<string | null>(null)
  const lastBreakEndKey = useRef<string | null>(null)
  const lastInputAt = useRef(Date.now())

  sessionRef.current = session
  settingsRef.current = store.settings
  activeRelayRef.current = activeRelayUrl
  simulationRef.current = simulation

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
    setStore((current) => {
      const next = { ...current, settings: { ...current.settings, ...patch } }
      saveStore(withActiveSession(next, sessionRef.current.phase === 'idle' ? null : sessionRef.current))
      return next
    })
  }, [])

  const refreshHorizon = useCallback(async (state: SessionState, at: number) => {
    const presentingNow = presentingRef.current || simulationRef.current.presentationActive
    const plan = scheduledHorizon(state, at, { presenting: presentingNow })
    setHorizon(plan)
    const snapshot = coordinatorRef.current.snapshot(at)
    const sim = simulationRef.current
    const clearAlerts = shouldClearScheduledAlerts({
      presenting: presentingNow,
      follower: snapshot.role === 'follower' || sim.virtualPeerHoldsLease,
    })
    if (clearAlerts) {
      await platformRef.current.notifications.cancelAll()
      if (activeRelayRef.current && settingsRef.current.roomId && settingsRef.current.roomToken) {
        await uploadHorizon(
          {
            relayUrl: activeRelayRef.current,
            roomId: settingsRef.current.roomId,
            roomToken: settingsRef.current.roomToken,
          },
          store.device,
          [],
        )
      }
      return plan
    }
    await platformRef.current.notifications.scheduleHorizon(plan)
    if (activeRelayRef.current && settingsRef.current.roomId && settingsRef.current.roomToken) {
      await uploadHorizon(
        {
          relayUrl: activeRelayRef.current,
          roomId: settingsRef.current.roomId,
          roomToken: settingsRef.current.roomToken,
        },
        store.device,
        plan.alerts,
      )
    }
    return plan
  }, [store.device])

  const announceBreak = useCallback(async (state: SessionState, at: number) => {
    if (!isBreakPhase(state.phase)) return
    const key = `${state.sessionId}_${state.currentBreakKind}_${state.currentBreakStartedAt}`
    if (lastAlertKey.current === key) return
    lastAlertKey.current = key
    const permission = simulationRef.current.permissionOverride ?? (await platformRef.current.notifications.getPermission())
    const snapshot = coordinatorRef.current.snapshot(at)
    const decision = decideAlert({
      dndPolicy: settingsRef.current.dndPolicy,
      dndActive: simulationRef.current.dndActive,
      presentationActive: presentingRef.current || simulationRef.current.presentationActive,
      presentationPolicy: settingsRef.current.presentationPolicy,
      muted: settingsRef.current.muted,
      chimeEnabled: state.profile.chimeEnabled,
      notificationsEnabled: settingsRef.current.notificationsEnabled && state.profile.notificationsEnabled,
      permissionGranted: permission === 'granted',
      isPrimaryDevice: snapshot.role !== 'follower' && !simulationRef.current.virtualPeerHoldsLease,
      tabVisible: typeof document === 'undefined' ? true : document.visibilityState === 'visible',
      reminderStyle: state.profile.reminderStyle,
    })
    setStatusNote(decision.reason)
    if (decision.playChime) await playChime(state.profile.chimeTone, 'break-start')
    if (decision.showOsNotification) {
      await platformRef.current.notifications.showImmediate({
        id: `farfield-${state.currentBreakKind ?? 'micro'}`,
        fireAt: at,
        kind: state.currentBreakKind ?? 'micro',
        title: state.currentBreakKind === 'macro' ? 'Time for a longer rest' : '20-20-20 eye rest',
        body: 'Look about 20 feet away. Soften your gaze and blink slowly.',
      })
    }
  }, [])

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
      const at = Date.now()
      if (data.action === 'snooze') setSession((current) => snoozeBreak(current, at, 2))
      if (data.action === 'complete') setSession((current) => completeBreak(current, at))
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    const params = new URLSearchParams(window.location.search)
    setDebugMode(params.get('debug') === '1')
    setPipSupported('documentPictureInPicture' in window)
    const action = params.get('action')
    if (action === 'snooze') setSession((current) => snoozeBreak(current, Date.now(), 2))
    if (action === 'complete') setSession((current) => completeBreak(current, Date.now()))
    void resolveRelayUrl(settingsRef.current.relayUrl, window.location.origin).then((resolved) => {
      setActiveRelayUrl(resolved.relayUrl)
      setRelayBuiltIn(resolved.builtIn)
      setRelayDefault(resolved.defaultRelay)
      setRelayOk(resolved.ok)
      setPendingPairing(pendingPairingFromSearch(window.location.search, resolved.relayUrl || settingsRef.current.relayUrl))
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
  }, [])

  const announceBreakEnd = useCallback(async (previous: SessionState, next: SessionState, at: number) => {
    const permission = simulationRef.current.permissionOverride ?? (await platformRef.current.notifications.getPermission())
    const snapshot = coordinatorRef.current.snapshot(at)
    const decision = decideBreakEndAlert({
      dndPolicy: settingsRef.current.dndPolicy,
      dndActive: simulationRef.current.dndActive,
      presentationActive: presentingRef.current || simulationRef.current.presentationActive,
      presentationPolicy: settingsRef.current.presentationPolicy,
      muted: settingsRef.current.muted,
      chimeEnabled: next.profile.chimeEnabled,
      notificationsEnabled: settingsRef.current.notificationsEnabled && next.profile.notificationsEnabled,
      permissionGranted: permission === 'granted',
      isPrimaryDevice: snapshot.role !== 'follower' && !simulationRef.current.virtualPeerHoldsLease,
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
    if (plan.playChime) await playChime(next.profile.chimeTone, 'break-end')
    if (plan.notification) await platformRef.current.notifications.showImmediate(plan.notification)
  }, [])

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
            deferBreaks: presentingRef.current || simulationRef.current.presentationActive,
          }),
        )
      }
      frame = window.requestAnimationFrame(loop)
    }
    frame = window.requestAnimationFrame(loop)
    const interval = window.setInterval(() => {
      const at = Date.now()
      if (!simulationRef.current.suspended && !simulationRef.current.sleeping) {
        setSession((current) =>
          tickSession(current, at, {
            deferBreaks: presentingRef.current || simulationRef.current.presentationActive,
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
          deferBreaks: presentingRef.current || simulationRef.current.presentationActive,
        }),
      )
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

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
      if (action.type === 'pause') setSession((current) => pauseSession(current, at))
      if (action.type === 'resume') setSession((current) => resumeSession(current, at))
      if (action.type === 'snooze') setSession((current) => snoozeBreak(current, at, action.minutes))
      if (action.type === 'switch_mode') {
        const profile = findProfile(allProfiles(storeRef.current), action.profileId)
        setSession((current) => applyProfile(current, profile))
      }
    })
    const desktopPoll = window.setInterval(() => {
      void platformRef.current.desktop.getStatus().then((status) => {
        if (!status.available) return
        if (status.presentationActive) setPresenting(true)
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
  }, [])

  useEffect(() => {
    const idleMs = simulation.idleMs
    if (idleMs == null) return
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
  }, [simulation.idleMs, store.settings.idlePolicy, store.settings.idleThresholdSec])

  useEffect(() => {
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
  }, [simulation.sleeping])

  useEffect(() => {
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
  }, [simulation.suspended, store.settings.idlePolicy, store.settings.idleThresholdSec])

  useEffect(() => {
    platformRef.current = createPlatform(store.device, {
      relayUrl: activeRelayUrl,
      roomId: store.settings.roomId,
      roomToken: store.settings.roomToken,
    })
    coordinatorRef.current = new DeviceLeaseCoordinator(store.device, platformRef.current.sync)
    void coordinatorRef.current.start()
    if (!activeRelayUrl) {
      setRelayOk(false)
      return
    }
    void fetchRelayHealth(activeRelayUrl).then((result) => setRelayOk(result.ok))
  }, [store.device, activeRelayUrl, store.settings.roomId, store.settings.roomToken])

  useEffect(() => {
    let cancelled = false
    void resolveRelayUrl(store.settings.relayUrl, window.location.origin).then((resolved) => {
      if (cancelled) return
      setActiveRelayUrl(resolved.relayUrl)
      setRelayBuiltIn(resolved.builtIn)
      setRelayDefault(resolved.defaultRelay)
      setRelayOk(resolved.ok)
    })
    return () => {
      cancelled = true
    }
  }, [store.settings.relayUrl])

  useEffect(() => {
    const at = Date.now()
    if (presenting || simulation.presentationActive) {
      setSession((current) => deferActiveBreak(current, at))
      return
    }
    setSession((current) => (current.deferredBreak ? releaseDeferredBreak(current, at) : current))
  }, [presenting, simulation.presentationActive])

  const start = useCallback(async () => {
    await unlockAudio()
    setSession((current) => startSession(current, Date.now()))
  }, [])

  const toggle = useCallback(async () => {
    await unlockAudio()
    setSession((current) => {
      const at = Date.now()
      if (current.phase === 'idle') return startSession(current, at)
      if (current.phase === 'paused') return resumeSession(current, at)
      return pauseSession(current, at)
    })
  }, [])

  const reset = useCallback(() => {
    setSession((current) => {
      const result = resetSession(current, Date.now())
      if (result.log) {
        setStore((existing) => {
          const next = appendSession(existing, result.log)
          saveStore(withActiveSession(next, null))
          return next
        })
      }
      return result.state
    })
  }, [])

  const selectProfile = useCallback((profile: Profile) => {
    setSession((current) => applyProfile(current, profile))
    updateSettings({ activeProfileId: profile.id })
  }, [updateSettings])

  const saveProfile = useCallback((profile: Profile) => {
    setStore((current) => {
      const nextProfiles = upsertProfile(allProfiles(current), profile)
      const next = persistProfiles(current, nextProfiles)
      saveStore(next)
      return next
    })
    setSession((current) => (current.profile.id === profile.id ? applyProfile(current, profile) : current))
  }, [])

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
    setSession((current) => {
      if (current.profile.id !== id) return current
      return applyProfile(current, findProfile(profiles.filter((profile) => profile.id !== id), 'classic'))
    })
  }, [profiles])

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
    const relay = await fetchRelayHealth(activeRelayRef.current)
    setRelayOk(relay.ok)
    if (
      relay.ok &&
      relay.vapidPublicKey &&
      permission === 'granted' &&
      store.settings.roomId &&
      store.settings.roomToken
    ) {
      await subscribeWebPush(
        {
          relayUrl: activeRelayRef.current,
          roomId: store.settings.roomId,
          roomToken: store.settings.roomToken,
        },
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
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return
      if (event.code === 'Space') {
        event.preventDefault()
        void toggle()
      }
      if (event.key === 'r' || event.key === 'R') reset()
      if ((event.key === 's' || event.key === 'S') && isBreakPhase(sessionRef.current.phase)) {
        setSession((current) => snoozeBreak(current, Date.now(), 2))
      }
      if (event.key === 'm' || event.key === 'M') updateSettings({ muted: !settingsRef.current.muted })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reset, toggle, updateSettings])

  const remaining = remainingForDisplay(session, now)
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
    view,
    setView,
    simulation,
    setSimulation,
    horizon,
    lease,
    health,
    relayOk,
    relayBuiltIn,
    relayDefault,
    activeRelayUrl,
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
    reset,
    pause: () => setSession((current) => pauseSession(current, Date.now())),
    resume: () => setSession((current) => resumeSession(current, Date.now())),
    snooze: (minutes: 2 | 5) => setSession((current) => snoozeBreak(current, Date.now(), minutes)),
    skip: () => setSession((current) => skipBreak(current, Date.now())),
    complete: () => setSession((current) => completeBreak(current, Date.now())),
    practice: () => {
      void unlockAudio()
      setSession((current) => practiceEyeRest(current, Date.now()))
    },
    testChime: async (tone: Profile['chimeTone']) => {
      await unlockAudio()
      await playChime(tone, 'break-start')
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
      const target = relayUrl.trim() || activeRelayRef.current || configuredDefaultRelayUrl() || window.location.origin
      const result = await fetchRelayHealth(target)
      if (!relayUrl.trim() || target === activeRelayRef.current) setRelayOk(result.ok)
      return result
    },
    createPairing: async () => {
      const resolved = await resolveRelayUrl(store.settings.relayUrl, window.location.origin)
      const roomId = store.settings.roomId || `room_${randomToken(8)}`
      const roomToken = store.settings.roomToken || randomToken(24)
      updateSettings({ roomId, roomToken })
      setActiveRelayUrl(resolved.relayUrl)
      setRelayBuiltIn(resolved.builtIn)
      setRelayDefault(resolved.defaultRelay)
      setRelayOk(resolved.ok)
      if (resolved.relayUrl) {
        await registerRoom({ relayUrl: resolved.relayUrl, roomId, roomToken })
      }
      return { roomId, roomToken }
    },
    joinPairing: async (roomId: string, roomToken: string, relayUrl?: string) => {
      const nextRelay = relayUrl || activeRelayRef.current || store.settings.relayUrl
      updateSettings({ roomId, roomToken, relayUrl: persistedRelayUrl(nextRelay) })
      if (nextRelay) await registerRoom({ relayUrl: nextRelay, roomId, roomToken })
    },
    confirmPendingPairing: async () => {
      if (!pendingPairing || pendingPairing.status !== 'confirm') return
      const nextRelay = pendingPairing.relay
      updateSettings({
        roomId: pendingPairing.roomId,
        roomToken: pendingPairing.token,
        relayUrl: persistedRelayUrl(nextRelay),
      })
      setPendingPairing(null)
      clearPairingLocation()
      if (nextRelay) {
        await registerRoom({
          relayUrl: nextRelay,
          roomId: pendingPairing.roomId,
          roomToken: pendingPairing.token,
        })
      }
    },
    cancelPendingPairing: () => {
      setPendingPairing(null)
      clearPairingLocation()
    },
  }
}
