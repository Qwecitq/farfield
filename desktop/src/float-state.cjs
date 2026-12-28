'use strict'

const PHASES = new Set(['idle', 'focus', 'micro_break', 'macro_break', 'paused', 'snoozed'])
const MAX_REMAINING_MS = 7 * 24 * 60 * 60 * 1000
const STALE_AFTER_MS = 3_000

// The floating window receives only the existing primary client's display
// snapshot. It never gets room credentials, profile/task text, or controls.
function parseFloatSnapshot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (Object.keys(input).sort().join(',') !== 'actionToken,phase,remainingMs,uncertain') return null
  if (!Number.isFinite(input.remainingMs) || input.remainingMs < 0 ||
      input.remainingMs > MAX_REMAINING_MS || !PHASES.has(input.phase) ||
      typeof input.uncertain !== 'boolean' || typeof input.actionToken !== 'string' || !/^[a-f0-9]{24}$/.test(input.actionToken)) return null
  return { remainingMs: input.remainingMs, phase: input.phase, uncertain: input.uncertain, actionToken: input.actionToken }
}

class FloatTimerState {
  constructor({ now, publish }) {
    this.now = now
    this.publish = publish
    this.snapshot = null
    this.observedAt = 0
  }

  set(raw) {
    const snapshot = parseFloatSnapshot(raw)
    if (!snapshot) { this.clear(); return false }
    this.snapshot = snapshot
    this.observedAt = this.now()
    this.publish(snapshot)
    return true
  }

  current() {
    // A stale or unavailable source never leaves a misleading frozen time.
    if (this.snapshot && this.now() - this.observedAt >= STALE_AFTER_MS) this.clear()
    return this.snapshot
  }

  tick() { this.current() }

  clear() {
    this.snapshot = null
    this.observedAt = 0
    this.publish(null)
  }
}

module.exports = { STALE_AFTER_MS, MAX_REMAINING_MS, FloatTimerState, parseFloatSnapshot }
