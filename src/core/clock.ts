import type { ClockState } from './types.ts'

export function createClock(durationMs: number): ClockState {
  return {
    durationMs: Math.max(0, durationMs),
    accumulatedMs: 0,
    runningSince: null,
  }
}

export function startClock(clock: ClockState, now: number): ClockState {
  if (clock.runningSince != null) return clock
  return { ...clock, runningSince: now }
}

export function pauseClock(clock: ClockState, now: number): ClockState {
  if (clock.runningSince == null) return clock
  return {
    ...clock,
    accumulatedMs: clock.accumulatedMs + Math.max(0, now - clock.runningSince),
    runningSince: null,
  }
}

export function resetClock(durationMs: number): ClockState {
  return createClock(durationMs)
}

export function elapsedMs(clock: ClockState, now: number): number {
  if (clock.runningSince == null) return clock.accumulatedMs
  return clock.accumulatedMs + Math.max(0, now - clock.runningSince)
}

export function remainingMs(clock: ClockState, now: number): number {
  return Math.max(0, clock.durationMs - elapsedMs(clock, now))
}

export function isComplete(clock: ClockState, now: number): boolean {
  return remainingMs(clock, now) <= 0
}

export function progress(clock: ClockState, now: number): number {
  if (clock.durationMs <= 0) return 1
  return Math.min(1, elapsedMs(clock, now) / clock.durationMs)
}

export function withDuration(clock: ClockState, durationMs: number): ClockState {
  return { ...clock, durationMs: Math.max(0, durationMs) }
}
