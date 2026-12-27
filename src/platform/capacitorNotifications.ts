import type { HorizonPlan, PermissionState, ScheduledAlert } from '../core/types.ts'
import type { CapacitorLike, CapacitorNotification, NotificationScheduler } from './types.ts'
import { WebNotificationScheduler } from './webNotifications.ts'

function hashId(id: string): number {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0
  return Math.abs(hash) || 1
}

function mapCapPermission(value: string | undefined): PermissionState {
  if (value === 'granted') return 'granted'
  if (value === 'denied') return 'denied'
  if (value === 'prompt' || value === 'prompt-with-rationale') return 'default'
  return 'default'
}

export class CapacitorNotificationScheduler implements NotificationScheduler {
  readonly kind = 'capacitor' as const
  private fallback = new WebNotificationScheduler('web')
  private scheduled: ScheduledAlert[] = []

  private readonly capacitor: CapacitorLike | undefined

  constructor(capacitor: CapacitorLike | undefined) {
    this.capacitor = capacitor
  }

  private plugin() {
    return this.capacitor?.Plugins?.LocalNotifications
  }

  async getPermission(): Promise<PermissionState> {
    const plugin = this.plugin()
    if (!plugin) return this.fallback.getPermission()
    const result = await plugin.checkPermissions()
    return mapCapPermission(result.display)
  }

  async requestPermission(): Promise<PermissionState> {
    const plugin = this.plugin()
    if (!plugin) return this.fallback.requestPermission()
    const result = await plugin.requestPermissions()
    return mapCapPermission(result.display)
  }

  async scheduleHorizon(plan: HorizonPlan): Promise<void> {
    const plugin = this.plugin()
    this.scheduled = plan.alerts.slice()
    if (!plugin) {
      await this.fallback.scheduleHorizon(plan)
      return
    }
    await this.cancelAll()
    this.scheduled = plan.alerts.slice()
    const notifications: CapacitorNotification[] = plan.alerts.map((alert) => ({
      id: hashId(alert.id),
      title: alert.title,
      body: alert.body,
      schedule: { at: new Date(alert.fireAt) },
      extra: { kind: alert.kind, alertId: alert.id },
    }))
    if (notifications.length > 0) await plugin.schedule({ notifications })
  }

  async cancelAll(): Promise<void> {
    const plugin = this.plugin()
    this.scheduled = []
    if (!plugin) {
      await this.fallback.cancelAll()
      return
    }
    const pending = await plugin.getPending()
    if (pending.notifications.length > 0) {
      await plugin.cancel({
        notifications: pending.notifications.map((item) => ({ id: item.id })),
      })
    }
  }

  async showImmediate(alert: ScheduledAlert): Promise<void> {
    const plugin = this.plugin()
    if (!plugin) {
      await this.fallback.showImmediate(alert)
      return
    }
    await plugin.schedule({
      notifications: [
        {
          id: hashId(alert.id),
          title: alert.title,
          body: alert.body,
        },
      ],
    })
  }

  async pending(): Promise<ScheduledAlert[]> {
    return this.scheduled.slice()
  }
}
