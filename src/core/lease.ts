import type { DeviceIdentity, DeviceLease, LeaseSnapshot, PlatformKind } from './types.ts'

export const LEASE_TTL_MS = 15_000
export const HEARTBEAT_MS = 5_000
export const INPUT_PRIORITY_MS = 20_000
export const MANUAL_OVERRIDE_MS = 30 * 60_000

export interface LeaseClaim {
  device: DeviceIdentity
  now: number
  lastInputAt: number
  manual?: boolean
}

export function isDesktopPlatform(platform: PlatformKind): boolean {
  return platform === 'windows' || platform === 'macos' || platform === 'linux' || platform === 'web'
}

export function isLeaseExpired(lease: DeviceLease | null, now: number): boolean {
  return !lease || lease.expiresAt <= now
}

export function createLease(claim: LeaseClaim, epoch: number): DeviceLease {
  return {
    holderId: claim.device.deviceId,
    holderName: claim.device.name,
    holderPlatform: claim.device.platform,
    expiresAt: claim.now + LEASE_TTL_MS,
    lastInputAt: claim.lastInputAt,
    manualOverrideUntil: claim.manual ? claim.now + MANUAL_OVERRIDE_MS : null,
    epoch,
    updatedAt: claim.now,
  }
}

export function renewLease(lease: DeviceLease, claim: LeaseClaim): DeviceLease {
  return {
    ...lease,
    holderId: claim.device.deviceId,
    holderName: claim.device.name,
    holderPlatform: claim.device.platform,
    expiresAt: claim.now + LEASE_TTL_MS,
    lastInputAt: Math.max(lease.lastInputAt, claim.lastInputAt),
    manualOverrideUntil:
      claim.manual ? claim.now + MANUAL_OVERRIDE_MS : lease.manualOverrideUntil,
    updatedAt: claim.now,
  }
}

function inputIsFresh(lastInputAt: number, now: number): boolean {
  return now - lastInputAt <= INPUT_PRIORITY_MS
}

export function shouldTakeLease(
  current: DeviceLease | null,
  claim: LeaseClaim,
): boolean {
  if (claim.manual) return true
  if (isLeaseExpired(current, claim.now) || !current) return true
  if (current.holderId === claim.device.deviceId) return true

  const holderOverrideActive =
    current.manualOverrideUntil != null && current.manualOverrideUntil > claim.now
  if (holderOverrideActive) return false

  const claimantFresh = inputIsFresh(claim.lastInputAt, claim.now)
  const holderFresh = inputIsFresh(current.lastInputAt, claim.now)

  if (claimantFresh && !holderFresh) return true
  if (!claimantFresh && holderFresh) return false

  const claimantDesktop = isDesktopPlatform(claim.device.platform)
  const holderDesktop = isDesktopPlatform(current.holderPlatform)
  if (claimantFresh && holderFresh && claimantDesktop && !holderDesktop) return true

  return false
}

export function applyClaim(current: DeviceLease | null, claim: LeaseClaim): DeviceLease {
  if (!current || isLeaseExpired(current, claim.now)) {
    return createLease(claim, (current?.epoch ?? 0) + 1)
  }
  if (current.holderId === claim.device.deviceId) {
    return renewLease(current, claim)
  }
  if (shouldTakeLease(current, claim)) {
    return createLease(claim, current.epoch + 1)
  }
  return current
}

export function snapshotLease(
  self: DeviceIdentity,
  lease: DeviceLease | null,
  peers: DeviceIdentity[],
  now: number,
): LeaseSnapshot {
  const active = lease && !isLeaseExpired(lease, now) ? lease : null
  const role = !active ? 'unclaimed' : active.holderId === self.deviceId ? 'primary' : 'follower'
  return {
    self,
    lease: active,
    role,
    peers,
    shouldAlert: role !== 'follower',
  }
}

export function shouldCancelLocalNotifications(snapshot: LeaseSnapshot): boolean {
  return snapshot.role === 'follower'
}
