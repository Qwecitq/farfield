export interface ParsedPairing {
  roomId: string
  token: string
  relay?: string
}

export type PairingJoinResult =
  | { ok: true; roomId: string; token: string; relay: string }
  | { ok: false; error: string }

export function parsePairingInput(value: string): ParsedPairing | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    const roomId = url.searchParams.get('pair')
    const token = url.searchParams.get('token')
    const relay = url.searchParams.get('relay') ?? undefined
    if (roomId && token) return { roomId, token, relay }
  } catch {
    /* not a URL */
  }
  const separator = trimmed.indexOf(':')
  if (separator <= 0 || separator === trimmed.length - 1) return null
  const roomId = trimmed.slice(0, separator)
  const token = trimmed.slice(separator + 1)
  if (roomId && token) return { roomId, token }
  return null
}

export function resolvePairingJoin(input: string, savedRelayUrl: string): PairingJoinResult {
  const parsed = parsePairingInput(input)
  if (!parsed) {
    return { ok: false, error: 'Enter a pairing link or a room:token code.' }
  }
  const relay = (parsed.relay || savedRelayUrl).trim()
  if (!relay) {
    return {
      ok: false,
      error: 'Save a Relay URL, or paste a full pairing link that includes relay=, before joining with room:token.',
    }
  }
  if (!relayOrigin(relay)) {
    return { ok: false, error: 'The relay address must be an http or https URL.' }
  }
  return { ok: true, roomId: parsed.roomId, token: parsed.token, relay }
}

export function relayOrigin(relay: string): string | null {
  try {
    const url = new URL(relay)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.origin
  } catch {
    return null
  }
}

export type PendingPairing =
  | { status: 'confirm'; roomId: string; token: string; relay: string; origin: string }
  | { status: 'invalid'; error: string }

export function pendingPairingFromSearch(search: string, savedRelayUrl: string): PendingPairing | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const roomId = params.get('pair')
  const token = params.get('token')
  if (!roomId && !token && !params.get('relay')) return null
  if (!roomId || !token) {
    return { status: 'invalid', error: 'This pairing link is missing a room or token.' }
  }
  const resolved = resolvePairingJoin(
    `https://farfield.invalid/?pair=${encodeURIComponent(roomId)}&token=${encodeURIComponent(token)}${
      params.get('relay') ? `&relay=${encodeURIComponent(params.get('relay') ?? '')}` : ''
    }`,
    savedRelayUrl,
  )
  if (!resolved.ok) return { status: 'invalid', error: resolved.error }
  const origin = relayOrigin(resolved.relay)
  if (!origin) return { status: 'invalid', error: 'The relay address must be an http or https URL.' }
  return {
    status: 'confirm',
    roomId: resolved.roomId,
    token: resolved.token,
    relay: resolved.relay,
    origin,
  }
}

export function clearPairingSearch(search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  params.delete('pair')
  params.delete('token')
  params.delete('relay')
  const next = params.toString()
  return next ? `?${next}` : ''
}
