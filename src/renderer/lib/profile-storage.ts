import type { LayoutSnapshot } from '../state/windowManagerStore'

export interface WorkspaceProfile {
  id: string
  name: string
  isBuiltIn: boolean
  createdAt: string
  snapshot: LayoutSnapshot
}

// Stable IDs — never change. Used by resetToDefaults() to identify missing built-ins.
const BUILTIN_IDS = {
  combatReady: 'builtin-combat-ready',
  exploration:  'builtin-exploration',
  netrunning:   'builtin-netrunning',
  clean:        'builtin-clean',
} as const

// Built-in profile snapshots. validateBounds() clamps positions to the active viewport on apply.
// Combat Ready: Chat (far right) + Combat (center) + Dashboard (left)
// Exploration:  Chat (far right) + Missions (center-top) + World (center-bottom) + Agent (left)
// Netrunning:   Chat (right) + Netrunning (left, full height)
// Clean:        No windows — clears the desktop (blank canvas)
const BUILT_IN_PROFILES: WorkspaceProfile[] = [
  {
    id: BUILTIN_IDS.combatReady,
    name: 'Combat Ready',
    isBuiltIn: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    snapshot: {
      windows: [
        { componentKey: 'chat',      x: 1844, y: 0, width: 620,  height: 1233, minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'combat',    x: 792,  y: 0, width: 1050, height: 1233, minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'dashboard', x: 9,    y: 0, width: 778,  height: 657,  minimized: false, maximized: false, snappedTo: null },
      ],
      tabGroups: [],
    },
  },
  {
    id: BUILTIN_IDS.exploration,
    name: 'Exploration',
    isBuiltIn: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    snapshot: {
      windows: [
        { componentKey: 'chat',     x: 1876, y: 0,   width: 588, height: 1233, minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'missions', x: 1231, y: 0,   width: 642, height: 630,  minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'world',    x: 1232, y: 633, width: 642, height: 600,  minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'agent',    x: 0,    y: 0,   width: 764, height: 623,  minimized: false, maximized: false, snappedTo: null },
      ],
      tabGroups: [],
    },
  },
  {
    id: BUILTIN_IDS.netrunning,
    name: 'Netrunning',
    isBuiltIn: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    snapshot: {
      windows: [
        { componentKey: 'chat',       x: 1749, y: 0, width: 715,  height: 1233, minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'netrunning', x: 0,    y: 0, width: 1232, height: 1233, minimized: false, maximized: false, snappedTo: null },
      ],
      tabGroups: [],
    },
  },
  {
    id: BUILTIN_IDS.clean,
    name: 'Clean',
    isBuiltIn: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    snapshot: {
      windows: [],
      tabGroups: [],
    },
  },
]

const PROFILES_INDEX_KEY = 'dm-profiles'
const PROFILES_INITIALIZED_KEY = 'dm-profiles-initialized'
const profileDataKey = (id: string) => `dm-profile-${id}`

interface ProfileIndexEntry {
  id: string
  name: string
  isBuiltIn: boolean
  createdAt: string
}

function readIndex(): ProfileIndexEntry[] {
  try {
    const raw = localStorage.getItem(PROFILES_INDEX_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is ProfileIndexEntry =>
        typeof e === 'object' && e !== null &&
        typeof e.id === 'string' &&
        typeof e.name === 'string' &&
        typeof e.isBuiltIn === 'boolean' &&
        typeof e.createdAt === 'string'
    )
  } catch {
    return []
  }
}

function writeIndex(entries: ProfileIndexEntry[]): void {
  try {
    localStorage.setItem(PROFILES_INDEX_KEY, JSON.stringify(entries))
  } catch { /* quota / private browsing */ }
}

function readProfileData(id: string): WorkspaceProfile | null {
  try {
    const raw = localStorage.getItem(profileDataKey(id))
    if (!raw) return null
    const p = JSON.parse(raw) as WorkspaceProfile
    if (typeof p.id !== 'string' || typeof p.name !== 'string') return null
    return p
  } catch {
    return null
  }
}

function writeProfileData(profile: WorkspaceProfile): void {
  try {
    localStorage.setItem(profileDataKey(profile.id), JSON.stringify(profile))
  } catch { /* quota / private browsing */ }
}

/**
 * Returns all profiles: built-ins first (in definition order), then user-created.
 * Seeds all built-ins into localStorage on the very first call (initialization).
 * After that, built-ins are only restored via resetToDefaults() — not auto-re-seeded.
 */
export function getProfiles(): WorkspaceProfile[] {
  // First-ever initialization: write all built-ins to localStorage once
  if (!localStorage.getItem(PROFILES_INITIALIZED_KEY)) {
    for (const bp of BUILT_IN_PROFILES) {
      writeProfileData(bp)
      const idx = readIndex()
      if (!idx.some((e) => e.id === bp.id)) {
        writeIndex([...idx, { id: bp.id, name: bp.name, isBuiltIn: bp.isBuiltIn, createdAt: bp.createdAt }])
      }
    }
    try { localStorage.setItem(PROFILES_INITIALIZED_KEY, '1') } catch { /* quota */ }
  }

  const index = readIndex()

  // Always read from localStorage — supports overwritten built-ins
  const all: WorkspaceProfile[] = []
  for (const entry of index) {
    const data = readProfileData(entry.id)
    if (data) all.push(data)
  }

  // Sort: built-ins first (in definition order), then user-created by createdAt
  const builtInOrder = BUILT_IN_PROFILES.map((bp) => bp.id)
  return all.sort((a, b) => {
    const aIdx = builtInOrder.indexOf(a.id)
    const bIdx = builtInOrder.indexOf(b.id)
    if (a.isBuiltIn && b.isBuiltIn) return aIdx - bIdx
    if (a.isBuiltIn) return -1
    if (b.isBuiltIn) return 1
    return a.createdAt.localeCompare(b.createdAt)
  })
}

/**
 * Save the current layout as a new named user profile.
 * Returns the created profile.
 */
export function saveProfile(name: string, snapshot: LayoutSnapshot): WorkspaceProfile {
  const profile: WorkspaceProfile = {
    id: crypto.randomUUID(),
    name,
    isBuiltIn: false,
    createdAt: new Date().toISOString(),
    snapshot,
  }
  writeProfileData(profile)
  const index = readIndex()
  writeIndex([...index, { id: profile.id, name: profile.name, isBuiltIn: false, createdAt: profile.createdAt }])
  return profile
}

/**
 * Overwrite an existing profile's snapshot. Preserves name and isBuiltIn flag.
 * No-op if the profile doesn't exist.
 */
export function overwriteProfile(id: string, snapshot: LayoutSnapshot): void {
  const existing = readProfileData(id)
    ?? BUILT_IN_PROFILES.find((bp) => bp.id === id)
  if (!existing) return
  writeProfileData({ ...existing, snapshot })
  // Update index name in case it drifted (defensive)
  const index = readIndex()
  writeIndex(index.map((e) => e.id === id ? { ...e, name: existing.name } : e))
}

/**
 * Delete a profile by ID. Removes from index and deletes data key.
 * Works for both built-in and user-created profiles.
 */
export function deleteProfile(id: string): void {
  const index = readIndex()
  writeIndex(index.filter((e) => e.id !== id))
  try { localStorage.removeItem(profileDataKey(id)) } catch { /* ignore */ }
}

/**
 * Re-seed any built-in profiles that are missing from the index.
 * Does NOT touch user-created profiles.
 */
export function resetToDefaults(): void {
  const index = readIndex()
  for (const bp of BUILT_IN_PROFILES) {
    if (!index.some((e) => e.id === bp.id)) {
      writeProfileData(bp)
      index.push({ id: bp.id, name: bp.name, isBuiltIn: bp.isBuiltIn, createdAt: bp.createdAt })
    }
  }
  // Re-order: built-ins first, then user-created (preserve relative user order)
  const builtInIds = new Set(BUILT_IN_PROFILES.map((bp) => bp.id))
  const builtIns = BUILT_IN_PROFILES.map((bp) => index.find((e) => e.id === bp.id)).filter(Boolean) as ProfileIndexEntry[]
  const userCreated = index.filter((e) => !builtInIds.has(e.id))
  writeIndex([...builtIns, ...userCreated])
}
