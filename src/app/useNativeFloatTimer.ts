import { useCallback, useEffect, useRef, useState } from 'react'
import { nativeFloatTimerBridge, type FloatTimerSnapshot } from '../platform/shieldBridge.ts'

// The floating window has no independent timer or room client. It receives only
// bounded snapshots from the main renderer, even while another view is shown.
export function useNativeFloatTimer(snapshot: FloatTimerSnapshot, onAction?: (phase: FloatTimerSnapshot['phase'], token: string) => void) {
  const bridge = nativeFloatTimerBridge()
  const latest = useRef(snapshot)
  latest.current = snapshot
  const latestAction = useRef(onAction)
  latestAction.current = onAction
  const generation = useRef(0)
  const opening = useRef(false)
  const open = useRef(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!bridge) return
    const close = () => {
      generation.current++
      opening.current = false
      open.current = false
    }
    let unsubscribe: (() => void) | undefined
    try { unsubscribe = bridge.onFloatTimerClosed(close) } catch { close() }
    let unsubscribeAction: (() => void) | undefined
    try {
      unsubscribeAction = bridge.onFloatTimerAction?.((phase, token) => {
        if (open.current && !latest.current.uncertain && latest.current.phase === phase &&
            latest.current.actionToken === token) latestAction.current?.(phase, token)
      })
    } catch { /* optional bridge unavailable; the timer remains display-only */ }
    let inFlight = false
    const timer = window.setInterval(() => {
      if (!open.current || inFlight) return
      const epoch = generation.current
      inFlight = true
      // No unbounded queue if the native process is busy.
      void Promise.resolve().then(() => bridge.updateFloatTimer(latest.current)).then(ok => {
        if (!ok && generation.current === epoch) { close(); setError('Float timer closed or unavailable.') }
      }).catch(() => {
        if (generation.current === epoch) { close(); setError('Float timer connection unavailable.') }
      }).finally(() => { inFlight = false })
    }, 500)
    return () => { close(); unsubscribe?.(); unsubscribeAction?.(); window.clearInterval(timer) }
  }, [bridge])
  const show = useCallback(async () => {
    if (!bridge || opening.current) return
    setError('')
    const epoch = ++generation.current
    opening.current = true
    try {
      const ok = await bridge.showFloatTimer(latest.current)
      if (generation.current === epoch) {
        open.current = ok
        if (!ok) setError('Could not open the float timer.')
      }
    } catch {
      if (generation.current === epoch) setError('Could not open the float timer.')
    } finally {
      if (generation.current === epoch) opening.current = false
    }
  }, [bridge])
  return { supported: !!bridge, show, error }
}
