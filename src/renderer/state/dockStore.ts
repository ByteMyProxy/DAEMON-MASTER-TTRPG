import { create } from 'zustand'
import type { ComponentKey } from '@/components/layout/componentRegistry'

export interface DockItem {
  id: ComponentKey
  label: string
  order: number
  pinned: boolean
  badge?: number
}

// Valid dock-able component keys. System/utility keys are excluded.
export const KNOWN_DOCK_IDS = new Set<ComponentKey>([
  'chat', 'dashboard', 'agent', 'character', 'combat',
  'netrunning', 'missions', 'world', 'reputation', 'journal', 'npc', 'playerIp',
])

const MAX_ITEMS = 20

const DEFAULT_ITEMS: DockItem[] = [
  { id: 'chat',       label: 'Chat',       order: 0, pinned: true },
  { id: 'dashboard',  label: 'Dashboard',  order: 1, pinned: true },
  { id: 'agent',      label: 'Agent',      order: 2, pinned: true },
  { id: 'character',  label: 'Character',  order: 3, pinned: true },
  { id: 'combat',     label: 'Combat',     order: 4, pinned: true },
  { id: 'netrunning', label: 'Netrunning', order: 5, pinned: true },
  { id: 'missions',   label: 'Missions',   order: 6, pinned: true },
  { id: 'world',      label: 'World',      order: 7, pinned: false },
  { id: 'reputation', label: 'Reputation', order: 8, pinned: false },
  { id: 'journal',    label: 'Journal',    order: 9, pinned: false },
  { id: 'npc',        label: 'NPCs',        order: 10, pinned: false },
  { id: 'playerIp',  label: 'Player IP',  order: 11, pinned: false },
]

const STORAGE_KEY = 'dm-dock-items'
const LABELS_KEY = 'dm-dock-show-labels'

function isValidDockItem(v: unknown): v is DockItem {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.label === 'string' &&
    typeof o.order === 'number' &&
    typeof o.pinned === 'boolean' &&
    (o.badge === undefined ||
      (Number.isInteger(o.badge) && (o.badge as number) >= 0 && (o.badge as number) <= 999))
  )
}

function loadItems(): DockItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_ITEMS

    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return DEFAULT_ITEMS

    // Validate, filter unknown ids, and cap length
    const validated = parsed
      .filter((item): item is DockItem => isValidDockItem(item) && KNOWN_DOCK_IDS.has(item.id as ComponentKey))
      .slice(0, MAX_ITEMS)

    // Merge: add any new defaults not present in persisted list
    const persistedIds = new Set(validated.map((i) => i.id))
    const missing = DEFAULT_ITEMS
      .filter((d) => !persistedIds.has(d.id))
      .map((d, idx) => ({ ...d, order: validated.length + idx }))

    return [...validated, ...missing]
  } catch {
    return DEFAULT_ITEMS
  }
}

function saveItems(items: DockItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
  } catch {
    // localStorage unavailable (e.g. test environments) — silently ignore
  }
}

function loadShowLabels(): boolean {
  try {
    return localStorage.getItem(LABELS_KEY) !== 'false'
  } catch {
    return true
  }
}

function saveShowLabels(value: boolean): void {
  try {
    localStorage.setItem(LABELS_KEY, String(value))
  } catch {
    // silently ignore
  }
}

interface DockState {
  items: DockItem[]
  showLabels: boolean
  reorder: (reordered: DockItem[]) => void
  togglePin: (id: ComponentKey) => void
  setBadge: (id: ComponentKey, count: number) => void
  setShowLabels: (value: boolean) => void
}

export const useDockStore = create<DockState>((set, get) => ({
  items: loadItems(),
  showLabels: loadShowLabels(),

  reorder: (reordered) => {
    const updated = reordered.map((item, idx) => ({ ...item, order: idx }))
    set({ items: updated })
    saveItems(updated)
  },

  togglePin: (id) => {
    const updated = get().items.map((item) =>
      item.id === id ? { ...item, pinned: !item.pinned } : item
    )
    set({ items: updated })
    saveItems(updated)
  },

  setBadge: (id, count) => {
    const safeCount =
      Number.isInteger(count) && count >= 0 && count <= 999 ? count : 0
    const updated = get().items.map((item) =>
      item.id === id ? { ...item, badge: safeCount > 0 ? safeCount : undefined } : item
    )
    set({ items: updated })
  },

  setShowLabels: (value) => {
    set({ showLabels: value })
    saveShowLabels(value)
  },
}))
