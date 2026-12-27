import type { Profile } from './types.ts'
import { uid } from './format.ts'

export const BUILTIN_PROFILES: Profile[] = [
  {
    id: 'classic',
    name: '20-20-20 Classic',
    description: 'Twenty minutes of screen work, then twenty seconds looking twenty feet away. A five-minute rest every three cycles.',
    builtIn: true,
    microIntervalMin: 20,
    microDurationSec: 20,
    macroInterval: { kind: 'cycles', every: 3 },
    macroDurationMin: 5,
    reminderStyle: 'standard',
    chimeEnabled: true,
    chimeTone: 'soft',
    notificationsEnabled: true,
  },
  {
    id: 'reading',
    name: 'Deep Reading',
    description: 'Longer reading intervals with a short synthesis pause after every second cycle.',
    builtIn: true,
    microIntervalMin: 25,
    microDurationSec: 20,
    macroInterval: { kind: 'cycles', every: 2 },
    macroDurationMin: 5,
    reminderStyle: 'standard',
    chimeEnabled: true,
    chimeTone: 'soft',
    notificationsEnabled: true,
  },
  {
    id: 'coding',
    name: 'Coding & Debugging',
    description: 'Forty-five minutes of focused work, with quiet 20-20-20 nudges every twenty minutes and a ten-minute stretch.',
    builtIn: true,
    microIntervalMin: 20,
    microDurationSec: 20,
    macroInterval: { kind: 'minutes', every: 45 },
    macroDurationMin: 10,
    reminderStyle: 'gentle',
    chimeEnabled: true,
    chimeTone: 'wood',
    notificationsEnabled: true,
  },
  {
    id: 'manuscript',
    name: 'Manuscript Writing',
    description: 'Thirty-minute drafting blocks, a brief eye rest, and a seven-minute pause every two cycles.',
    builtIn: true,
    microIntervalMin: 30,
    microDurationSec: 20,
    macroInterval: { kind: 'cycles', every: 2 },
    macroDurationMin: 7,
    reminderStyle: 'standard',
    chimeEnabled: true,
    chimeTone: 'bell',
    notificationsEnabled: true,
  },
  {
    id: 'analysis',
    name: 'Data Analysis',
    description: 'Fifty minutes of analysis with 20-20-20 micro-rests, then a ten-minute screen-off break.',
    builtIn: true,
    microIntervalMin: 20,
    microDurationSec: 20,
    macroInterval: { kind: 'minutes', every: 50 },
    macroDurationMin: 10,
    reminderStyle: 'strict',
    chimeEnabled: true,
    chimeTone: 'soft',
    notificationsEnabled: true,
  },
]

export function cloneProfile(profile: Profile): Profile {
  return {
    ...profile,
    macroInterval: { ...profile.macroInterval },
  }
}

export function defaultProfiles(): Profile[] {
  return BUILTIN_PROFILES.map(cloneProfile)
}

export function findProfile(profiles: Profile[], id: string): Profile {
  return profiles.find((profile) => profile.id === id) ?? profiles[0] ?? cloneProfile(BUILTIN_PROFILES[0])
}

export function mergeProfiles(saved: Profile[] | undefined, custom: Profile[] | undefined): Profile[] {
  const builtins = defaultProfiles().map((builtin) => {
    const override = saved?.find((profile) => profile.id === builtin.id)
    return override ? { ...cloneProfile(override), builtIn: true, id: builtin.id } : builtin
  })
  const extras = (custom ?? saved?.filter((profile) => !profile.builtIn) ?? []).map((profile) => ({
    ...cloneProfile(profile),
    builtIn: false,
  }))
  return [...builtins, ...extras]
}

export function createCustomProfile(base: Profile, name: string): Profile {
  return {
    ...cloneProfile(base),
    id: uid('profile'),
    name: name.trim() || 'Custom workflow',
    description: 'Custom research workflow.',
    builtIn: false,
  }
}

export function upsertProfile(profiles: Profile[], next: Profile): Profile[] {
  const index = profiles.findIndex((profile) => profile.id === next.id)
  if (index === -1) return [...profiles, cloneProfile(next)]
  const copy = profiles.slice()
  copy[index] = cloneProfile(next)
  return copy
}

export function deleteCustomProfile(profiles: Profile[], id: string): Profile[] {
  return profiles.filter((profile) => profile.id !== id || profile.builtIn)
}

export function resetBuiltinProfile(profiles: Profile[], id: string): Profile[] {
  const builtin = BUILTIN_PROFILES.find((profile) => profile.id === id)
  if (!builtin) return profiles
  return upsertProfile(profiles, cloneProfile(builtin))
}

export function validateProfile(profile: Profile): string[] {
  const errors: string[] = []
  if (!profile.name.trim()) errors.push('Name is required.')
  if (profile.microIntervalMin < 0.1) errors.push('Micro-break interval must be at least 0.1 minutes.')
  if (profile.microDurationSec < 5) errors.push('Micro-break duration must be at least 5 seconds.')
  if (profile.macroDurationMin < 1) errors.push('Macro-break duration must be at least 1 minute.')
  if (profile.macroInterval.every < 1) errors.push('Macro-break interval must be at least 1.')
  return errors
}

export function splitProfiles(profiles: Profile[]): { builtins: Profile[]; custom: Profile[] } {
  return {
    builtins: profiles.filter((profile) => profile.builtIn),
    custom: profiles.filter((profile) => !profile.builtIn),
  }
}
