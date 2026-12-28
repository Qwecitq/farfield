import { describe, expect, it } from 'vitest'
import { defaultStore, loadStore, saveStore, STORAGE_KEY } from './persistence.ts'

describe('local persistence', () => {
  it('round-trips profiles, settings, and sessions', () => {
    const memory = new Map<string, string>()
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memory.set(key, value)
      },
    }
    const store = defaultStore()
    store.settings.theme = 'sepia'
    store.customProfiles = [
      {
        ...store.profiles[0],
        id: 'custom_1',
        name: 'Lab notebook',
        builtIn: false,
      },
    ]
    saveStore(store, storage)
    expect(memory.get(STORAGE_KEY)).toBeTruthy()
    const loaded = loadStore(storage)
    expect(loaded.settings.theme).toBe('sepia')
    expect(loaded.customProfiles[0]?.name).toBe('Lab notebook')
  })
})

it('migration keeps shield off and volume at the safe maximum by default, preserves explicit mute and volume', () => {
  const raw = defaultStore()
  const settings = { ...raw.settings } as Partial<typeof raw.settings>
  delete settings.breakShieldEnabled; delete settings.alertVolume
  settings.muted = true
  const loaded = loadStore({ getItem: () => JSON.stringify({ ...raw, settings }) })
  expect(loaded.settings.breakShieldEnabled).toBe(false)
  expect(loaded.settings.alertVolume).toBe(100)
  expect(loaded.settings.muted).toBe(true)
  const explicit = loadStore({ getItem: () => JSON.stringify({ ...raw, settings: { ...raw.settings, breakShieldEnabled: true, alertVolume: 27 } }) })
  expect(explicit.settings.alertVolume).toBe(27)
  expect(explicit.settings.breakShieldEnabled).toBe(true)
})
