'use strict'

const path = require('node:path').posix
const APP_ORIGIN = 'https://qwecitq.github.io'
const APP_BASE = '/farfield/'
const APP_URL = APP_ORIGIN + APP_BASE
const RELAY_ORIGIN = 'https://farfield-relay.qwecitq.workers.dev'
const RELAY_ROUTES = new Set(['/health', '/v1/cancel', '/v1/dispatch-log', '/v1/heartbeat', '/v1/horizon', '/v1/lease', '/v1/peers', '/v1/rooms', '/v1/subscribe', '/v1/timer', '/v1/timer-alert'])
const NAV_ROUTES = new Set(['/farfield/', '/farfield', '/farfield/index.html', '/farfield/stats', '/farfield/stats/'])
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ico': 'image/x-icon', '.wasm': 'application/wasm',
}
const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self'", "manifest-src 'self'", "worker-src 'self'",
  "connect-src 'self' " + RELAY_ORIGIN, "media-src 'self' blob:", "object-src 'none'",
  "base-uri 'none'", "frame-ancestors 'none'", "frame-src 'none'", "form-action 'none'",
].join('; ')

function trustedRoute(value) {
  try {
    const url = new URL(value)
    return url.origin === APP_ORIGIN && !url.username && !url.password && NAV_ROUTES.has(url.pathname)
  } catch { return false }
}

function bundledAsset(value) {
  try {
    const url = new URL(value)
    if (url.origin !== APP_ORIGIN || url.username || url.password) return null
    if (NAV_ROUTES.has(url.pathname)) return { filename: 'index.html', mime: MIME_TYPES['.html'] }
    if (!url.pathname.startsWith(APP_BASE)) return null
    const relative = decodeURIComponent(url.pathname.slice(APP_BASE.length))
    if (!relative || relative.includes('\\') || relative.includes('%') || relative.includes('\0') ||
      relative.split('/').some(segment => !segment || segment === '.' || segment === '..')) return null
    const mime = MIME_TYPES[path.extname(relative)]
    if (!mime || !/^(?:assets\/|icons\/|fonts\/|(?:sw\.js|manifest\.webmanifest|favicon\.svg)$)/.test(relative)) return null
    return { filename: relative, mime }
  } catch { return null }
}

function isAllowedRelay(value, method) {
  try {
    const url = new URL(value)
    return url.origin === RELAY_ORIGIN && !url.username && !url.password &&
      RELAY_ROUTES.has(url.pathname) &&
      ['GET', 'POST', 'OPTIONS'].includes(method)
  } catch { return false }
}

function isTopFrame(event, window) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false
  const frame = event.senderFrame
  return Boolean(frame && frame === event.sender.mainFrame && !frame.parent)
}

module.exports = { isTopFrame, APP_URL, APP_ORIGIN, RELAY_ORIGIN, CSP, trustedRoute, bundledAsset, isAllowedRelay }
