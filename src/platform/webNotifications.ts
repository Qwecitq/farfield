import type { HorizonPlan, PermissionState, ScheduledAlert } from '../core/types.ts'
import { appBasePath, serviceWorkerUrl } from './appPaths.ts'
import type { NotificationScheduler } from './types.ts'

export function chooseNotificationPath(input: { hasServiceWorkerController: boolean }): 'service-worker' | 'page' {
  return input.hasServiceWorkerController ? 'service-worker' : 'page'
}

export function notificationTag(alert: { id?: string; kind?: string; tag?: string }): string {
  if (alert.tag) return alert.tag
  if (alert.kind === 'macro' || alert.kind === 'micro') return `farfield-${alert.kind}`
  return alert.id || 'farfield-break'
}

const recentlyShown = new Map<string, number>()

export function claimNotificationSlot(tag: string, now = Date.now(), windowMs = 15_000): boolean {
  const previous = recentlyShown.get(tag)
  if (previous != null && now - previous < windowMs) return false
  recentlyShown.set(tag, now)
  return true
}

export function resetNotificationSlots(): void {
  recentlyShown.clear()
}

function mapPermission(value: NotificationPermission | undefined): PermissionState {
  if (typeof Notification === 'undefined') return 'unsupported'
  if (value === 'granted' || value === 'denied' || value === 'default') return value
  return 'default'
}

export class WebNotificationScheduler implements NotificationScheduler {
  readonly kind: 'web' | 'pwa'
  private timers = new Map<string, number>()
  private scheduled: ScheduledAlert[] = []

  constructor(kind: 'web' | 'pwa' = 'web') {
    this.kind = kind
  }

  async getPermission(): Promise<PermissionState> {
    if (typeof Notification === 'undefined') return 'unsupported'
    return mapPermission(Notification.permission)
  }

  async requestPermission(): Promise<PermissionState> {
    if (typeof Notification === 'undefined') return 'unsupported'
    const result = await Notification.requestPermission()
    if (this.kind === 'pwa') await this.ensureServiceWorker()
    return mapPermission(result)
  }

  async scheduleHorizon(plan: HorizonPlan): Promise<void> {
    await this.cancelAll()
    this.scheduled = plan.alerts.slice()
    const permission = await this.getPermission()
    if (permission !== 'granted') return

    const path = chooseNotificationPath({
      hasServiceWorkerController: Boolean(navigator.serviceWorker?.controller),
    })
    if (path === 'service-worker') {
      await this.ensureServiceWorker()
      navigator.serviceWorker?.controller?.postMessage({
        type: 'FARFIELD_SCHEDULE',
        alerts: plan.alerts,
      })
      return
    }

    const now = Date.now()
    for (const alert of plan.alerts) {
      const delay = Math.max(0, alert.fireAt - now)
      const handle = window.setTimeout(() => {
        void this.showImmediate(alert)
      }, delay)
      this.timers.set(alert.id, handle)
      this.timers.set(notificationTag(alert), handle)
    }
  }

  async cancelAll(): Promise<void> {
    for (const handle of this.timers.values()) window.clearTimeout(handle)
    this.timers.clear()
    this.scheduled = []
    navigator.serviceWorker?.controller?.postMessage({ type: 'FARFIELD_CANCEL' })
  }

  async showImmediate(alert: ScheduledAlert): Promise<void> {
    if ((await this.getPermission()) !== 'granted') return
    const tag = notificationTag(alert)
    const pending = this.timers.get(alert.id) ?? this.timers.get(tag)
    if (pending != null) {
      window.clearTimeout(pending)
      this.timers.delete(alert.id)
      this.timers.delete(tag)
    }
    if (!claimNotificationSlot(tag)) return
    if (navigator.serviceWorker?.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'FARFIELD_SHOW', alert: { ...alert, tag } })
      return
    }
    new Notification(alert.title, {
      body: alert.body,
      tag,
      silent: false,
    })
  }

  async pending(): Promise<ScheduledAlert[]> {
    return this.scheduled.slice()
  }

  notificationPath(): 'service-worker' | 'page' {
    return chooseNotificationPath({
      hasServiceWorkerController: Boolean(typeof navigator !== 'undefined' && navigator.serviceWorker?.controller),
    })
  }

  private async ensureServiceWorker(): Promise<void> {
    if (!('serviceWorker' in navigator)) return
    const existing = await navigator.serviceWorker.getRegistration()
    if (!existing) await navigator.serviceWorker.register(serviceWorkerUrl(), { scope: appBasePath() })
    await navigator.serviceWorker.ready
  }
}
