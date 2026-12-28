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
  failureReason = ''
  private readonly pendingAlertOperations = new Map<string, string>()

  constructor(auth: RelayAuth, fetcher = fetch, clock = () => Date.now()) {
    // WebKit requires the native Window.fetch receiver, even when passed as
    // a callback. Binding also keeps test transports independent of this class.
    this.fetcher = fetcher.bind(globalThis)
    this.clock = clock
    this.url = auth.relayUrl.replace(/\/$/, '') + '/v1/timer'
    this.headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${auth.roomToken}`,
      'x-room-id': auth.roomId,
    }
  }

  private async request(body?: unknown, signal?: AbortSignal): Promise<TimerResult> {
    if (signal?.aborted) return {status:"unavailable"}
    this.failureReason = ''
    const started = this.clock()
    const abort = new AbortController()
    const cancel = () => abort.abort()
    signal?.addEventListener("abort", cancel, {once:true})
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
        this.failureReason = 'HTTP '+response.status+' (not a JSON timer response)'
        if (body === undefined && (response.status === 404 || response.headers.get('content-type')?.includes('text/html'))) return { status: 'unsupported' }
        return { status: 'rejected' }
      }
      if (response.status === 404 && (result as { error?: string })?.error === 'not_found') { this.failureReason = 'Timer endpoint not found (HTTP 404)'; return { status: 'unsupported' } }
      if ((!response.ok && response.status !== 409) || !isEnvelope(result)) { this.failureReason = response.ok ? 'Invalid timer response format' : 'HTTP '+response.status; return { status: 'rejected' } }
      return {
        status: response.status === 409 ? 'conflict' : 'ok',
        observation: { envelope: result, offsetMs: Math.round((started + finished) / 2 - result.serverNow) },
      }
    } catch {
      this.failureReason = abort.signal.aborted ? 'Request timed out or was cancelled' : 'Network connection failed'
      return { status: 'unavailable' }
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener("abort", cancel)
    }
  }

  read(): Promise<TimerResult> { return this.request() }

  // Registration can succeed before the timer route is reachable, e.g. during
  // a relay version transition or a brief network interruption. Recheck only
  // reads on the same authenticated room; never replace a successful snapshot.
  async readInitial(signal?: AbortSignal): Promise<TimerResult> {
    let result = await this.request(undefined, signal)
    for (const delay of [350, 900]) {
      if (result.status === 'ok' || result.status === 'conflict') break
      if (signal?.aborted) break
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve() }
        const timer = setTimeout(finish, delay)
        signal?.addEventListener('abort', finish, { once: true })
      })
      if (signal?.aborted) break
      result = await this.request(undefined, signal)
    }
    return result
  }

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

  write(baseRevision: number, session: SessionState, capturedAt: number, signal?: AbortSignal): Promise<TimerResult> {
    // No per-second writes. Only an actual explicit timer decision sends a
    // state update. The associated horizon replaces stale scheduled pushes.
    const operationId = crypto.randomUUID()
    return this.request({
      baseRevision, operationId, capturedAt,
      session: sharedSession(session),
      alerts: generateHorizon(session, { now: capturedAt }).alerts,
    }, signal)
  }
}
