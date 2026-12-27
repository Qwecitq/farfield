import { describe, expect, it } from 'vitest'
import {
  createCustomProfile,
  defaultProfiles,
  deleteCustomProfile,
  resetBuiltinProfile,
  upsertProfile,
} from './profiles.ts'

describe('profile CRUD', () => {
  it('creates, updates, and deletes a custom profile', () => {
    let profiles = defaultProfiles()
    const custom = createCustomProfile(profiles[0], 'Grant writing')
    profiles = upsertProfile(profiles, custom)
    expect(profiles.some((profile) => profile.id === custom.id)).toBe(true)

    const edited = { ...custom, microIntervalMin: 18, name: 'Grant writing revised' }
    profiles = upsertProfile(profiles, edited)
    expect(profiles.find((profile) => profile.id === custom.id)?.microIntervalMin).toBe(18)

    profiles = deleteCustomProfile(profiles, custom.id)
    expect(profiles.some((profile) => profile.id === custom.id)).toBe(false)
  })

  it('edits a built-in preset and can restore it', () => {
    let profiles = defaultProfiles()
    const classic = { ...profiles[0], microIntervalMin: 15 }
    profiles = upsertProfile(profiles, classic)
    expect(profiles[0].microIntervalMin).toBe(15)
    profiles = resetBuiltinProfile(profiles, 'classic')
    expect(profiles[0].microIntervalMin).toBe(20)
    profiles = deleteCustomProfile(profiles, 'classic')
    expect(profiles.some((profile) => profile.id === 'classic')).toBe(true)
  })
})
