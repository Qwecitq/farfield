import { generateHorizon } from './horizon.ts'
import type { HorizonPlan, SessionState } from './types.ts'

export function scheduledHorizon(
  state: SessionState,
  now: number,
  options: { presenting: boolean },
): HorizonPlan {
  const plan = generateHorizon(state, { now })
  if (!options.presenting) return plan
  return { ...plan, alerts: [], capped: false }
}

export function shouldClearScheduledAlerts(input: {
  presenting: boolean
  follower: boolean
}): boolean {
  return input.presenting || input.follower
}
