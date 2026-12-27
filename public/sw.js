const CACHE = 'farfield-shell-v2'
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/icon-512.png']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
    ).then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/')) return

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone()
          caches.open(CACHE).then((cache) => cache.put('/index.html', copy))
          return response
        })
        .catch(() => caches.match('/index.html')),
    )
    return
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const fetched = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            caches.open(CACHE).then((cache) => cache.put(request, copy))
          }
          return response
        })
        .catch(() => cached)
      return cached || fetched
    }),
  )
})

let scheduled = []
let timers = new Map()
const shownAt = new Map()

function clearTimers() {
  for (const handle of timers.values()) clearTimeout(handle)
  timers = new Map()
}

function notificationTag(alert) {
  if (alert.tag) return alert.tag
  if (alert.kind === 'macro' || alert.kind === 'micro') return `farfield-${alert.kind}`
  return alert.id || 'farfield-break'
}

function claimNotificationSlot(tag, now = Date.now()) {
  const previous = shownAt.get(tag)
  if (previous != null && now - previous < 15000) return false
  shownAt.set(tag, now)
  return true
}

function showBreakNotification(alert) {
  const tag = notificationTag(alert)
  const pending = timers.get(alert.id) ?? timers.get(tag)
  if (pending != null) {
    clearTimeout(pending)
    timers.delete(alert.id)
    timers.delete(tag)
  }
  if (!claimNotificationSlot(tag)) return Promise.resolve()
  const returning = alert.cue === 'return' || String(tag).startsWith('farfield-return-')
  return self.registration.showNotification(alert.title || 'Farfield', {
    body: alert.body || 'Look about 20 feet away for 20 seconds.',
    tag,
    renotify: false,
    requireInteraction: !returning,
    data: alert,
    actions: returning
      ? [{ action: 'open', title: 'Open' }]
      : [
          { action: 'snooze', title: 'Snooze 2m' },
          { action: 'complete', title: 'Complete' },
          { action: 'open', title: 'Open' },
        ],
  })
}

self.addEventListener('message', (event) => {
  const data = event.data || {}
  if (data.type === 'FARFIELD_SCHEDULE') {
    scheduled = Array.isArray(data.alerts) ? data.alerts : []
    clearTimers()
    const now = Date.now()
    for (const alert of scheduled) {
      const delay = Math.max(0, alert.fireAt - now)
      const handle = setTimeout(() => showBreakNotification(alert), delay)
      timers.set(alert.id, handle)
      timers.set(notificationTag(alert), handle)
    }
  }
  if (data.type === 'FARFIELD_CANCEL') {
    scheduled = []
    clearTimers()
  }
  if (data.type === 'FARFIELD_SHOW' && data.alert) {
    event.waitUntil(showBreakNotification(data.alert))
  }
})

self.addEventListener('push', (event) => {
  let payload = {
    title: '20-20-20 eye rest',
    body: 'Look about 20 feet away for 20 seconds.',
    id: 'farfield-push',
  }
  try {
    if (event.data) payload = { ...payload, ...event.data.json() }
  } catch {
    if (event.data) payload.body = event.data.text()
  }
  event.waitUntil(showBreakNotification(payload))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const action = event.action || 'open'
  const alert = event.notification.data || {}
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const target = clients[0]
      const message = { type: 'FARFIELD_NOTIFICATION_ACTION', action, alert }
      if (target) {
        target.postMessage(message)
        return target.focus()
      }
      const url = `/?action=${encodeURIComponent(action)}`
      return self.clients.openWindow(url)
    }),
  )
})
