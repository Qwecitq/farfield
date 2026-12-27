import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, normalize, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sql } from './db.mjs'
import { handleMetricsRequest } from './metricsHttp.mjs'
import { createRelayRuntime, handleRelayRequest } from './relayHttp.mjs'
import { loadPersistedRooms, loadPersistedVapid, persistRoom } from './relayStore.mjs'

const defaultDistDir = resolve('dist')
const port = Number(process.env.PORT || 4173)
const host = process.env.HOST || '0.0.0.0'

const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const NO_CACHE_FILES = new Set(['index.html', 'sw.js', 'manifest.webmanifest'])

export function cacheControlFor(urlPath, filePath) {
  const base = filePath.split(/[/\\]/).pop() ?? ''
  if (NO_CACHE_FILES.has(base)) return 'no-cache'
  if (urlPath.startsWith('/assets/')) return 'public, max-age=31536000, immutable'
  return 'public, max-age=3600'
}

export function safeFile(pathname, distDir = defaultDistDir) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return { status: 400 }
  }
  const relative = normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '')
  const resolved = resolve(distDir, `.${relative === '/' ? '/index.html' : relative}`)
  if (resolved !== distDir && !resolved.startsWith(distDir + sep)) return { file: null }
  return { file: resolved }
}

export function createAppServer(distDir = defaultDistDir, relayRuntime = createBuiltInRelay()) {
  const server = createServer(async (req, res) => {
    try {
      if (await handleRelayRequest(req, res, relayRuntime)) return
      if (await handleMetricsRequest(req, res)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405)
        res.end()
        return
      }
      let url
      try {
        url = new URL(req.url ?? '/', 'http://farfield.local')
      } catch {
        res.writeHead(400)
        res.end('Bad request')
        return
      }
      const resolved = safeFile(url.pathname, distDir)
      if (resolved.status === 400) {
        res.writeHead(400)
        res.end('Bad request')
        return
      }
      const requested = resolved.file
      const file = requested && (await exists(requested)) ? requested : resolve(distDir, 'index.html')
      const servedPath = file === requested ? url.pathname : '/index.html'
      const type = TYPES[extname(file)] ?? 'application/octet-stream'
      res.writeHead(200, {
        'content-type': type,
        'cache-control': cacheControlFor(servedPath, file),
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      createReadStream(file).pipe(res)
    } catch (error) {
      console.error('Farfield request failed', error)
      if (!res.headersSent) {
        res.writeHead(500)
        res.end('Server error')
      }
    }
  })
  relayRuntime.startScheduler()
  server.on('close', () => relayRuntime.stopScheduler())
  return server
}

export function createBuiltInRelay() {
  return createRelayRuntime({
    allowedOrigin: process.env.ALLOWED_ORIGIN || '',
    load: async ({ rooms, setVapid }) => {
      setVapid(await loadPersistedVapid())
      await loadPersistedRooms(rooms)
    },
    persistRoom,
  })
}

async function exists(file) {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : ''
if (entry === import.meta.url) {
  await sql('select 1')
  const server = createAppServer()
  server.on('error', (error) => {
    console.error('Farfield server error', error)
  })
  server.listen(port, host, () => {
    console.log(`Farfield listening on http://${host}:${port}`)
  })

  const shutdown = (signal) => {
    console.log(`Farfield shutting down on ${signal}`)
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(1), 5000).unref()
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}
