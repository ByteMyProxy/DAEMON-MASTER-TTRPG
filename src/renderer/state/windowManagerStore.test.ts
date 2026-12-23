import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useQuickViewStore } from './quickViewStore'
import { useWindowManagerStore, COMPONENT_DEFAULTS } from './windowManagerStore'

beforeEach(() => {
  // Reset store state between tests
  useWindowManagerStore.setState({ windows: [], maxZIndex: 100, tabGroups: [] })

  // Populate COMPONENT_DEFAULTS with test entries
  Object.keys(COMPONENT_DEFAULTS).forEach((k) => delete COMPONENT_DEFAULTS[k])
  COMPONENT_DEFAULTS['chat'] = {
    title: 'Chat',
    defaultWidth: 480,
    defaultHeight: 700,
    minWidth: 320,
    minHeight: 400,
  }
  COMPONENT_DEFAULTS['combat'] = {
    title: 'Combat',
    defaultWidth: 800,
    defaultHeight: 600,
    minWidth: 500,
    minHeight: 400,
  }
})

describe('restoreLayout', () => {
  it('restores a single window atomically', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 200,
      y: 150,
      width: 480,
      height: 700,
      minimized: false,
      maximized: false,
      snappedTo: null as null,
    }]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const { windows } = useWindowManagerStore.getState()
    expect(windows).toHaveLength(1)
    expect(windows[0].componentKey).toBe('chat')
    expect(windows[0].x).toBe(200)
    expect(windows[0].y).toBe(150)
    expect(windows[0].width).toBe(480)
    expect(windows[0].height).toBe(700)
  })

  it('generates fresh UUIDs for restored windows', () => {
    const persisted = [
      { componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null },
      { componentKey: 'combat', x: 200, y: 200, width: 800, height: 600, minimized: false, maximized: false, snappedTo: null as null },
    ]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const { windows } = useWindowManagerStore.getState()
    expect(windows[0].id).toBeTruthy()
    expect(windows[1].id).toBeTruthy()
    expect(windows[0].id).not.toBe(windows[1].id)
  })

  it('sets focused: false for all restored windows', () => {
    const persisted = [
      { componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null },
      { componentKey: 'combat', x: 200, y: 200, width: 800, height: 600, minimized: false, maximized: false, snappedTo: null as null },
    ]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const { windows } = useWindowManagerStore.getState()
    expect(windows.every((w) => w.focused === false)).toBe(true)
  })

  it('correctly sets maxZIndex to baseZ + window count', () => {
    const persisted = [
      { componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null },
      { componentKey: 'combat', x: 200, y: 200, width: 800, height: 600, minimized: false, maximized: false, snappedTo: null as null },
    ]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    expect(useWindowManagerStore.getState().maxZIndex).toBe(12) // BASE_Z(10) + 2
  })

  it('restores minimized state', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 80, y: 80, width: 480, height: 700,
      minimized: true,
      maximized: false,
      snappedTo: null as null,
    }]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    expect(useWindowManagerStore.getState().windows[0].minimized).toBe(true)
  })

  it('restores maximized state', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 0, y: 0, width: 1280, height: 728,
      minimized: false,
      maximized: true,
      snappedTo: null as null,
      restoreState: { x: 80, y: 80, width: 480, height: 700 },
    }]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.maximized).toBe(true)
    expect(win.restoreState).toEqual({ x: 80, y: 80, width: 480, height: 700 })
  })

  it('restores snappedTo state', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 0, y: 0, width: 640, height: 728,
      minimized: false, maximized: false,
      snappedTo: 'left' as const,
    }]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    expect(useWindowManagerStore.getState().windows[0].snappedTo).toBe('left')
  })

  it('uses COMPONENT_DEFAULTS for title and min dimensions', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 80, y: 80, width: 480, height: 700,
      minimized: false, maximized: false, snappedTo: null as null,
    }]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.title).toBe('Chat')
    expect(win.minWidth).toBe(320)
    expect(win.minHeight).toBe(400)
  })

  it('falls back to safe defaults for unknown componentKey', () => {
    const persisted = [{
      componentKey: 'unknown',
      x: 80, y: 80, width: 600, height: 500,
      minimized: false, maximized: false, snappedTo: null as null,
    }]

    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.minWidth).toBe(400)
    expect(win.minHeight).toBe(300)
  })

  it('does nothing when passed an empty windows array', () => {
    useWindowManagerStore.getState().restoreLayout({ windows: [], tabGroups: [] })
    expect(useWindowManagerStore.getState().windows).toHaveLength(0)
    expect(useWindowManagerStore.getState().maxZIndex).toBe(100) // unchanged
  })

  it('replaces existing windows with restored set atomically', () => {
    // Open a window first
    useWindowManagerStore.getState().openWindow('chat')
    expect(useWindowManagerStore.getState().windows).toHaveLength(1)

    // restoreLayout overwrites everything
    const persisted = [{
      componentKey: 'combat',
      x: 200, y: 200, width: 800, height: 600,
      minimized: false, maximized: false, snappedTo: null as null,
    }]
    useWindowManagerStore.getState().restoreLayout({ windows: persisted, tabGroups: [] })

    const { windows } = useWindowManagerStore.getState()
    expect(windows).toHaveLength(1)
    expect(windows[0].componentKey).toBe('combat')
  })
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function openTwo() {
  useWindowManagerStore.getState().openWindow('chat')
  useWindowManagerStore.getState().openWindow('combat')
  const [w1, w2] = useWindowManagerStore.getState().windows
  return { w1, w2 }
}

// ---------------------------------------------------------------------------
// pushHistory
// ---------------------------------------------------------------------------

describe('pushHistory', () => {
  it('handles first push (historyIndex -1 → 0)', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id

    useWindowManagerStore.getState().pushHistory(id, 'list')

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.history).toEqual(['list'])
    expect(win.historyIndex).toBe(0)
  })

  it('appends route and advances historyIndex', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id
    useWindowManagerStore.getState().pushHistory(id, 'list')
    useWindowManagerStore.getState().pushHistory(id, 'item:abc')

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.history).toEqual(['list', 'item:abc'])
    expect(win.historyIndex).toBe(1)
  })

  it('truncates forward history when pushing after navigating back', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id
    useWindowManagerStore.getState().pushHistory(id, 'a')
    useWindowManagerStore.getState().pushHistory(id, 'b')
    useWindowManagerStore.getState().pushHistory(id, 'c')
    // Navigate back twice (index 0 → 'a')
    useWindowManagerStore.getState().navigateHistory(id, -1)
    useWindowManagerStore.getState().navigateHistory(id, -1)
    // Push new route — 'b' and 'c' should be truncated
    useWindowManagerStore.getState().pushHistory(id, 'new')

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.history).toEqual(['a', 'new'])
    expect(win.historyIndex).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// navigateHistory
// ---------------------------------------------------------------------------

describe('navigateHistory', () => {
  it('decrements historyIndex (back)', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id
    useWindowManagerStore.getState().pushHistory(id, 'a')
    useWindowManagerStore.getState().pushHistory(id, 'b')

    useWindowManagerStore.getState().navigateHistory(id, -1)

    expect(useWindowManagerStore.getState().windows[0].historyIndex).toBe(0)
  })

  it('increments historyIndex (forward)', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id
    useWindowManagerStore.getState().pushHistory(id, 'a')
    useWindowManagerStore.getState().pushHistory(id, 'b')
    useWindowManagerStore.getState().navigateHistory(id, -1)

    useWindowManagerStore.getState().navigateHistory(id, 1)

    expect(useWindowManagerStore.getState().windows[0].historyIndex).toBe(1)
  })

  it('clamps at 0 (no underflow)', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id
    useWindowManagerStore.getState().pushHistory(id, 'a')

    useWindowManagerStore.getState().navigateHistory(id, -1)
    useWindowManagerStore.getState().navigateHistory(id, -1) // extra back

    expect(useWindowManagerStore.getState().windows[0].historyIndex).toBe(0)
  })

  it('clamps at history.length - 1 (no overflow)', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id
    useWindowManagerStore.getState().pushHistory(id, 'a')
    useWindowManagerStore.getState().pushHistory(id, 'b')

    useWindowManagerStore.getState().navigateHistory(id, 1) // already at end
    useWindowManagerStore.getState().navigateHistory(id, 1) // extra forward

    expect(useWindowManagerStore.getState().windows[0].historyIndex).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// createTabGroup
// ---------------------------------------------------------------------------

describe('createTabGroup', () => {
  it('creates group with correct windowIds and activeId (win2)', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)

    const { tabGroups } = useWindowManagerStore.getState()
    expect(tabGroups).toHaveLength(1)
    expect(tabGroups[0].windowIds).toEqual([w1.id, w2.id])
    expect(tabGroups[0].activeId).toBe(w2.id)
  })

  it('copies win2 geometry to win1', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)

    const updated1 = useWindowManagerStore.getState().windows.find((w) => w.id === w1.id)!
    expect(updated1.x).toBe(w2.x)
    expect(updated1.y).toBe(w2.y)
    expect(updated1.width).toBe(w2.width)
    expect(updated1.height).toBe(w2.height)
  })

  it('sets tabGroupId on both windows', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)

    const state = useWindowManagerStore.getState()
    const groupId = state.tabGroups[0].id
    expect(state.windows.find((w) => w.id === w1.id)!.tabGroupId).toBe(groupId)
    expect(state.windows.find((w) => w.id === w2.id)!.tabGroupId).toBe(groupId)
  })

  it('adds to existing group if win2 already has a tabGroupId', () => {
    const { w1, w2 } = openTwo()
    // First create a group between w1 and w2
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id

    // Add a third window manually
    COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 600, defaultHeight: 500, minWidth: 400, minHeight: 300 }
    useWindowManagerStore.getState().openWindow('settings')
    const w3 = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'settings')!

    // createTabGroup(w3, w2) should add w3 to the existing group
    useWindowManagerStore.getState().createTabGroup(w3.id, w2.id)

    const updatedGroup = useWindowManagerStore.getState().tabGroups.find((g) => g.id === groupId)!
    expect(updatedGroup.windowIds).toContain(w3.id)
    expect(useWindowManagerStore.getState().tabGroups).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// addToTabGroup
// ---------------------------------------------------------------------------

describe('addToTabGroup', () => {
  it('appends windowId to group', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id

    COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 600, defaultHeight: 500, minWidth: 400, minHeight: 300 }
    useWindowManagerStore.getState().openWindow('settings')
    const w3 = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'settings')!

    useWindowManagerStore.getState().addToTabGroup(groupId, w3.id)

    const group = useWindowManagerStore.getState().tabGroups[0]
    expect(group.windowIds).toEqual([w1.id, w2.id, w3.id])
  })

  it('copies active window geometry to newly added window', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id
    // Active window is w2 after createTabGroup
    const activeGeometry = useWindowManagerStore.getState().windows.find((w) => w.id === w2.id)!

    COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 600, defaultHeight: 500, minWidth: 400, minHeight: 300 }
    useWindowManagerStore.getState().openWindow('settings')
    const w3 = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'settings')!

    useWindowManagerStore.getState().addToTabGroup(groupId, w3.id)

    const updated3 = useWindowManagerStore.getState().windows.find((w) => w.id === w3.id)!
    expect(updated3.x).toBe(activeGeometry.x)
    expect(updated3.y).toBe(activeGeometry.y)
    expect(updated3.width).toBe(activeGeometry.width)
    expect(updated3.height).toBe(activeGeometry.height)
  })

  it('sets tabGroupId on the added window', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id

    COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 600, defaultHeight: 500, minWidth: 400, minHeight: 300 }
    useWindowManagerStore.getState().openWindow('settings')
    const w3 = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'settings')!

    useWindowManagerStore.getState().addToTabGroup(groupId, w3.id)

    expect(useWindowManagerStore.getState().windows.find((w) => w.id === w3.id)!.tabGroupId).toBe(groupId)
  })
})

// ---------------------------------------------------------------------------
// removeFromTabGroup
// ---------------------------------------------------------------------------

describe('removeFromTabGroup', () => {
  it('removes window from group', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id

    COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 600, defaultHeight: 500, minWidth: 400, minHeight: 300 }
    useWindowManagerStore.getState().openWindow('settings')
    const w3 = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'settings')!
    useWindowManagerStore.getState().addToTabGroup(groupId, w3.id)

    useWindowManagerStore.getState().removeFromTabGroup(w3.id)

    const group = useWindowManagerStore.getState().tabGroups[0]
    expect(group.windowIds).not.toContain(w3.id)
    expect(group.windowIds).toHaveLength(2)
  })

  it('dissolves group when 1 member remains', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)

    useWindowManagerStore.getState().removeFromTabGroup(w1.id)

    const state = useWindowManagerStore.getState()
    expect(state.tabGroups).toHaveLength(0)
    expect(state.windows.find((w) => w.id === w2.id)!.tabGroupId).toBeNull()
  })

  it('picks new activeId when removed window was active', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    // w2 is active; add w3
    const groupId = useWindowManagerStore.getState().tabGroups[0].id
    COMPONENT_DEFAULTS['settings'] = { title: 'Settings', defaultWidth: 600, defaultHeight: 500, minWidth: 400, minHeight: 300 }
    useWindowManagerStore.getState().openWindow('settings')
    const w3 = useWindowManagerStore.getState().windows.find((w) => w.componentKey === 'settings')!
    useWindowManagerStore.getState().addToTabGroup(groupId, w3.id)

    // Remove the active window (w2)
    useWindowManagerStore.getState().removeFromTabGroup(w2.id)

    const group = useWindowManagerStore.getState().tabGroups[0]
    expect(group.activeId).not.toBe(w2.id)
    expect([w1.id, w3.id]).toContain(group.activeId)
  })

  it('is a no-op if window has no tabGroupId', () => {
    useWindowManagerStore.getState().openWindow('chat')
    const id = useWindowManagerStore.getState().windows[0].id

    // chat window has no group — should not throw or corrupt state
    expect(() => useWindowManagerStore.getState().removeFromTabGroup(id)).not.toThrow()
    expect(useWindowManagerStore.getState().tabGroups).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// setActiveTab
// ---------------------------------------------------------------------------

describe('setActiveTab', () => {
  it('updates group activeId', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id

    useWindowManagerStore.getState().setActiveTab(groupId, w1.id)

    expect(useWindowManagerStore.getState().tabGroups[0].activeId).toBe(w1.id)
  })

  it('copies outgoing active window geometry to incoming active window', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id
    // w2 is the current active; get its geometry
    const activeGeometry = useWindowManagerStore.getState().windows.find((w) => w.id === w2.id)!

    useWindowManagerStore.getState().setActiveTab(groupId, w1.id)

    const updated1 = useWindowManagerStore.getState().windows.find((w) => w.id === w1.id)!
    expect(updated1.x).toBe(activeGeometry.x)
    expect(updated1.y).toBe(activeGeometry.y)
    expect(updated1.width).toBe(activeGeometry.width)
    expect(updated1.height).toBe(activeGeometry.height)
  })

  it('calls focusWindow on new active window (increments zIndex)', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id
    const zBefore = useWindowManagerStore.getState().windows.find((w) => w.id === w1.id)!.zIndex

    useWindowManagerStore.getState().setActiveTab(groupId, w1.id)

    const zAfter = useWindowManagerStore.getState().windows.find((w) => w.id === w1.id)!.zIndex
    expect(zAfter).toBeGreaterThan(zBefore)
    expect(useWindowManagerStore.getState().windows.find((w) => w.id === w1.id)!.focused).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// closeWindow (tab group integration)
// ---------------------------------------------------------------------------

describe('closeWindow (tab group integration)', () => {
  it('calls removeFromTabGroup before removing window', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)
    const groupId = useWindowManagerStore.getState().tabGroups[0].id

    useWindowManagerStore.getState().closeWindow(w1.id)

    // w1 is gone; group dissolved (only 1 member remains after removal)
    expect(useWindowManagerStore.getState().windows.find((w) => w.id === w1.id)).toBeUndefined()
    // Group should be dissolved since only w2 remains
    expect(useWindowManagerStore.getState().tabGroups.find((g) => g.id === groupId)).toBeUndefined()
  })

  it('dissolves group when last member in group closes', () => {
    const { w1, w2 } = openTwo()
    useWindowManagerStore.getState().createTabGroup(w1.id, w2.id)

    useWindowManagerStore.getState().closeWindow(w1.id) // dissolves (1 left)
    useWindowManagerStore.getState().closeWindow(w2.id) // removes last

    expect(useWindowManagerStore.getState().windows).toHaveLength(0)
    expect(useWindowManagerStore.getState().tabGroups).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Canvas width with the character quick view (#488)
// ---------------------------------------------------------------------------

describe('canvas width with the quick view (#488)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { innerWidth: 1396, innerHeight: 840 })
    useQuickViewStore.setState({ reserved: 100 }) // canvas 1396 - 96 - 100 = 1200 x 800
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    useQuickViewStore.setState({ reserved: 0 })
  })
  const geometry = () => useWindowManagerStore.getState().windows.map(({ x, y, width, height }) => ({ x, y, width, height }))
  const wm = () => useWindowManagerStore.getState()

  it('maximize, snap and tile stay left of the panel', () => {
    wm().openWindow('combat')
    const [{ id }] = wm().windows
    wm().maximizeWindow(id)
    expect(geometry()[0]).toEqual({ x: 0, y: 0, width: 1200, height: 800 })
    wm().snapWindow(id, 'right')
    expect(geometry()[0]).toEqual({ x: 600, y: 0, width: 600, height: 800 })
    wm().arrangeTile()
    expect(geometry()[0]).toEqual({ x: 0, y: 0, width: 1200, height: 800 })
  })

  it('refitCanvas refills maximized and snapped windows and brings overflowing ones back in', () => {
    const base = { minimized: false, maximized: false, snappedTo: null, y: 10, height: 500 }
    wm().restoreLayout({
      windows: [
        { ...base, componentKey: 'chat', x: 0, width: 1300, maximized: true },
        { ...base, componentKey: 'chat', x: 650, width: 650, snappedTo: 'right' },
        { ...base, componentKey: 'chat', x: 100, width: 400 }, // fits: untouched
        { ...base, componentKey: 'chat', x: 900, width: 400 }, // moved left
        { ...base, componentKey: 'chat', x: 50, width: 1290 }, // narrowed
      ],
      tabGroups: [],
    })
    wm().refitCanvas()
    expect(geometry()).toEqual([
      { x: 0, y: 0, width: 1200, height: 800 },
      { x: 600, y: 0, width: 600, height: 800 },
      { x: 100, y: 10, width: 400, height: 500 },
      { x: 800, y: 10, width: 400, height: 500 },
      { x: 0, y: 10, width: 1200, height: 500 },
    ])
  })
})
