const encoder = new TextEncoder()

function b64urlToBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const raw = atob(padded)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i)
  return out
}

function bytesToB64url(bytes) {
  let raw = ''
  for (const byte of bytes) raw += String.fromCharCode(byte)
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function concat(...parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8)
  return new Uint8Array(bits)
}

async function importVapidPrivateKey(publicKey, privateKey) {
  const pub = b64urlToBytes(publicKey)
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToB64url(pub.slice(1, 33)),
    y: bytesToB64url(pub.slice(33, 65)),
    d: privateKey,
    ext: true,
  }
  return crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
}

export async function createVapidJwt({ audience, subject, publicKey, privateKey, expiration }) {
  const header = bytesToB64url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = bytesToB64url(
    encoder.encode(
      JSON.stringify({
        aud: audience,
        exp: expiration ?? Math.floor(Date.now() / 1000) + 12 * 60 * 60,
        sub: subject,
      }),
    ),
  )
  const unsigned = `${header}.${payload}`
  const key = await importVapidPrivateKey(publicKey, privateKey)
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned)),
  )
  return `${unsigned}.${bytesToB64url(signature)}`
}

export async function encryptPayload(subscription, payload) {
  const userPublic = b64urlToBytes(subscription.keys.p256dh)
  const auth = b64urlToBytes(subscription.keys.auth)
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const localPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey))
  const remote = await crypto.subtle.importKey('raw', userPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: remote }, local.privateKey, 256))

  const ikm = await hkdf(auth, shared, concat(encoder.encode('WebPush: info\0'), userPublic, localPublic), 32)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12)
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const padded = concat(typeof payload === 'string' ? encoder.encode(payload) : payload, new Uint8Array([2]))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, padded))
  const rs = new Uint8Array([0, 0, 16, 0])
  return concat(salt, rs, new Uint8Array([localPublic.length]), localPublic, cipher)
}

const EXACT_PUSH_HOSTS = new Set([
  'android.googleapis.com',
  'fcm.googleapis.com',
  'jmt17.google.com',
  'updates.push.services.mozilla.com',
  'updates-autopush.stage.mozaws.net',
  'updates-autopush.dev.mozaws.net',
])

const PUSH_HOST_SUFFIXES = ['notify.windows.com', 'push.apple.com']

function hostnameAllowed(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false
  if (EXACT_PUSH_HOSTS.has(host)) return true
  return PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

export function allowedPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 2048) return null
  let url
  try {
    url = new URL(endpoint)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  if (url.port && url.port !== '443') return null
  if (!hostnameAllowed(url.hostname)) return null
  return url
}

export function isAllowedPushSubscription(subscription) {
  if (!subscription || typeof subscription !== 'object') return false
  if (!allowedPushEndpoint(subscription.endpoint)) return false
  const keys = subscription.keys
  return Boolean(keys && typeof keys.p256dh === 'string' && keys.p256dh && typeof keys.auth === 'string' && keys.auth)
}

export async function sendWebPush(subscription, payload, vapid) {
  const endpoint = allowedPushEndpoint(subscription?.endpoint)
  if (!endpoint || !isAllowedPushSubscription(subscription)) {
    throw new Error('push_endpoint_rejected')
  }
  const jwt = await createVapidJwt({
    audience: `${endpoint.protocol}//${endpoint.host}`,
    subject: vapid.subject,
    publicKey: vapid.publicKey,
    privateKey: vapid.privateKey,
  })
  const body = await encryptPayload(subscription, payload)
  const response = await fetch(endpoint.href, {
    method: 'POST',
    redirect: 'error',
    headers: {
      authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '60',
      urgency: 'high',
    },
    body,
  })
  if (!response.ok) {
    throw new Error(`push_failed_${response.status}`)
  }
  return response
}

export function generateVapidKeys() {
  return crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']).then(async (pair) => {
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
    return {
      publicKey: bytesToB64url(publicKey),
      privateKey: jwk.d,
    }
  })
}
