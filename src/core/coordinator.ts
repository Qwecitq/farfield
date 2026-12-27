import {
  applyClaim,
  HEARTBEAT_MS,
  shouldCancelLocalNotifications,
  snapshotLease,
} from './lease.ts'
import type { DeviceIdentity, DeviceLease, LeaseSnapshot } from './types.ts'
import type { SyncTransport } from '../platform/types.ts'

export class DeviceLeaseCoordinator {
  private lease: DeviceLease | null = null
  private lastInputAt = 0
  private peers: DeviceIdentity[] = []
  private unsubscribe: (() => void) | null = null

  readonly self: DeviceIdentity
  private readonly transport: SyncTransport

  constructor(self: DeviceIdentity, transport: SyncTransport) {
    this.self = self
    this.transport = transport
  }

  async start(): Promise<void> {
    this.lease = await this.transport.readLease()
    this.peers = await this.transport.listPeers()
    this.unsubscribe = this.transport.subscribe((message) => {
      if (message.lease !== undefined) this.lease = message.lease
      this.peers = [
        ...this.peers.filter((peer) => peer.deviceId !== message.from.deviceId),
        message.from,
      ]
    })
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  noteInput(now: number): void {
    this.lastInputAt = now
  }

  async heartbeat(now: number, manual = false): Promise<LeaseSnapshot> {
    const current = (await this.transport.readLease()) ?? this.lease
    const next = applyClaim(current, {
      device: this.self,
      now,
      lastInputAt: this.lastInputAt || now,
      manual,
    })
    this.lease = next
    if (next.holderId === this.self.deviceId) {
      await this.transport.writeLease(next)
    } else {
      await this.transport.publish({
        type: 'heartbeat',
        from: this.self,
        lease: next,
        sentAt: now,
      })
    }
    this.peers = await this.transport.listPeers()
    return this.snapshot(now)
  }

  async takeControl(now: number): Promise<LeaseSnapshot> {
    this.lastInputAt = now
    return this.heartbeat(now, true)
  }

  snapshot(now: number): LeaseSnapshot {
    return snapshotLease(this.self, this.lease, this.peers, now)
  }

  shouldCancelNotifications(now: number): boolean {
    return shouldCancelLocalNotifications(this.snapshot(now))
  }

  heartbeatIntervalMs(): number {
    return HEARTBEAT_MS
  }
}
