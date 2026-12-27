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
  return { ok: true, roomId: parsed.roomId, token: parsed.token, relay }
}
