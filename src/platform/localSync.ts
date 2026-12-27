import type { DeviceIdentity, DeviceLease } from '../core/types.ts'
import type { SyncMessage, SyncTransport } from './types.ts'

const LEASE_KEY = 'farfield.lease'
const PEERS_KEY = 'farfield.peers'
const CHANNEL = 'farfield-lease'

export class LocalSyncTransport implements SyncTransport {
  readonly kind = 'local' as const
  private channel: BroadcastChannel | null = null
  private listeners = new Set<(message: SyncMessage) => void>()

  private readonly self: DeviceIdentity

  constructor(self: DeviceIdentity) {
    this.self = self
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL)
      this.channel.onmessage = (event: MessageEvent<SyncMessage>) => {
        this.emit(event.data)
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if (event.key !== LEASE_KEY || !event.newValue) return
        try {
          const lease = JSON.parse(event.newValue) as DeviceLease
          this.emit({
            type: 'lease',
            from: this.self,
            lease,
            sentAt: Date.now(),
          })
        } catch {
          /* ignore malformed peer writes */
        }
      })
    }
  }

  async publish(message: SyncMessage): Promise<void> {
    this.channel?.postMessage(message)
    this.rememberPeer(message.from)
    if (message.lease !== undefined) {
      localStorage.setItem(LEASE_KEY, JSON.stringify(message.lease))
    }
  }

  subscribe(handler: (message: SyncMessage) => void): () => void {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  async readLease(): Promise<DeviceLease | null> {
    try {
      const raw = localStorage.getItem(LEASE_KEY)
      return raw ? (JSON.parse(raw) as DeviceLease) : null
    } catch {
      return null
    }
  }

  async writeLease(lease: DeviceLease | null): Promise<void> {
    if (!lease) localStorage.removeItem(LEASE_KEY)
    else localStorage.setItem(LEASE_KEY, JSON.stringify(lease))
    await this.publish({
      type: 'lease',
      from: this.self,
      lease,
      sentAt: Date.now(),
    })
  }

  async listPeers(): Promise<DeviceIdentity[]> {
    try {
      const raw = localStorage.getItem(PEERS_KEY)
      const peers = raw ? (JSON.parse(raw) as DeviceIdentity[]) : []
      return peers.filter((peer) => peer.deviceId !== this.self.deviceId)
    } catch {
      return []
    }
  }

  private rememberPeer(peer: DeviceIdentity): void {
    const existing = (() => {
      try {
        return JSON.parse(localStorage.getItem(PEERS_KEY) ?? '[]') as DeviceIdentity[]
      } catch {
        return [] as DeviceIdentity[]
      }
    })()
    const next = [...existing.filter((item) => item.deviceId !== peer.deviceId), peer].slice(-12)
    localStorage.setItem(PEERS_KEY, JSON.stringify(next))
  }

  private emit(message: SyncMessage): void {
    if (!message || message.from?.deviceId === this.self.deviceId) return
    this.rememberPeer(message.from)
    for (const listener of this.listeners) listener(message)
  }
}

export class MemorySyncTransport implements SyncTransport {
  readonly kind = 'local' as const
  private lease: DeviceLease | null = null
  private listeners = new Set<(message: SyncMessage) => void>()
  private peers: DeviceIdentity[] = []

  private readonly self: DeviceIdentity

  constructor(self: DeviceIdentity) {
    this.self = self
  }

  async publish(message: SyncMessage): Promise<void> {
    if (message.lease !== undefined) this.lease = message.lease
    this.peers = [...this.peers.filter((peer) => peer.deviceId !== message.from.deviceId), message.from]
    for (const listener of this.listeners) listener(message)
  }

  subscribe(handler: (message: SyncMessage) => void): () => void {
    this.listeners.add(handler)
    return () => this.listeners.delete(handler)
  }

  async readLease(): Promise<DeviceLease | null> {
    return this.lease
  }

  async writeLease(lease: DeviceLease | null): Promise<void> {
    this.lease = lease
    await this.publish({ type: 'lease', from: this.self, lease, sentAt: Date.now() })
  }

  async listPeers(): Promise<DeviceIdentity[]> {
    return this.peers.filter((peer) => peer.deviceId !== this.self.deviceId)
  }
}
