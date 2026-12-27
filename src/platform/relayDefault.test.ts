import { afterEach, describe, expect, it, vi } from 'vitest'
import { persistedRelayUrl, resolveRelayUrl } from './relaySync.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('zero-config relay default', () => {
  it('uses the app origin when no custom relay is saved and health succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        expect(String(input)).toBe('https://farfield.apps.grok.bot/health')
        return new Response(JSON.stringify({ ok: true, vapidPublicKey: 'vapid-public' }), { status: 200 })
      }),
    )
    await expect(resolveRelayUrl('', 'https://farfield.apps.grok.bot', '')).resolves.toEqual({
      relayUrl: 'https://farfield.apps.grok.bot',
      builtIn: true,
      defaultRelay: false,
      ok: true,
      vapidPublicKey: 'vapid-public',
    })
  })

  it('uses the configured Cloudflare relay when no custom URL is saved', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        expect(String(input)).toBe('https://farfield-relay.example.workers.dev/health')
        return new Response(JSON.stringify({ ok: true, vapidPublicKey: 'workers-vapid' }), { status: 200 })
      }),
    )
    await expect(
      resolveRelayUrl('', 'https://qwecitq.github.io', 'https://farfield-relay.example.workers.dev'),
    ).resolves.toEqual({
      relayUrl: 'https://farfield-relay.example.workers.dev',
      builtIn: false,
      defaultRelay: true,
      ok: true,
      vapidPublicKey: 'workers-vapid',
    })
  })

  it('keeps a saved custom relay and does not replace it with the app origin', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        expect(String(input)).toBe('https://relay.example/health')
        return new Response(JSON.stringify({ ok: true, vapidPublicKey: 'custom' }), { status: 200 })
      }),
    )
    await expect(resolveRelayUrl('https://relay.example', 'https://qwecitq.github.io', '')).resolves.toMatchObject({
      relayUrl: 'https://relay.example',
      builtIn: false,
      defaultRelay: false,
      ok: true,
    })
  })

  it('treats the app origin and configured default relay as empty when persisting a pairing choice', () => {
    expect(persistedRelayUrl('https://farfield.apps.grok.bot', 'https://farfield.apps.grok.bot', '')).toBe('')
    expect(
      persistedRelayUrl(
        'https://farfield-relay.example.workers.dev',
        'https://qwecitq.github.io',
        'https://farfield-relay.example.workers.dev',
      ),
    ).toBe('')
    expect(persistedRelayUrl('https://relay.example', 'https://qwecitq.github.io', '')).toBe('https://relay.example')
  })
})
