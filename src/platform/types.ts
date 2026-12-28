import type {
  DesktopStatus,
  DeviceIdentity,
  DeviceLease,
  HorizonPlan,
  PermissionHealth,
  PermissionState,
  PlatformKind,
  RuntimeShell,
  ScheduledAlert,
} from '../core/types.ts'

export interface NotificationScheduler {
  readonly kind: 'web' | 'pwa' | 'capacitor' | 'web-push'
  getPermission(): Promise<PermissionState>
  requestPermission(): Promise<PermissionState>
  scheduleHorizon(plan: HorizonPlan): Promise<void>
  cancelAll(): Promise<void>
  showImmediate(alert: ScheduledAlert): Promise<void>
  pending(): Promise<ScheduledAlert[]>
}

export interface DesktopBridge {
  readonly available: boolean
  getStatus(): Promise<DesktopStatus>
  setTrayTitle(title: string): Promise<void>
  setWindowVisible(visible: boolean): Promise<void>
  onAction(handler: (action: DesktopAction) => void): () => void
}

export type DesktopAction =
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'snooze'; minutes: 2 | 5 }
  | { type: 'switch_mode'; profileId: string }
  | { type: 'show' }
  | { type: 'quit' }

export interface SyncMessage {
  type: 'lease' | 'heartbeat' | 'presence' | 'release'
  from: DeviceIdentity
  lease?: DeviceLease | null
  sentAt: number
}

export interface SyncTransport {
  readonly kind: 'local' | 'remote'
  dispose?(): void
  publish(message: SyncMessage): Promise<void>
  subscribe(handler: (message: SyncMessage) => void): () => void
  claimLease?(now: number, lastInputAt: number, manual: boolean): Promise<DeviceLease | null | undefined>
  readLease(): Promise<DeviceLease | null>
  writeLease(lease: DeviceLease | null): Promise<void>
  listPeers(): Promise<DeviceIdentity[]>
}

export interface PlatformRuntime {
  shell: RuntimeShell
  platform: PlatformKind
  notifications: NotificationScheduler
  desktop: DesktopBridge
  sync: SyncTransport
  getPermissionHealth(): Promise<PermissionHealth>
  requestNotificationPermission(): Promise<PermissionState>
}

export interface CapacitorLike {
  isNativePlatform?: () => boolean
  getPlatform?: () => string
  Plugins?: {
    LocalNotifications?: {
      checkPermissions: () => Promise<{ display: string }>
      requestPermissions: () => Promise<{ display: string }>
      schedule: (options: { notifications: CapacitorNotification[] }) => Promise<void>
      cancel: (options: { notifications: { id: number }[] }) => Promise<void>
      getPending: () => Promise<{ notifications: CapacitorNotification[] }>
    }
  }
}

export interface CapacitorNotification {
  id: number
  title: string
  body: string
  schedule?: { at: Date }
  extra?: Record<string, string>
}
