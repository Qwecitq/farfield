import type { DeviceIdentity, DeviceLease } from '../core/types.ts'
import type { SyncMessage, SyncTransport } from './types.ts'
import { LocalSyncTransport } from './localSync.ts'

export interface RelayAuth {
  relayUrl: string
  roomId: string
  roomToken: string
}

function roomHeaders(auth: RelayAuth): HeadersInit {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${auth.roomToken}`,
    'x-room-id': auth.roomId,
    'x-room-token': auth.roomToken,
  }
}

function roomQuery(auth: RelayAuth): string {
  return `roomId=${encodeURIComponent(auth.roomId)}`
}

export class RelaySyncTransport implements SyncTransport {
  readonly kind = 'remote' as const
  private local: LocalSyncTransport
  private listeners = new Set<(message: SyncMessage) => void>()
  private readonly self: DeviceIdentity
  private readonly auth: RelayAuth
  private readonly fetcher: typeof fetch
  private readonly clock: () => number
  private authoritative = false

  constructor(self: DeviceIdentity, auth: RelayAuth, fetcher = fetch, clock = () => Date.now()) {
    // WebKit requires the native Window.fetch receiver, even when passed as
    // a callback. Binding also keeps test transports independent of this class.
    this.fetcher = fetcher.bind(globalThis)
    this.clock = clock
    this.self = self
    this.auth = auth
    this.local = new LocalSyncTransport(self, auth.roomId)
    this.local.subscribe((message) => this.emit(message))
  }

  dispose(): void {
    this.local.dispose()
    this.listeners.clear()
  }

  async publish(message: SyncMessage): Promise<void> {
    await this.local.publish(message)
    await this.post('/v1/heartbeat', { ...message, roomId: this.auth.roomId, token: this.auth.roomToken })
  }

  subscribe(handler: (message: SyncMessage) => void): () => void {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  private localLease(lease: DeviceLease | null, serverNow: number, started: number): DeviceLease | null {
    if (!lease) return null
    const offset = Math.round((started + this.clock()) / 2 - serverNow)
    return { ...lease, expiresAt: lease.expiresAt + offset, updatedAt: lease.updatedAt + offset,
      lastInputAt: lease.lastInputAt + offset, manualOverrideUntil: lease.manualOverrideUntil === null ? null : lease.manualOverrideUntil + offset }
  }

  async claimLease(now: number, lastInputAt: number, manual: boolean): Promise<DeviceLease | null | undefined> {
    const started = this.clock()
    try {
      const response = await this.fetcher(`${this.auth.relayUrl}/v1/lease`, {
        method: 'POST', headers: roomHeaders(this.auth),
        body: JSON.stringify({ device: this.self, claim: { inputAgeMs: Math.min(86_400_000, Math.max(0, now - lastInputAt)), manual } }),
        cache: 'no-store',
      })
      if (!response.ok) return null
      const body = await response.json() as { lease: DeviceLease | null; serverNow?: number; leaseProtocol?: number }
      // Legacy relay has no claim protocol; keep existing behavior only there.
      if (body.leaseProtocol !== 1 || !Number.isFinite(body.serverNow)) return this.authoritative ? null : undefined
      this.authoritative = true
      const lease = this.localLease(body.lease, body.serverNow!, started)
      await this.local.writeLease(lease)
      return lease
    } catch {
      return null
    }
  }

  async readLease(): Promise<DeviceLease | null> {
    const started = this.clock()
    try {
      const response = await this.fetcher(`${this.auth.relayUrl}/v1/lease?${roomQuery(this.auth)}`, {
        headers: roomHeaders(this.auth),
        cache: 'no-store',
      })
      if (response.ok) {
        const body = (await response.json()) as { lease: DeviceLease | null; serverNow?: number; leaseProtocol?: number }
        if (body.leaseProtocol === 1 && Number.isFinite(body.serverNow)) {
          this.authoritative = true
          return this.localLease(body.lease, body.serverNow!, started)
        }
        return body.lease
      }
    } catch {
      /* relay offline: fall back to local multi-tab lease */
    }
    return this.authoritative ? null : this.local.readLease()
  }

  async writeLease(lease: DeviceLease | null): Promise<void> {
    await this.local.writeLease(lease)
    await this.post('/v1/lease', {
      device: this.self,
      lease,
      roomId: this.auth.roomId,
      token: this.auth.roomToken,
    })
  }

  async listPeers(): Promise<DeviceIdentity[]> {
    try {
      const response = await this.fetcher(`${this.auth.relayUrl}/v1/peers?${roomQuery(this.auth)}`, {
        headers: roomHeaders(this.auth),
        cache: 'no-store',
      })
      if (response.ok) {
        const body = (await response.json()) as { peers: DeviceIdentity[] }
        return body.peers.filter((peer) => peer.deviceId !== this.self.deviceId)
      }
    } catch {
      /* ignore */
    }
    return this.local.listPeers()
  }

  private async post(path: string, body: unknown): Promise<void> {
    try {
      await this.fetcher(`${this.auth.relayUrl}${path}`, {
        method: 'POST',
        headers: roomHeaders(this.auth),
        body: JSON.stringify(body),
      })
    } catch {
      /* local-only mode remains valid */
    }
  }

  private emit(message: SyncMessage): void {
    for (const listener of this.listeners) listener(message)
  }
}

export function builtInRelayUrl(origin = typeof window === 'undefined' ? '' : window.location.origin): string {
  return origin.replace(/\/$/, '')
}

export function configuredDefaultRelayUrl(
  value = typeof import.meta === 'undefined' ? '' : (import.meta.env.VITE_DEFAULT_RELAY_URL ?? ''),
): string {
  return value.trim().replace(/\/$/, '')
}

export function persistedRelayUrl(
  relayUrl: string,
  origin = typeof window === 'undefined' ? '' : window.location.origin,
  defaultRelayUrl = configuredDefaultRelayUrl(),
): string {
  const trimmed = relayUrl.trim().replace(/\/$/, '')
  if (!trimmed) return ''
  if (origin && trimmed === builtInRelayUrl(origin)) return ''
  if (defaultRelayUrl && trimmed === defaultRelayUrl) return ''
  return trimmed
}

export async function resolveRelayUrl(
  savedRelayUrl: string,
  origin = typeof window === 'undefined' ? '' : window.location.origin,
  defaultRelayUrl = configuredDefaultRelayUrl(),
  signal?: AbortSignal,
): Promise<{
  relayUrl: string
  builtIn: boolean
  defaultRelay: boolean
  ok: boolean
  vapidPublicKey: string | null
  timerSync?: 1
}> {
  const saved = savedRelayUrl.trim()
  if (saved) {
    const health = await fetchRelayHealth(saved, signal)
    return {
      relayUrl: saved.replace(/\/$/, ''),
      builtIn: false,
      defaultRelay: false,
      ok: health.ok,
      vapidPublicKey: health.vapidPublicKey,
      ...(health.timerSync === 1 ? {timerSync:1 as const} : {}),
    }
  }
  const preset = defaultRelayUrl.trim().replace(/\/$/, '')
  if (preset) {
    const health = await fetchRelayHealth(preset, signal)
    return {
      relayUrl: preset,
      builtIn: false,
      defaultRelay: true,
      ok: health.ok,
      vapidPublicKey: health.vapidPublicKey,
      ...(health.timerSync === 1 ? {timerSync:1 as const} : {}),
    }
  }
  const builtIn = builtInRelayUrl(origin)
  if (!builtIn) return { relayUrl: '', builtIn: false, defaultRelay: false, ok: false, vapidPublicKey: null }
  const health = await fetchRelayHealth(builtIn, signal)
  if (!health.ok) return { relayUrl: '', builtIn: false, defaultRelay: false, ok: false, vapidPublicKey: null }
  return { relayUrl: builtIn, builtIn: true, defaultRelay: false, ok: true, vapidPublicKey: health.vapidPublicKey, ...(health.timerSync === 1 ? {timerSync:1 as const} : {}) }
}

function boundedRelayRequest(signal?:AbortSignal) {
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  if(signal?.aborted) cancel()
  signal?.addEventListener('abort',cancel,{once:true})
  const timeout=setTimeout(cancel,7000)
  return {signal:controller.signal,finish:()=>{clearTimeout(timeout);signal?.removeEventListener('abort',cancel)}}
}
export async function fetchRelayHealth(relayUrl: string, signal?:AbortSignal): Promise<{
  ok: boolean
  vapidPublicKey: string | null
  timerSync?: 1
}> {
  if (!relayUrl) return { ok: false, vapidPublicKey: null }
  const request=boundedRelayRequest(signal)
  try {
    const response = await fetch(`${relayUrl.replace(/\/$/, '')}/health`, { cache: 'no-store', signal:request.signal })
    if (!response.ok) return { ok: false, vapidPublicKey: null }
    const body = (await response.json()) as { vapidPublicKey?: string; timerSync?: number }
    return { ok: true, vapidPublicKey: body.vapidPublicKey ?? null, ...(body.timerSync === 1 ? {timerSync:1 as const} : {}) }
  } catch {
    return { ok: false, vapidPublicKey: null }
  } finally { request.finish() }
}

export async function registerRoom(auth: RelayAuth, signal?:AbortSignal): Promise<boolean> {
  const request=boundedRelayRequest(signal)
  try {
    const response = await fetch(`${auth.relayUrl.replace(/\/$/, '')}/v1/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId: auth.roomId, token: auth.roomToken }),
      signal:request.signal,
    })
    return response.ok
  } catch {
    return false
  } finally { request.finish() }
}

export async function subscribeWebPush(
  auth: RelayAuth,
  device: DeviceIdentity,
  vapidPublicKey: string,
): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null
  const registration = await navigator.serviceWorker.ready
  const existing = await registration.pushManager.getSubscription()
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    }))
  await fetch(`${auth.relayUrl.replace(/\/$/, '')}/v1/subscribe`, {
    method: 'POST',
    headers: roomHeaders(auth),
    body: JSON.stringify({ device, subscription, roomId: auth.roomId, token: auth.roomToken }),
  })
  return subscription
}

export async function uploadHorizon(
  auth: RelayAuth,
  device: DeviceIdentity,
  alerts: { id: string; fireAt: number; kind: string; title: string; body: string }[],
  timerRevision?: number,
): Promise<void> {
  try {
    await fetch(`${auth.relayUrl.replace(/\/$/, '')}/v1/horizon`, {
      method: 'POST',
      headers: roomHeaders(auth),
      body: JSON.stringify({ device, alerts, timerRevision, roomId: auth.roomId, token: auth.roomToken }),
    })
  } catch {
    /* local scheduler still runs */
  }
}

function urlBase64ToUint8Array(base64String: string): BufferSource {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const output = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i)
  return output.buffer
}
