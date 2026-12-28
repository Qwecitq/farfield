import { defaultProfiles, mergeProfiles, splitProfiles } from './profiles.ts'
import type {
  AppSettings,
  DeviceIdentity,
  PersistedStore,
  PlatformKind,
  Profile,
  RuntimeShell,
  SessionLog,
  SessionState,
} from './types.ts'
import { uid } from './format.ts'

export const STORAGE_KEY = 'farfield.v1'

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  muted: false,
  alertVolume: 100,
  breakShieldEnabled: false,
  idleThresholdSec: 90,
  idlePolicy: 'pause',
  presentationPolicy: 'defer',
  dndPolicy: 'respect',
  notificationsEnabled: true,
  onboardingComplete: false,
  activeProfileId: 'classic',
  lastTaskLabel: '',
  relayUrl: '',
  roomId: '',
  roomToken: '',
  roomRelayUrl: '',
}

export function detectPlatform(): PlatformKind {
  if (typeof navigator === 'undefined') return 'web'
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos'
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux/i.test(ua)) return 'linux'
  return 'web'
}

export function detectShell(): RuntimeShell {
  if (typeof window === 'undefined') return 'web'
  const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  if (cap?.isNativePlatform?.()) return 'capacitor'
  if (window.matchMedia?.('(display-mode: standalone)').matches) return 'pwa'
  return 'web'
}

export function defaultDevice(): DeviceIdentity {
  const platform = detectPlatform()
  const shell = detectShell()
  return {
    deviceId: uid('device'),
    platform,
    name: defaultDeviceName(platform, shell),
    shell,
  }
}

export function defaultDeviceName(platform: PlatformKind, _shell: RuntimeShell): string {
  if (platform === 'ios') return 'iPhone'
  if (platform === 'android') return 'Android phone'
  if (platform === 'macos') return 'Mac browser'
  if (platform === 'windows') return 'Windows browser'
  return 'This browser'
}

export function defaultStore(): PersistedStore {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    profiles: defaultProfiles(),
    customProfiles: [],
    sessions: [],
    activeSession: null,
    device: defaultDevice(),
  }
}

export function sanitizeAlertVolume(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.max(0, Math.min(100, value))) : 100
}

export function loadStore(storage: Pick<Storage, 'getItem'> = localStorage): PersistedStore {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return defaultStore()
    const parsed = JSON.parse(raw) as Partial<PersistedStore>
    const profiles = mergeProfiles(parsed.profiles, parsed.customProfiles)
    const split = splitProfiles(profiles)
    return {
      version: 1,
      settings: { ...DEFAULT_SETTINGS, ...parsed.settings, alertVolume: sanitizeAlertVolume(parsed.settings?.alertVolume), breakShieldEnabled: parsed.settings?.breakShieldEnabled === true },
      profiles: split.builtins,
      customProfiles: split.custom,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      activeSession: parsed.activeSession ?? null,
      device: parsed.device?.deviceId ? parsed.device : defaultDevice(),
    }
  } catch {
    return defaultStore()
  }
}

export function saveStore(
  store: PersistedStore,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(store))
}

export function allProfiles(store: PersistedStore): Profile[] {
  return [...store.profiles, ...store.customProfiles]
}

export function persistProfiles(store: PersistedStore, profiles: Profile[]): PersistedStore {
  const split = splitProfiles(profiles)
  return { ...store, profiles: split.builtins, customProfiles: split.custom }
}

export function appendSession(store: PersistedStore, log: SessionLog | null): PersistedStore {
  if (!log) return store
  const sessions = store.sessions.filter((session) => session.id !== log.id)
  return { ...store, sessions: [...sessions, log] }
}

export function withActiveSession(store: PersistedStore, activeSession: SessionState | null): PersistedStore {
  return { ...store, activeSession }
}
