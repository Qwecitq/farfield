'use strict'
const { session } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { APP_URL, APP_ORIGIN, CSP, trustedRoute, bundledAsset, isAllowedRelay } = require('./paths.cjs')

function safeReply(status, body = '') {
  return new Response(body, { status, headers: { 'cache-control': 'no-store' } })
}

async function configureSession({ partition, dist, getMainWindow }) {
  const ses = session.fromPartition(partition)
  // Don't let a previous bundled service worker or cache shadow a newer release.
  // LocalStorage/IndexedDB (settings and pairing) remain intact.
  await ses.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
  ses.setPermissionRequestHandler((web, permission, callback, details) => {
    let allowed = false
    try {
      allowed = permission === 'notifications' && web === getMainWindow()?.webContents &&
        trustedRoute(web.getURL()) && new URL(details.requestingUrl || APP_URL).origin === APP_ORIGIN
    } catch { /* deny malformed request */ }
    callback(allowed)
  })
  ses.setPermissionCheckHandler((web, permission, origin) =>
    permission === 'notifications' && web === getMainWindow()?.webContents && origin === APP_ORIGIN)
  // This isolated session pretends ONLY that its packaged local assets are at
  // the existing public application's origin, preserving existing relay CORS
  // and QR codes without disabling webSecurity or importing browser data.
  // No network fallback can serve executable code for the app origin.
  ses.protocol.handle('https', async request => {
    const url = new URL(request.url)
    if (url.origin === APP_ORIGIN) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return safeReply(405)
      const asset = bundledAsset(request.url)
      if (!asset) return safeReply(404)
      try {
        const target = path.resolve(dist, asset.filename)
        if (!target.startsWith(dist + path.sep)) return safeReply(403)
        const content = await fs.readFile(target)
        return new Response(request.method === 'HEAD' ? null : content, {
          headers: {
            'content-type': asset.mime, 'content-security-policy': CSP,
            'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
          },
        })
      } catch { return safeReply(404) }
    }
    if (isAllowedRelay(request.url, request.method)) {
      try {
        // Forbid redirects to other HTTPS hosts, including attacker-controlled relays.
        return await ses.fetch(request, { bypassCustomProtocolHandlers: true, redirect: 'error' })
      } catch { return safeReply(502) }
    }
    return safeReply(403)
  })
  // Packaged desktop supports the existing public HTTPS relay only. Deny HTTP
  // and other network schemes rather than bypassing its HTTPS/CORS protections.
  ses.protocol.handle('http', () => safeReply(403))
  return ses
}

module.exports = { configureSession }
