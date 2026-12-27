import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRoomStore } from './relayCore.mjs'
import { createRelayRuntime, handleRelayRequest } from './relayHttp.mjs'
import { generateVapidKeys } from './webpushCrypto.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dataDir = join(root, 'server/.data')
const vapidPath = join(dataDir, 'vapid.json')
const port = Number(process.env.FARFIELD_RELAY_PORT || 8787)
const allowedOrigin = process.env.ALLOWED_ORIGIN || ''
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:farfield@localhost'

mkdirSync(dataDir, { recursive: true })

async function loadVapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
    }
  }
  if (existsSync(vapidPath)) return JSON.parse(readFileSync(vapidPath, 'utf8'))
  const keys = await generateVapidKeys()
  writeFileSync(vapidPath, JSON.stringify(keys, null, 2))
  return keys
}

const rooms = createRoomStore()
const runtime = createRelayRuntime({
  rooms,
  allowedOrigin,
  vapidSubject,
  load: async ({ setVapid }) => {
    setVapid(await loadVapid())
  },
})
await runtime.ensureReady()
runtime.startScheduler()

const server = createServer(async (req, res) => {
  const handled = await handleRelayRequest(req, res, runtime)
  if (!handled) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not_found' }))
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Farfield relay listening on http://127.0.0.1:${port}`)
})

export { rooms }
export const dispatchRoom = (room) => runtime.dispatchRoom(room)
