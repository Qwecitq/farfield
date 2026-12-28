import { useCallback, useEffect, useRef, useState } from 'react'
import { boundedShieldDuration, isShieldOverrideKey, type ShieldPhase } from '../core/breakShield.ts'
import { isTopLevelWindow, nativeShieldBridge, sendShieldRequest } from '../platform/shieldBridge.ts'

const OVERRIDE_KEY = 'farfield.break-shield.override.v1'
const ARMED_KEY = 'farfield.break-shield.armed.v1'
const GENERATION_KEY = 'farfield.break-shield.generation.v1'
const NATIVE_LEDGER_LIMIT = 10_000
// Electron's localStorage belongs to its isolated desktop profile. Persist
// native retirement across process restarts; regular web tabs stay session-local.
function shieldStorage(): Storage { return nativeShieldBridge() ? localStorage : sessionStorage }
function readOverride(): string | null {
  try { return shieldStorage().getItem(OVERRIDE_KEY) } catch { return null }
}
function readSeen(): Set<string> {
  try {
    const value = shieldStorage().getItem(ARMED_KEY)
    if (!value) return new Set()
    try {
      const values: unknown = JSON.parse(value)
      return new Set(Array.isArray(values) ? values.filter((x): x is string => typeof x === 'string' && x.length <= 256).slice(nativeShieldBridge() ? 0 : -64, nativeShieldBridge() ? NATIVE_LEDGER_LIMIT : undefined) : [])
    } catch { return new Set([value]) }
  } catch { return new Set() }
}
function allocateNativeGeneration(key: string, seen: Set<string>): number | null {
  // Persist both seen break identities and a monotonic local generation before
  // requesting a native overlay. If persistence fails, the desktop display remains fail-open.
  try {
    if (!key || key.length > 256) return null
    const native = Boolean(nativeShieldBridge())
    if (native && seen.size > NATIVE_LEDGER_LIMIT) return null // fail open, never evict native retired IDs
    shieldStorage().setItem(ARMED_KEY, JSON.stringify(native ? [...seen] : [...seen].slice(-64)))
    const raw = shieldStorage().getItem(GENERATION_KEY)
    const previous = raw == null ? 0 : Number(raw)
    if (!Number.isSafeInteger(previous) || previous < 0 || previous >= Number.MAX_SAFE_INTEGER) return null
    const next = previous + 1
    shieldStorage().setItem(GENERATION_KEY, String(next))
    return next
  } catch { return null }
}
function saveOverride(key: string): void {
  try { shieldStorage().setItem(OVERRIDE_KEY, key) } catch { /* local memory remains authoritative */ }
}
interface Gate { key: string; deadline: number; released: boolean; generation: number | null }
function releaseNative(key: string | null, generation: number | null): void {
  // Name the retired instance even if no active heartbeat arrived yet.
  sendShieldRequest(key && generation !== null ? { active: false, breakId: key, generation } : { active: false })
}

// This component is an optional local display overlay, never a timer mutation.
// A monotonic deadline and a native short watchdog make time/relay failures
// release rather than extend the shield.
export function useBreakShield(input: {
  enabled: boolean; eligible: boolean; breakKey: string | null
  phase: ShieldPhase | null; remainingMs: number; contextTrusted: boolean; nonBreakObserved: boolean
}) {
  const { enabled, eligible, breakKey, phase, remainingMs } = input
  const native = Boolean(nativeShieldBridge())
  const [nativeMayArm, setNativeMayArm] = useState(() => !native || (input.contextTrusted && input.nonBreakObserved))
  const previouslyEnabled = useRef(enabled)
  useEffect(() => {
    const explicitReenable = enabled && !previouslyEnabled.current
    previouslyEnabled.current = enabled
    if (!native) return
    if (!input.contextTrusted) setNativeMayArm(false)
    else if (input.nonBreakObserved || explicitReenable) setNativeMayArm(true)
  }, [native, enabled, input.contextTrusted, input.nonBreakObserved])
  const [gate, setGate] = useState<Gate | null>(null)
  const [overrideKey, setOverrideKey] = useState<string | null>(readOverride)
  const [seen] = useState(readSeen)
  const releasedImmediately = useRef<string | null>(null)
  const latest = useRef(input)
  latest.current = input
  const gateRef = useRef(gate)
  gateRef.current = gate
  const shortest = useRef<{ key: string; deadline: number } | null>(null)
  if (gate && gate.key === breakKey) {
    // Never extend a displayed/issued deadline after a clock correction.
    const candidate = Math.min(gate.deadline, performance.now() + Math.max(0, remainingMs))
    if (shortest.current?.key !== gate.key) shortest.current = { key: gate.key, deadline: candidate }
    else shortest.current.deadline = Math.min(shortest.current.deadline, candidate)
  }
  const currentOverride = overrideKey === breakKey
  const previouslySeen = !!breakKey && seen.has(breakKey) && gate?.key !== breakKey
  const allowed = isTopLevelWindow() && nativeMayArm && (!native || input.contextTrusted) && enabled && eligible && !!breakKey && !!phase && !currentOverride && !previouslySeen && remainingMs > 0
  // A lost/paused/disabled existing break is fail-open for that episode.
  useEffect(() => {
    if (!breakKey) return
    if (!allowed) {
      if (gate?.key === breakKey && !gate.released) setGate({ ...gate, released: true })
      return
    }
    if (gate?.key !== breakKey) {
      const duration = boundedShieldDuration(phase!, remainingMs)
      if (duration > 0 && !seen.has(breakKey)) {
        // Re-entering an old or reloaded episode cannot lock this display.
        seen.add(breakKey)
        const generation = allocateNativeGeneration(breakKey, seen)
        setGate({ key: breakKey, deadline: performance.now() + duration, released: false, generation })
      }
    }
  }, [allowed, breakKey, phase, remainingMs, gate, seen])

  const shieldRemaining = gate?.key === breakKey && !gate.released
    ? Math.max(0, Math.min(remainingMs, (shortest.current?.deadline ?? gate.deadline) - performance.now())) : 0
  const active = allowed && shieldRemaining > 0 && (!native || gate?.generation !== null)

  const override = useCallback(() => {
    const key = latest.current.breakKey
    if (key) {
      releasedImmediately.current = key
      saveOverride(key)
      setOverrideKey(key)
      setGate(prev => prev?.key === key ? { ...prev, released: true } : prev)
    }
    // No relay call, no pause/reset/complete/snooze; only release this display.
    const current = gateRef.current
    releaseNative(current?.key ?? null, current?.generation ?? null)
  }, [])

  useEffect(() => {
    const bridge = nativeShieldBridge()
    try { return bridge?.onShieldOverride(override) } catch { return undefined }
  }, [override])

  useEffect(() => {
    if (!active || !phase || !breakKey) return
    const generation = gateRef.current?.generation ?? null
    const release = () => releaseNative(breakKey, generation)
    const heartbeat = () => {
      const s = latest.current; const g = gateRef.current
      if (releasedImmediately.current === breakKey || !s.enabled || !s.eligible || !s.contextTrusted || s.breakKey !== breakKey || !g || g.released || g.key !== breakKey || s.phase !== phase) {
        release(); return
      }
      const durationMs = boundedShieldDuration(phase, Math.min(s.remainingMs, (shortest.current?.key === breakKey ? shortest.current.deadline : g.deadline) - performance.now()))
      if (durationMs > 0 && g.generation !== null) sendShieldRequest({ active: true, phase, durationMs, breakId: breakKey, generation: g.generation })
      else release()
    }
    heartbeat()
    const interval = window.setInterval(heartbeat, 1000)
    return () => { window.clearInterval(interval); release() }
  }, [active, phase, breakKey])

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (!isShieldOverrideKey(event)) return
      // Do not consume other browser/OS shortcuts.
      event.preventDefault()
      event.stopPropagation()
      override()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active, override])

  return { active, shieldRemaining, phase, override }
}
