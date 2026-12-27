import { describe, expect, it } from 'vitest'
import { allowedPushEndpoint, createVapidJwt, encryptPayload, generateVapidKeys, sendWebPush } from './webpushCrypto.mjs'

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

describe('push endpoint allowlist', () => {
  it('accepts known browser push services and rejects other destinations', () => {
    expect(allowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')?.hostname).toBe('fcm.googleapis.com')
    expect(allowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')?.hostname).toBe(
      'updates.push.services.mozilla.com',
    )
    expect(allowedPushEndpoint('https://web.push.apple.com/abc')?.hostname).toBe('web.push.apple.com')
    expect(allowedPushEndpoint('https://wns2-am3p.notify.windows.com/w/?token=abc')?.hostname).toBe(
      'wns2-am3p.notify.windows.com',
    )

    expect(allowedPushEndpoint('https://push.example/sub')).toBeNull()
    expect(allowedPushEndpoint('https://127.0.0.1/latest/meta-data')).toBeNull()
    expect(allowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBeNull()
    expect(allowedPushEndpoint('https://fcm.googleapis.com.evil.example/fcm/send/abc')).toBeNull()
    expect(allowedPushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/abc')).toBeNull()
    expect(allowedPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc')).toBeNull()
  })

  it('does not fetch a subscription endpoint outside the allowlist', async () => {
    const originalFetch = globalThis.fetch
    let called = false
    globalThis.fetch = async () => {
      called = true
      return new Response(null, { status: 201 })
    }
    try {
      await expect(
        sendWebPush(
          {
            endpoint: 'https://127.0.0.1/internal',
            keys: { p256dh: 'abc', auth: 'def' },
          },
          'payload',
          { subject: 'mailto:farfield@localhost', publicKey: 'pub', privateKey: 'priv' },
        ),
      ).rejects.toThrow(/push_endpoint_rejected/)
      expect(called).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
