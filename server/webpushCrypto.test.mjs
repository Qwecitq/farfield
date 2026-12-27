import { describe, expect, it } from 'vitest'
import { createVapidJwt, encryptPayload, generateVapidKeys } from './webpushCrypto.mjs'

function b64urlToBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const raw = atob(padded)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i)
  return out
}

describe('Web Crypto VAPID and payload encryption', () => {
  it('signs an ES256 VAPID JWT that verifies with the public key', async () => {
    const keys = await generateVapidKeys()
    const jwt = await createVapidJwt({
      audience: 'https://push.example',
      subject: 'mailto:farfield@localhost',
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      expiration: Math.floor(Date.now() / 1000) + 60,
    })
    const [header, payload, signature] = jwt.split('.')
    expect(JSON.parse(atob(header.replace(/-/g, '+').replace(/_/g, '/')))).toMatchObject({ alg: 'ES256', typ: 'JWT' })
    const publicBytes = b64urlToBytes(keys.publicKey)
    const key = await crypto.subtle.importKey('raw', publicBytes, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      b64urlToBytes(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    )
    expect(ok).toBe(true)
  })

  it('encrypts a push payload into an aes128gcm record', async () => {
    const user = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    const p256dh = new Uint8Array(await crypto.subtle.exportKey('raw', user.publicKey))
    const auth = crypto.getRandomValues(new Uint8Array(16))
    const toB64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    const record = await encryptPayload(
      {
        endpoint: 'https://push.example/sub',
        keys: { p256dh: toB64(p256dh), auth: toB64(auth) },
      },
      JSON.stringify({ title: '20-20-20 eye rest' }),
    )
    expect(record.byteLength).toBeGreaterThan(86)
    expect(record[20]).toBe(65)
  })
})
