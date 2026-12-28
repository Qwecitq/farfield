'use strict'

const MAX_DURATION = Object.freeze({ lookAway: 60_000, walkAway: 900_000 })
const HEARTBEAT_TIMEOUT = 5_000

// Only these messages can reach the native overlay controller. An invalid
// message is treated as uncertainty, which always releases rather than locks.
function parseShieldRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const keys = Object.keys(input).sort().join(',')
  if (keys === 'active' && input.active === false) return { active: false }
  if (keys !== 'active,durationMs,phase' || input.active !== true ||
    typeof input.phase !== 'string' || !Object.hasOwn(MAX_DURATION, input.phase) ||
    !Number.isFinite(input.durationMs) || input.durationMs <= 0) return null
  return {
    active: true,
    phase: input.phase,
    durationMs: Math.min(Math.ceil(input.durationMs), MAX_DURATION[input.phase]),
  }
}

function isOverrideKey(input) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return false
  return input.key === 'Escape' ||
    (Boolean(input.control) && (input.key === 'Delete' || input.key === 'Backspace'))
}

// Main process owns a monotonic deadline and a short renderer-heartbeat lease.
// Repeated calls can only shorten this deadline, never increase it.
class ShieldController {
  constructor({ now, start, stop, override }) {
    this.now = now
    this.start = start
    this.stop = stop
    this.notifyOverride = override
    this.current = null
    this.latched = false
    this.blockedUntil = 0
  }

  apply(raw) {
    const request = parseShieldRequest(raw)
    if (!request) { this.release(true); return false }
    if (!request.active) {
      this.release(false)
      this.latched = false
      return true
    }
    this.tick()
    if (this.latched || this.now() < this.blockedUntil) return false
    const time = this.now()
    if (this.current) {
      if (this.current.phase !== request.phase) {
        // Require a genuine inactive transition before changing break type.
        this.release(true)
        return false
      }
      this.current.deadline = Math.min(this.current.deadline, time + request.durationMs)
      this.current.heartbeat = time + HEARTBEAT_TIMEOUT
      return true
    }
    this.current = {
      phase: request.phase,
      deadline: time + request.durationMs,
      heartbeat: time + HEARTBEAT_TIMEOUT,
    }
    try {
      this.start(this.current.phase)
    } catch {
      this.release(true)
      return false
    }
    return true
  }

  tick() {
    if (!this.current) return
    const time = this.now()
    if (time >= this.current.deadline || time >= this.current.heartbeat) this.release(true)
  }

  release(latch = true) {
    if (latch) this.latched = true
    if (!this.current) return
    // A fault or override cannot be followed by an immediate remote reopening.
    // Retain the previous local bounded deadline even across inactive messages.
    if (latch) this.blockedUntil = Math.max(this.blockedUntil, this.current.deadline)
    this.current = null
    this.stop()
  }

  override() {
    this.release(true)
    this.notifyOverride()
  }
}

module.exports = { MAX_DURATION, HEARTBEAT_TIMEOUT, ShieldController, parseShieldRequest, isOverrideKey }
