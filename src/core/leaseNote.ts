export const LEASE_HELD_NOTE = 'Another device holds the active lease.'

export function statusNoteForLeaseRole(
  current: string | null,
  role: 'primary' | 'follower' | 'unclaimed' | null | undefined,
): string | null {
  if (role === 'follower') return LEASE_HELD_NOTE
  if (current === LEASE_HELD_NOTE) return null
  return current
}
