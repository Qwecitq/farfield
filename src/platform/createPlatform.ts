import { permissionGuidance } from '../core/dnd.ts'
import { detectPlatform, detectShell } from '../core/persistence.ts'
import type { DeviceIdentity, PermissionHealth } from '../core/types.ts'
import { CapacitorNotificationScheduler } from './capacitorNotifications.ts'
import { WebDesktopBridge } from './desktopBridge.ts'
import { LocalSyncTransport } from './localSync.ts'
import { RelaySyncTransport } from './relaySync.ts'
import type { CapacitorLike, PlatformRuntime } from './types.ts'
import { WebNotificationScheduler } from './webNotifications.ts'

function readCapacitor(): CapacitorLike | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { Capacitor?: CapacitorLike }).Capacitor
}

export function createPlatform(
  device: DeviceIdentity,
  relay?: { relayUrl: string; roomId: string; roomToken: string },
): PlatformRuntime {
  const shell = detectShell()
  const platform = detectPlatform()
  const capacitor = readCapacitor()
  const nativeCapacitor = Boolean(capacitor?.isNativePlatform?.())
  const notifications = nativeCapacitor
    ? new CapacitorNotificationScheduler(capacitor)
    : new WebNotificationScheduler(shell === 'pwa' || 'serviceWorker' in navigator ? 'pwa' : 'web')
  const desktop = new WebDesktopBridge()
  const sync =
    relay?.relayUrl && relay.roomId && relay.roomToken
      ? new RelaySyncTransport(device, relay)
      : new LocalSyncTransport(device)

  return {
    shell: nativeCapacitor ? 'capacitor' : shell,
    platform,
    notifications,
    desktop,
    sync,
    async getPermissionHealth(): Promise<PermissionHealth> {
      const notificationsPermission = await notifications.getPermission()
      let serviceWorker: PermissionHealth['serviceWorker'] = 'unsupported'
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        try {
          const registration = await navigator.serviceWorker.getRegistration()
          serviceWorker = registration?.active ? 'active' : registration ? 'registered' : 'unsupported'
        } catch {
          serviceWorker = 'error'
        }
      }
      const health: PermissionHealth = {
        notifications: notificationsPermission,
        serviceWorker,
        localNotifications: nativeCapacitor ? 'available' : 'web_fallback',
        dndActive: false,
        guidance: [],
      }
      health.guidance = permissionGuidance(platform, health)
      return health
    },
    requestNotificationPermission() {
      return notifications.requestPermission()
    },
  }
}
