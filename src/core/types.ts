export type Theme = 'light' | 'dark' | 'sepia'

export type ReminderStyle = 'gentle' | 'standard' | 'strict'

export type ChimeTone = 'soft' | 'bell' | 'wood'

export type MacroInterval =
  | { kind: 'cycles'; every: number }
  | { kind: 'minutes'; every: number }

export type PlatformKind = 'web' | 'windows' | 'macos' | 'ios' | 'android' | 'linux'

export type RuntimeShell = 'web' | 'pwa' | 'tauri' | 'capacitor'

export type SessionPhase =
  | 'idle'
  | 'focus'
  | 'micro_break'
  | 'macro_break'
  | 'paused'
  | 'snoozed'

export type BreakKind = 'micro' | 'macro'

export type BreakOutcome = 'completed' | 'skipped' | 'missed'

export type IdlePolicy = 'pause' | 'credit_rest'

export type PresentationPolicy = 'defer' | 'downgrade'

export type DndPolicy = 'respect' | 'allow_alerts'

export type PermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

export interface Profile {
  id: string
  name: string
  description: string
  builtIn: boolean
  microIntervalMin: number
  microDurationSec: number
  macroInterval: MacroInterval
  macroDurationMin: number
  reminderStyle: ReminderStyle
  chimeEnabled: boolean
  chimeTone: ChimeTone
  notificationsEnabled: boolean
}

export interface ClockState {
  durationMs: number
  accumulatedMs: number
  runningSince: number | null
}

export interface BreakRecord {
  id: string
  at: number
  kind: BreakKind
  outcome: BreakOutcome
  snoozeCount: number
  plannedDurationMs: number
  actualDurationMs: number
  profileId: string
  profileName: string
  taskLabel: string
}

export interface SessionLog {
  id: string
  startedAt: number
  endedAt: number | null
  profileId: string
  profileName: string
  taskLabel: string
  screenTimeMs: number
  eyeRestMs: number
  breaks: BreakRecord[]
}

export interface SessionState {
  phase: SessionPhase
  pausedFrom: Exclude<SessionPhase, 'idle' | 'paused'> | null
  profile: Profile
  taskLabel: string
  clock: ClockState
  sessionId: string | null
  sessionStartedAt: number | null
  screenAccumulatedMs: number
  screenRunningSince: number | null
  eyeRestAccumulatedMs: number
  eyeRestRunningSince: number | null
  focusIntervalsCompleted: number
  screenSinceMacroMs: number
  pendingBreak: BreakKind | null
  currentBreakKind: BreakKind | null
  currentBreakSnoozeCount: number
  currentBreakStartedAt: number | null
  deferredBreak: BreakKind | null
  breaks: BreakRecord[]
  lastReconciledAt: number | null
}

export interface AppSettings {
  theme: Theme
  muted: boolean
  alertVolume: number
  breakShieldEnabled: boolean
  nativeShieldCoverageConsentVersion: number
  nativeShieldNeedsReenable: boolean
  idleThresholdSec: number
  idlePolicy: IdlePolicy
  presentationPolicy: PresentationPolicy
  dndPolicy: DndPolicy
  notificationsEnabled: boolean
  onboardingComplete: boolean
  activeProfileId: string
  lastTaskLabel: string
  relayUrl: string
  roomId: string
  roomToken: string
  roomRelayUrl: string
  roomTimerProtocol?: 1
}

export interface ScheduledAlert {
  id: string
  fireAt: number
  kind: BreakKind
  title: string
  body: string
  tag?: string
  cue?: 'start' | 'return'
  roomTimer?: { roomId: string; revision: number; sessionId: string; fireAt: number }
}

export interface HorizonPlan {
  generatedAt: number
  alerts: ScheduledAlert[]
  capped: boolean
  iosLimit: number
  rollingWindow: number
}

export interface DeviceIdentity {
  deviceId: string
  platform: PlatformKind
  name: string
  shell: RuntimeShell
}

export interface DeviceLease {
  holderId: string
  holderName: string
  holderPlatform: PlatformKind
  expiresAt: number
  lastInputAt: number
  manualOverrideUntil: number | null
  epoch: number
  updatedAt: number
}

export interface LeaseSnapshot {
  self: DeviceIdentity
  lease: DeviceLease | null
  role: 'primary' | 'follower' | 'unclaimed'
  peers: DeviceIdentity[]
  shouldAlert: boolean
}

export interface PermissionHealth {
  notifications: PermissionState
  serviceWorker: 'active' | 'registered' | 'unsupported' | 'error'
  localNotifications: 'available' | 'web_fallback' | 'unavailable'
  dndActive: boolean
  guidance: string[]
}

export interface DesktopStatus {
  available: boolean
  trayActive: boolean
  windowVisible: boolean
  idleMs: number
  sleeping: boolean
  presentationActive: boolean
  lastWakeAt: number | null
}

export interface SimulationState {
  suspended: boolean
  idleMs: number | null
  sleeping: boolean
  presentationActive: boolean
  dndActive: boolean
  permissionOverride: PermissionState | null
  virtualPeer: DeviceIdentity | null
  virtualPeerHoldsLease: boolean
}

export interface PersistedStore {
  version: 1
  settings: AppSettings
  profiles: Profile[]
  customProfiles: Profile[]
  sessions: SessionLog[]
  activeSession: SessionState | null
  device: DeviceIdentity
}
