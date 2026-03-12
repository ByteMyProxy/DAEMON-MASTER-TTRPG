import { describe, it, expect, beforeEach } from 'vitest'
import {
  getProfiles,
  saveProfile,
  overwriteProfile,
  deleteProfile,
  resetToDefaults,
  type WorkspaceProfile,
} from './profile-storage'
import type { LayoutSnapshot } from '../state/windowManagerStore'

// Mock localStorage
const store: Record<string, string> = {}
const localStorageMock = {
  getItem: (key: string) => store[key] ?? null,
  setItem: (key: string, value: string) => { store[key] = value },
  removeItem: (key: string) => { delete store[key] },
  clear: () => { Object.keys(store).forEach((k) => delete store[k]) },
}
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true })

const emptySnapshot: LayoutSnapshot = { windows: [], tabGroups: [] }
const chatSnapshot: LayoutSnapshot = {
  windows: [{ componentKey: 'chat', x: 0, y: 0, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null }],
  tabGroups: [],
}

beforeEach(() => {
  localStorageMock.clear()
})

describe('getProfiles', () => {
  it('seeds 4 built-in profiles on empty storage', () => {
    const profiles = getProfiles()
    expect(profiles).toHaveLength(4)
    expect(profiles.map((p) => p.name)).toEqual(['Combat Ready', 'Exploration', 'Netrunning', 'Clean'])
  })

  it('returns built-ins first, then user-created', () => {
    getProfiles() // seed
    saveProfile('My Layout', chatSnapshot)
    const profiles = getProfiles()
    expect(profiles).toHaveLength(5)
    expect(profiles[4].name).toBe('My Layout')
    expect(profiles[4].isBuiltIn).toBe(false)
  })

  it('does not duplicate built-ins on repeated calls', () => {
    getProfiles()
    getProfiles()
    getProfiles()
    expect(getProfiles()).toHaveLength(4)
  })
})

describe('saveProfile', () => {
  it('creates a new user profile with the given name and snapshot', () => {
    const profile = saveProfile('Combat Custom', chatSnapshot)
    expect(profile.name).toBe('Combat Custom')
    expect(profile.isBuiltIn).toBe(false)
    expect(profile.snapshot).toEqual(chatSnapshot)
    expect(typeof profile.id).toBe('string')
    expect(typeof profile.createdAt).toBe('string')
  })

  it('appears in getProfiles after saving', () => {
    saveProfile('Test', chatSnapshot)
    const all = getProfiles()
    expect(all.some((p) => p.name === 'Test')).toBe(true)
  })

  it('appends to index (multiple saves)', () => {
    saveProfile('A', emptySnapshot)
    saveProfile('B', emptySnapshot)
    const all = getProfiles()
    expect(all.filter((p) => !p.isBuiltIn)).toHaveLength(2)
  })
})

describe('overwriteProfile', () => {
  it('updates snapshot while preserving name and isBuiltIn', () => {
    const profile = saveProfile('My Layout', emptySnapshot)
    overwriteProfile(profile.id, chatSnapshot)
    const all = getProfiles()
    const updated = all.find((p) => p.id === profile.id)
    expect(updated).toBeDefined()
    expect(updated!.name).toBe('My Layout')
    expect(updated!.isBuiltIn).toBe(false)
    expect(updated!.snapshot).toEqual(chatSnapshot)
  })

  it('can overwrite a built-in profile', () => {
    getProfiles() // seed
    const allBefore = getProfiles()
    const builtIn = allBefore.find((p) => p.name === 'Clean')!
    overwriteProfile(builtIn.id, chatSnapshot)
    const allAfter = getProfiles()
    const updated = allAfter.find((p) => p.id === builtIn.id)
    expect(updated!.snapshot).toEqual(chatSnapshot)
    expect(updated!.isBuiltIn).toBe(true)
    expect(updated!.name).toBe('Clean')
  })

  it('is a no-op for unknown id', () => {
    getProfiles()
    overwriteProfile('nonexistent-id', chatSnapshot)
    expect(getProfiles()).toHaveLength(4)
  })
})

describe('deleteProfile', () => {
  it('removes a user-created profile from index and storage', () => {
    const profile = saveProfile('To Delete', chatSnapshot)
    deleteProfile(profile.id)
    const all = getProfiles()
    expect(all.find((p) => p.id === profile.id)).toBeUndefined()
  })

  it('can delete a built-in profile', () => {
    getProfiles() // seed
    const all = getProfiles()
    const builtIn = all.find((p) => p.name === 'Clean')!
    deleteProfile(builtIn.id)
    expect(getProfiles().find((p) => p.id === builtIn.id)).toBeUndefined()
    expect(getProfiles()).toHaveLength(3)
  })

  it('is a no-op for unknown id', () => {
    getProfiles()
    deleteProfile('nonexistent')
    expect(getProfiles()).toHaveLength(4)
  })
})

describe('resetToDefaults', () => {
  it('restores deleted built-ins without touching user profiles', () => {
    getProfiles() // seed all 4
    saveProfile('User Profile', chatSnapshot)
    // Delete two built-ins
    const all = getProfiles()
    deleteProfile(all.find((p) => p.name === 'Clean')!.id)
    deleteProfile(all.find((p) => p.name === 'Netrunning')!.id)
    expect(getProfiles().filter((p) => p.isBuiltIn)).toHaveLength(2)

    resetToDefaults()

    const after = getProfiles()
    expect(after.filter((p) => p.isBuiltIn)).toHaveLength(4)
    expect(after.find((p) => p.name === 'User Profile')).toBeDefined()
  })

  it('is a no-op if all built-ins are present', () => {
    getProfiles() // seed
    saveProfile('User', emptySnapshot)
    resetToDefaults()
    expect(getProfiles()).toHaveLength(5) // 4 built-ins + 1 user
  })

  it('orders built-ins before user profiles after reset', () => {
    getProfiles()
    saveProfile('User', chatSnapshot)
    const all = getProfiles()
    deleteProfile(all[0].id) // delete Combat Ready
    resetToDefaults()
    const after = getProfiles()
    expect(after[0].name).toBe('Combat Ready')
    expect(after[4].name).toBe('User')
  })
})
