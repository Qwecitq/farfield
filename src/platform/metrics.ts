export type MetricEventType =
  | 'visit'
  | 'session_started'
  | 'break_completed'
  | 'app_installed'
  | 'install_accepted'
  | 'standalone_launch'

const VISITOR_KEY = 'farfield.metrics.visitor'
const SESSION_KEY = 'farfield.metrics.session'

function randomKey(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function readOrCreate(storage: Storage, key: string): string {
  const existing = storage.getItem(key)
  if (existing && /^[a-f0-9]{32}$/.test(existing)) return existing
  const created = randomKey()
  storage.setItem(key, created)
  return created
}

export function isStatsRoute(
  location: Pick<Location, 'pathname' | 'search'> = window.location,
  base = typeof import.meta === 'undefined' ? '/' : import.meta.env.BASE_URL || '/',
): boolean {
  const prefix = base.endsWith('/') ? base : `${base}/`
  const statsPath = `${prefix}stats`.replace(/\/{2,}/g, '/')
  return (
    location.pathname === '/stats' ||
    location.pathname === statsPath ||
    location.pathname === statsPath.replace(/\/$/, '') ||
    new URLSearchParams(location.search).get('stats') === '1'
  )
}

export function installMode(): 'browser' | 'standalone' {
  const iosStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  const displayStandalone = window.matchMedia?.('(display-mode: standalone)').matches ?? false
  return iosStandalone || displayStandalone ? 'standalone' : 'browser'
}

export async function recordMetric(eventType: MetricEventType): Promise<void> {
  if (typeof window === 'undefined' || isStatsRoute()) return
  if (navigator.webdriver) return
  try {
    const visitorKey = readOrCreate(localStorage, VISITOR_KEY)
    const sessionKey = readOrCreate(sessionStorage, SESSION_KEY)
    const onceKey = `farfield.metrics.once.${eventType}`
    if ((eventType === 'visit' || eventType === 'standalone_launch') && sessionStorage.getItem(onceKey)) return
    if (eventType === 'visit' || eventType === 'standalone_launch') sessionStorage.setItem(onceKey, '1')
    const eventId = randomKey()
    await fetch('/api/metrics/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        eventType,
        visitorKey,
        sessionKey,
        eventId,
        installMode: installMode(),
      }),
      keepalive: true,
    })
  } catch {
    // Metrics must never interrupt the timer.
  }
}

export function recordAppOpen(): void {
  void recordMetric('visit')
  if (installMode() === 'standalone') void recordMetric('standalone_launch')
}

export function listenForInstallMetrics(): () => void {
  const onInstalled = () => {
    void recordMetric('app_installed')
  }
  const onPrompt = (event: Event) => {
    const promptEvent = event as Event & { userChoice?: Promise<{ outcome: string }> }
    void promptEvent.userChoice?.then((choice) => {
      if (choice.outcome === 'accepted') void recordMetric('install_accepted')
    })
  }
  window.addEventListener('appinstalled', onInstalled)
  window.addEventListener('beforeinstallprompt', onPrompt)
  return () => {
    window.removeEventListener('appinstalled', onInstalled)
    window.removeEventListener('beforeinstallprompt', onPrompt)
  }
}
