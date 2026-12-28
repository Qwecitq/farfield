import { generateHorizon } from '../core/horizon.ts'
import { sharedSession, type TimerEnvelope, type TimerObservation } from '../core/roomTimer.ts'
import type { BreakKind, SessionState } from '../core/types.ts'
import type { RelayAuth } from './relaySync.ts'

export type TimerResult =
  | { status: 'ok' | 'conflict'; observation: TimerObservation }
  | { status: 'unsupported' | 'unavailable' | 'rejected' }

function isEnvelope(value: unknown): value is TimerEnvelope {
  if (!value || typeof value !== 'object') return false
  const e = value as TimerEnvelope
  return e.protocol === 1 && Number.isFinite(e.serverNow) &&
    (e.timer === null || (!!e.timer && Number.isSafeInteger(e.timer.revision) && e.timer.revision > 0 &&
      Number.isFinite(e.timer.updatedAt) && !!e.timer.session?.clock && !!e.timer.session?.profile))
}

export class RoomTimerClient {
  private readonly url: string
  private readonly headers: HeadersInit
  private readonly fetcher: typeof fetch
  private readonly clock: () => number
  private readonly pendingAlertOperations = new Map<string, string>()

  constructor(auth: RelayAuth, fetcher = fetch, clock = () => Date.now()) {
    this.fetcher = fetcher
    this.clock = clock
    this.url = auth.relayUrl.replace(/\/$/, '') + '/v1/timer'
    this.headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${auth.roomToken}`,
      'x-room-id': auth.roomId,
    }
  }

  private async request(body?: unknown): Promise<TimerResult> {
    const started = this.clock()
    const abort = new AbortController()
    const timeout = setTimeout(() => abort.abort(), 7000)
    try {
      const response = await this.fetcher(this.url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: this.headers, cache: 'no-store', signal: abort.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const finished = this.clock()
      let result: unknown
      try { result = await response.json() } catch {
        if (body === undefined && (response.status === 404 || response.headers.get('content-type')?.includes('text/html'))) return { status: 'unsupported' }
        return { status: 'rejected' }
      }
      if (response.status === 404 && (result as { error?: string })?.error === 'not_found') return { status: 'unsupported' }
      if ((!response.ok && response.status !== 409) || !isEnvelope(result)) return { status: 'rejected' }
      return {
        status: response.status === 409 ? 'conflict' : 'ok',
        observation: { envelope: result, offsetMs: Math.round((started + finished) / 2 - result.serverNow) },
      }
    } catch {
      return { status: 'unavailable' }
    } finally {
      clearTimeout(timeout)
    }
  }

  read(): Promise<TimerResult> { return this.request() }

  async claimAlert(input: { timerRevision: number; deviceId: string; sessionId: string; kind: BreakKind; cue: 'start' | 'return'; eventAt: number }): Promise<boolean | null> {
    // Retain the operation ID across transient retry cycles in this client only.
    // Other tabs generate independent IDs even if they share a device ID.
    const key = JSON.stringify(input)
    const operationId = this.pendingAlertOperations.get(key) ?? crypto.randomUUID()
    this.pendingAlertOperations.set(key, operationId)
    if (this.pendingAlertOperations.size > 32) this.pendingAlertOperations.delete(this.pendingAlertOperations.keys().next().value!)
    const body = JSON.stringify({ ...input, operationId })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const abort = new AbortController()
      const timeout = setTimeout(() => abort.abort(), 3000)
      try {
        const response = await this.fetcher(this.url + '-alert', {
          method: 'POST', headers: this.headers, cache: 'no-store', signal: abort.signal, body,
        })
        if (response.status < 500) {
          const claimed = response.ok && (await response.json()).claimed === true
          this.pendingAlertOperations.delete(key)
          return claimed
        }
      } catch {
        // A response may have been lost. Reusing the same operation ID
        // prevents two clients from being granted the same alert.
      } finally {
        clearTimeout(timeout)
      }
    }
    return null
  }

  write(baseRevision: number, session: SessionState, capturedAt: number): Promise<TimerResult> {
    // No per-second writes. Only an actual explicit timer decision sends a
    // state update. The associated horizon replaces stale scheduled pushes.
    const operationId = crypto.randomUUID()
    return this.request({
      baseRevision, operationId, capturedAt,
      session: sharedSession(session),
      alerts: generateHorizon(session, { now: capturedAt }).alerts,
    })
  }
}
