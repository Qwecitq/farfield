'use strict'

const MAX_DURATION = Object.freeze({ lookAway: 60_000, walkAway: 900_000 })
const HEARTBEAT_TIMEOUT = 5_000
const MAX_INSTANCES = 10_000

// Only these messages can reach the native overlay controller. An invalid
// message is treated as uncertainty, which always releases rather than locks.
function validIdentity(input) {
  return typeof input.breakId === 'string' && Boolean(input.breakId.trim()) &&
    input.breakId.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(input.breakId) &&
    Number.isSafeInteger(input.generation) && input.generation > 0
}

function parseShieldRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const keys = Object.keys(input).sort().join(',')
  if (keys === 'active' && input.active === false) return { active: false }
  if (keys === 'active,breakId,generation' && input.active === false && validIdentity(input)) {
    return { active: false, breakId: input.breakId, generation: input.generation }
  }
  if (keys !== 'active,breakId,durationMs,generation,phase' || input.active !== true ||
    typeof input.phase !== 'string' || !Object.hasOwn(MAX_DURATION, input.phase) ||
    !Number.isFinite(input.durationMs) || input.durationMs <= 0 || !validIdentity(input)) return null
  return {
    active: true,
    phase: input.phase,
    breakId: input.breakId,
    generation: input.generation,
    durationMs: Math.min(Math.ceil(input.durationMs), MAX_DURATION[input.phase]),
  }
}

function isOverrideKey(input) {
  if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return false
  // Only the requested focused-window override keys. Never consume system
  // combinations such as Ctrl+Alt+Delete or Cmd+Option+Escape.
  if (input.alt || input.meta || input.shift) return false
  return (!input.control && input.key === 'Escape') ||
    (Boolean(input.control) && (input.key === 'Delete' || input.key === 'Backspace'))
}

// Main owns both a monotonic deadline and a short renderer-heartbeat lease.
// A break is a stable local identifier plus a strictly increasing generation.
// Any release permanently retires that instance in this process, even if an
// inactive message is followed by a delayed/duplicate active message.
// A different generation for a retired ID never makes it new.
class ShieldController {
  constructor({ now, start, stop, override }) {
    this.now = now
    this.start = start
    this.stop = stop
    this.notifyOverride = override
    this.current = null
    this.highestGeneration = 0
    this.retired = new Set()
    this.exhausted = false
    this.blockedUntil = 0
  }

  retire(instance) {
    this.highestGeneration = Math.max(this.highestGeneration, instance.generation)
    if (this.retired.size >= MAX_INSTANCES) this.exhausted = true
    else this.retired.add(instance.breakId)
  }

  apply(raw) {
    const request = parseShieldRequest(raw)
    if (!request) { this.release(true); return false }
    if (!request.active) {
      this.release(false)
      // A known inactive episode may race its *first* active message. Retire
      // the identity even if no window for that episode was ever created.
      if (request.breakId) this.retire(request)
      return true
    }
    this.tick()
    const time = this.now()
    if (this.current) {
      if (this.current.breakId !== request.breakId ||
          this.current.generation !== request.generation ||
          this.current.phase !== request.phase) {
        // Unexpected episode change while active: release both identities.
        this.release(true)
        this.retire(request)
        return false
      }
      this.current.deadline = Math.min(this.current.deadline, time + request.durationMs)
      this.current.heartbeat = time + HEARTBEAT_TIMEOUT
      return true
    }
    if (this.exhausted || request.generation <= this.highestGeneration ||
        this.retired.has(request.breakId) || time < this.blockedUntil) {
      this.retire(request)
      return false
    }
    this.highestGeneration = request.generation
    this.current = {
      phase: request.phase,
      breakId: request.breakId,
      generation: request.generation,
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

  release(fault = true) {
    if (!this.current) return
    const old = this.current
    this.current = null
    this.retire(old)
    // After a fault or override, even a different identity cannot reopen the
    // native overlay inside the preceding local bounded deadline.
    if (fault) this.blockedUntil = Math.max(this.blockedUntil, old.deadline)
    this.stop()
  }

  override() {
    this.release(true)
    this.notifyOverride()
  }
}

module.exports = { MAX_DURATION, HEARTBEAT_TIMEOUT, ShieldController, parseShieldRequest, isOverrideKey }
