import { beforeEach, describe, it, expect, vi } from 'vitest'

// Mock localStorage before module import
const localStorageMock = (() => {
  let store: Record<string, string> = {}
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => { store[key] = value },
    removeItem: (key: string) => { delete store[key] },
    clear: () => { store = {} },
  }
})()

Object.defineProperty(global, 'localStorage', { value: localStorageMock })

// Import after mock is defined
const { useDockStore, KNOWN_DOCK_IDS } = await import('./dockStore')

const DEFAULT_IDS = ['chat', 'dashboard', 'agent', 'character', 'combat', 'netrunning', 'missions', 'world', 'reputation', 'journal', 'npc', 'playerIp']

describe('dockStore', () => {
  beforeEach(() => {
    localStorageMock.clear()
    // Reset store to defaults
    useDockStore.setState({
      items: DEFAULT_IDS.map((id, i) => ({
        id: id as ReturnType<typeof KNOWN_DOCK_IDS['values']> extends IterableIterator<infer T> ? T : never,
        label: id.charAt(0).toUpperCase() + id.slice(1),
        order: i,
        pinned: i < 7,
        badge: undefined,
      })),
      showLabels: true,
    })
  })

  it('loadItems returns defaults on empty localStorage', async () => {
    // Re-import fresh to test loadItems() cold path
    vi.resetModules()
    localStorageMock.clear()
    const { useDockStore: freshStore } = await import('./dockStore')
    const items = freshStore.getState().items
    expect(items).toHaveLength(12)
    expect(items[0].id).toBe('chat')
    expect(items[0].pinned).toBe(true)
    expect(items[7].id).toBe('world')
    expect(items[7].pinned).toBe(false)
    expect(items[9].id).toBe('journal')
    expect(items[9].pinned).toBe(false)
    expect(items[10].id).toBe('npc')
    expect(items[10].pinned).toBe(false)
    expect(items[11].id).toBe('playerIp')
    expect(items[11].pinned).toBe(false)
  })

  it('loadItems merges persisted items with new defaults', async () => {
    // Persist only partial list (missing 'reputation')
    const partial = DEFAULT_IDS.slice(0, 8).map((id, i) => ({
      id, label: id, order: i, pinned: i < 7,
    }))
    localStorageMock.setItem('dm-dock-items', JSON.stringify(partial))
    vi.resetModules()
    const { useDockStore: freshStore } = await import('./dockStore')
    const items = freshStore.getState().items
    expect(items.some((i) => i.id === 'reputation')).toBe(true)
  })

  it('unknown ids are filtered on load', async () => {
    const poisoned = [
      { id: 'chat', label: 'Chat', order: 0, pinned: true },
      { id: '__proto__', label: 'evil', order: 1, pinned: true },
      { id: 'settings', label: 'Settings', order: 2, pinned: true }, // system key
    ]
    localStorageMock.setItem('dm-dock-items', JSON.stringify(poisoned))
    vi.resetModules()
    const { useDockStore: freshStore } = await import('./dockStore')
    const ids = freshStore.getState().items.map((i) => i.id)
    expect(ids).not.toContain('__proto__')
    expect(ids).not.toContain('settings')
    expect(ids).toContain('chat')
  })

  it('invalid badge values are rejected on load', async () => {
    const items = [
      { id: 'combat', label: 'Combat', order: 0, pinned: true, badge: -5 },    // negative
      { id: 'chat',   label: 'Chat',   order: 1, pinned: true, badge: NaN },    // NaN
      { id: 'agent',  label: 'Agent',  order: 2, pinned: true, badge: 1001 },   // over 999
      { id: 'dashboard', label: 'Dashboard', order: 3, pinned: true, badge: 3 }, // valid
    ]
    localStorageMock.setItem('dm-dock-items', JSON.stringify(items))
    vi.resetModules()
    const { useDockStore: freshStore } = await import('./dockStore')
    const stored = freshStore.getState().items
    expect(stored.find((i) => i.id === 'combat')?.badge).toBeUndefined()
    expect(stored.find((i) => i.id === 'chat')?.badge).toBeUndefined()
    expect(stored.find((i) => i.id === 'agent')?.badge).toBeUndefined()
    expect(stored.find((i) => i.id === 'dashboard')?.badge).toBe(3)
  })

  it('reorder updates order and saves to localStorage', () => {
    const { reorder, items } = useDockStore.getState()
    const reordered = [...items].reverse()
    reorder(reordered)
    const saved = JSON.parse(localStorageMock.getItem('dm-dock-items') ?? '[]') as Array<{ order: number }>
    expect(saved[0].order).toBe(0)
    expect(useDockStore.getState().items[0].order).toBe(0)
  })

  it('togglePin flips pinned and saves', () => {
    expect(useDockStore.getState().items.find((i) => i.id === 'chat')?.pinned).toBe(true)
    useDockStore.getState().togglePin('chat')
    expect(useDockStore.getState().items.find((i) => i.id === 'chat')?.pinned).toBe(false)
    const saved = JSON.parse(localStorageMock.getItem('dm-dock-items') ?? '[]') as Array<{ id: string; pinned: boolean }>
    expect(saved.find((i) => i.id === 'chat')?.pinned).toBe(false)
  })

  it('setBadge sets count (valid) or clears (0)', () => {
    useDockStore.getState().setBadge('combat', 5)
    expect(useDockStore.getState().items.find((i) => i.id === 'combat')?.badge).toBe(5)
    useDockStore.getState().setBadge('combat', 0)
    expect(useDockStore.getState().items.find((i) => i.id === 'combat')?.badge).toBeUndefined()
  })

  it('setShowLabels persists to localStorage', () => {
    useDockStore.getState().setShowLabels(false)
    expect(useDockStore.getState().showLabels).toBe(false)
    expect(localStorageMock.getItem('dm-dock-show-labels')).toBe('false')
    useDockStore.getState().setShowLabels(true)
    expect(localStorageMock.getItem('dm-dock-show-labels')).toBe('true')
  })
})
