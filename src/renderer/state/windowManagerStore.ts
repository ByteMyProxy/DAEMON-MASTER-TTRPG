import { create } from 'zustand'
import { canvasHeight, canvasWidth } from '../lib/canvas'

export type SnapZone = 'left' | 'right' | 'full' | null

export interface WindowState {
  id: string
  componentKey: string
  title: string
  x: number
  y: number
  width: number
  height: number
  minWidth: number
  minHeight: number
  zIndex: number
  minimized: boolean
  maximized: boolean
  focused: boolean
  snappedTo: SnapZone
  restoreState?: { x: number; y: number; width: number; height: number }
  initialProps?: Record<string, unknown>
  history: string[]
  historyIndex: number
  tabGroupId: string | null
}

export interface PersistedWindow {
  componentKey: string
  x: number
  y: number
  width: number
  height: number
  minimized: boolean
  maximized: boolean
  snappedTo: SnapZone
  restoreState?: { x: number; y: number; width: number; height: number }
  history?: string[]
  historyIndex?: number
}

export interface TabGroup {
  id: string
  windowIds: string[]  // ordered; drives tab strip render
  activeId: string
}

export interface PersistedTabGroup {
  windowIndices: number[]  // indices into PersistedWindow array
  activeIndex: number      // index into windowIndices
}

export interface LayoutSnapshot {
  windows: PersistedWindow[]
  tabGroups: PersistedTabGroup[]
}

interface WindowManagerStore {
  windows: WindowState[]
  maxZIndex: number
  tabGroups: TabGroup[]
  openWindow: (componentKey: string, initialProps?: Record<string, unknown>) => void
  closeWindow: (id: string) => void
  focusWindow: (id: string) => void
  moveWindow: (id: string, x: number, y: number) => void
  resizeWindow: (id: string, width: number, height: number) => void
  minimizeWindow: (id: string) => void
  restoreWindow: (id: string) => void
  maximizeWindow: (id: string) => void
  snapWindow: (id: string, zone: 'left' | 'right' | 'full') => void
  restoreLayout: (snapshot: LayoutSnapshot) => void
  /** #488: fits the windows to the canvas after its width changed: maximized and snapped ones refill their zone, others move left (and narrow, down to their minimum) when they overflow on the right. */
  refitCanvas: () => void
  pushHistory: (id: string, route: string) => void
  navigateHistory: (id: string, delta: -1 | 1) => void
  createTabGroup: (windowId1: string, windowId2: string) => void
  addToTabGroup: (groupId: string, windowId: string) => void
  removeFromTabGroup: (windowId: string) => void
  setActiveTab: (groupId: string, windowId: string) => void
  minimizeAll: () => void
  restoreAll: () => void
  arrangeTile: () => void
}

// Populated by componentRegistry.ts at module load — kept here to avoid circular imports.
// The store references this object in openWindow(); componentRegistry.ts imports it and
// fills in the entries when registerComponents() is called.
export const COMPONENT_DEFAULTS: Record<
  string,
  {
    title: string
    defaultWidth: number
    defaultHeight: number
    minWidth: number
    minHeight: number
    allowedProps?: string[]
  }
> = {}

// Windows are kept in a bounded z-index range [BASE_Z, BASE_Z + N-1] so they never
// exceed the topbar stacking context (z-[200]) or the snap overlay (z-[9999]).
// focusWindow and openWindow re-normalize the entire stack rather than incrementing
// a monotonic counter, which would eventually push windows above the UI chrome.
const BASE_Z = 10

let timesOpened = 0

/** Compute balanced grid dimensions for N items */
function computeGrid(n: number): { cols: number; rows: number } {
  if (n <= 0) return { cols: 1, rows: 1 }
  if (n === 1) return { cols: 1, rows: 1 }
  if (n === 2) return { cols: 2, rows: 1 }
  if (n === 3) return { cols: 2, rows: 2 } // 2 top + 1 bottom (last cell empty)
  if (n === 4) return { cols: 2, rows: 2 }
  if (n === 5) return { cols: 3, rows: 2 } // 3 top + 2 bottom
  if (n === 6) return { cols: 3, rows: 2 }
  // General case: ceil(sqrt(n)) columns
  const cols = Math.ceil(Math.sqrt(n))
  const rows = Math.ceil(n / cols)
  return { cols, rows }
}

export const useWindowManagerStore = create<WindowManagerStore>((set, get) => ({
  windows: [],
  maxZIndex: BASE_Z,
  tabGroups: [],

  openWindow(componentKey, initialProps) {
    const defaults = COMPONENT_DEFAULTS[componentKey] ?? {
      defaultWidth: 800,
      defaultHeight: 600,
      minWidth: 400,
      minHeight: 300,
      title: componentKey,
      allowedProps: [],
    }

    const { defaultWidth, defaultHeight, minWidth, minHeight, title, allowedProps } = defaults

    // Filter initialProps against allowedProps allowlist (security: prevent prop injection)
    // Also validate value types — only string values pass through to prevent type-confusion attacks
    let safeProps: Record<string, unknown> | undefined =
      initialProps && allowedProps && allowedProps.length > 0
        ? Object.fromEntries(
            Object.entries(initialProps).filter(([k, v]) => allowedProps.includes(k) && typeof v === 'string')
          )
        : undefined

    // A window that asks for `opened` goes back to what it was opened with, also when the same thing is opened again (#25).
    if (safeProps && Object.keys(safeProps).length > 0 && allowedProps?.includes('opened')) {
      safeProps = { ...safeProps, opened: String(++timesOpened) }
    }

    // De-duplication: if a window with this componentKey already exists, focus it and
    // update its initialProps so components can react to navigation changes (e.g. tab switching)
    const existing = get().windows.find((w) => w.componentKey === componentKey)
    if (existing) {
      set((s) => {
        const sorted = [...s.windows].sort((a, b) => a.zIndex - b.zIndex)
        const reordered = [...sorted.filter((w) => w.id !== existing.id), sorted.find((w) => w.id === existing.id)!]
        const zMap = new Map(reordered.map((w, i) => [w.id, BASE_Z + i]))
        return {
          maxZIndex: BASE_Z + s.windows.length - 1,
          windows: s.windows.map((w) =>
            w.id === existing.id
              ? { ...w, zIndex: zMap.get(w.id)!, minimized: false, focused: true, ...(safeProps !== undefined ? { initialProps: safeProps } : {}) }
              : { ...w, zIndex: zMap.get(w.id) ?? w.zIndex, focused: false }
          ),
        }
      })
      return
    }

    const offset = get().windows.length * 24
    const newZ = BASE_Z + get().windows.length // new window lands on top

    set((s) => ({
      maxZIndex: newZ,
      windows: [
        ...s.windows,
        {
          id: crypto.randomUUID(),
          componentKey,
          title,
          x: 80 + offset,
          y: 80 + offset,
          width: defaultWidth,
          height: defaultHeight,
          minWidth,
          minHeight,
          zIndex: newZ,
          minimized: false,
          maximized: false,
          focused: true,
          snappedTo: null,
          initialProps: safeProps,
          history: [],
          historyIndex: -1,
          tabGroupId: null,
        },
      ],
    }))
  },

  closeWindow(id) {
    get().removeFromTabGroup(id)
    set((s) => ({ windows: s.windows.filter((w) => w.id !== id) }))
  },

  focusWindow(id) {
    set((s) => {
      const sorted = [...s.windows].sort((a, b) => a.zIndex - b.zIndex)
      const reordered = [...sorted.filter((w) => w.id !== id), sorted.find((w) => w.id === id)!].filter(Boolean)
      const zMap = new Map(reordered.map((w, i) => [w.id, BASE_Z + i]))
      return {
        maxZIndex: BASE_Z + s.windows.length - 1,
        windows: s.windows.map((w) => ({
          ...w,
          focused: w.id === id,
          zIndex: zMap.get(w.id) ?? w.zIndex,
          minimized: w.id === id ? false : w.minimized,
        })),
      }
    })
  },

  moveWindow(id, x, y) {
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== id) return w
        const wasSnapped = w.snappedTo !== null
        return {
          ...w,
          x,
          y,
          snappedTo: null,
          maximized: false,
          width: wasSnapped && w.restoreState ? w.restoreState.width : w.width,
          height: wasSnapped && w.restoreState ? w.restoreState.height : w.height,
          restoreState: wasSnapped ? undefined : w.restoreState,
        }
      }),
    }))
  },

  resizeWindow(id, width, height) {
    // Advisory fix: clear maximized + snappedTo on resize (milestone note)
    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === id ? { ...w, width, height, maximized: false, snappedTo: null } : w
      ),
    }))
  },

  minimizeWindow(id) {
    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === id ? { ...w, minimized: true, focused: false } : w
      ),
    }))
  },

  restoreWindow(id) {
    get().focusWindow(id)
  },

  maximizeWindow(id) {
    const win = get().windows.find((w) => w.id === id)
    if (!win) return

    if (win.maximized) {
      const restore = win.restoreState ?? { x: 80, y: 80, width: win.minWidth * 2, height: win.minHeight * 2 }
      set((s) => ({
        windows: s.windows.map((w) =>
          w.id === id
            ? {
                ...w,
                maximized: false,
                snappedTo: null,
                x: restore.x,
                y: restore.y,
                width: restore.width,
                height: restore.height,
                restoreState: undefined,
              }
            : w
        ),
      }))
    } else {
      set((s) => ({
        windows: s.windows.map((w) =>
          w.id === id
            ? {
                ...w,
                maximized: true,
                snappedTo: null,
                x: 0,
                y: 0,
                width: canvasWidth(),
                height: window.innerHeight - 40, // 40px for TopBar
                restoreState: { x: w.x, y: w.y, width: w.width, height: w.height },
              }
            : w
        ),
      }))
    }
  },

  snapWindow(id, zone) {
    const vw = canvasWidth()
    const vh = window.innerHeight - 40 // 40px for TopBar
    const half = Math.floor(vw / 2)

    let x: number, y: number, width: number, height: number
    if (zone === 'full') {
      x = 0; y = 0; width = vw; height = vh
    } else {
      x = zone === 'left' ? 0 : half
      y = 0; width = half; height = vh
    }

    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === id
          ? {
              ...w,
              snappedTo: zone,
              maximized: false,
              x, y, width, height,
              // Snapshot pre-snap geometry only if not already in a constrained state
              restoreState: w.snappedTo === null && !w.maximized
                ? { x: w.x, y: w.y, width: w.width, height: w.height }
                : w.restoreState,
            }
          : w
      ),
    }))
  },

  restoreLayout(snapshot) {
    const { windows: persisted, tabGroups: persistedGroups } = snapshot
    if (persisted.length === 0) return
    const newWindows: WindowState[] = persisted.map((pw, i) => {
      const defaults = COMPONENT_DEFAULTS[pw.componentKey] ?? {
        title: pw.componentKey, defaultWidth: pw.width, defaultHeight: pw.height,
        minWidth: 400, minHeight: 300,
      }
      return {
        id: crypto.randomUUID(),
        componentKey: pw.componentKey,
        title: defaults.title,
        x: pw.x,
        y: pw.y,
        width: Math.max(pw.width, defaults.minWidth),
        height: Math.max(pw.height, defaults.minHeight),
        minWidth: defaults.minWidth,
        minHeight: defaults.minHeight,
        zIndex: BASE_Z + i,
        minimized: pw.minimized,
        maximized: pw.maximized,
        focused: false,
        snappedTo: pw.snappedTo,
        restoreState: pw.restoreState,
        history: Array.isArray(pw.history)
          ? pw.history.filter((r): r is string => typeof r === 'string')
          : [],
        historyIndex: typeof pw.historyIndex === 'number' && pw.historyIndex >= -1
          ? pw.historyIndex
          : -1,
        tabGroupId: null,
      }
    })
    const newTabGroups: TabGroup[] = persistedGroups
      .flatMap((ptg) => {
        const validIndices = ptg.windowIndices.filter(
          (idx) => idx >= 0 && idx < newWindows.length
        )
        if (validIndices.length === 0) return []
        const groupId = crypto.randomUUID()
        const windowIds = validIndices.map((idx) => newWindows[idx].id)
        const clampedActiveIndex = Math.min(ptg.activeIndex, validIndices.length - 1)
        const activeId = windowIds[clampedActiveIndex] ?? windowIds[0]
        validIndices.forEach((idx) => { newWindows[idx].tabGroupId = groupId })
        return [{ id: groupId as string, windowIds, activeId }]
      })
    set({ windows: newWindows, tabGroups: newTabGroups, maxZIndex: BASE_Z + persisted.length })
  },

  refitCanvas() {
    const vw = canvasWidth()
    const vh = canvasHeight()
    const half = Math.floor(vw / 2)
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.maximized || w.snappedTo === 'full') return { ...w, x: 0, y: 0, width: vw, height: vh }
        if (w.snappedTo) return { ...w, x: w.snappedTo === 'left' ? 0 : half, y: 0, width: half, height: vh }
        if (w.x + w.width <= vw) return w
        const width = Math.max(w.minWidth, Math.min(w.width, vw))
        return { ...w, width, x: Math.min(w.x, Math.max(0, vw - width)) }
      }),
    }))
  },

  pushHistory(id, route) {
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== id) return w
        // Truncate forward history on new push
        const base = w.historyIndex >= 0 ? w.history.slice(0, w.historyIndex + 1) : []
        const newHistory = [...base, route]
        return { ...w, history: newHistory, historyIndex: newHistory.length - 1 }
      }),
    }))
  },

  navigateHistory(id, delta) {
    set((s) => ({
      windows: s.windows.map((w) => {
        if (w.id !== id) return w
        const newIndex = Math.max(0, Math.min(w.history.length - 1, w.historyIndex + delta))
        return { ...w, historyIndex: newIndex }
      }),
    }))
  },

  createTabGroup(windowId1, windowId2) {
    const { windows, tabGroups } = get()
    const win1 = windows.find((w) => w.id === windowId1)
    const win2 = windows.find((w) => w.id === windowId2)
    if (!win1 || !win2) return

    // Guard: both windows already in the same group — nothing to do
    if (win1.tabGroupId && win1.tabGroupId === win2.tabGroupId) return

    // If win2 is already in a group, add win1 to it
    if (win2.tabGroupId) {
      get().addToTabGroup(win2.tabGroupId, windowId1)
      return
    }

    // If win1 is already in a group, add win2 to it
    if (win1.tabGroupId) {
      get().addToTabGroup(win1.tabGroupId, windowId2)
      return
    }

    const groupId = crypto.randomUUID()
    // Copy win2's geometry to win1 so both windows share the same frame position
    const { x, y, width, height, maximized, snappedTo, restoreState } = win2

    set((s) => ({
      tabGroups: [...s.tabGroups, { id: groupId, windowIds: [windowId1, windowId2], activeId: windowId2 }],
      windows: s.windows.map((w) => {
        if (w.id === windowId1) return { ...w, x, y, width, height, maximized, snappedTo, restoreState, tabGroupId: groupId }
        if (w.id === windowId2) return { ...w, tabGroupId: groupId }
        return w
      }),
    }))
  },

  addToTabGroup(groupId, windowId) {
    const { tabGroups, windows } = get()
    const group = tabGroups.find((g) => g.id === groupId)
    if (!group) return
    // Guard: window already a member — prevent duplicate entries in tab strip
    if (group.windowIds.includes(windowId)) return
    const activeWin = windows.find((w) => w.id === group.activeId)
    if (!activeWin) return

    // Copy the group's active window geometry to the newly added window
    const { x, y, width, height, maximized, snappedTo, restoreState } = activeWin

    set((s) => ({
      tabGroups: s.tabGroups.map((g) =>
        g.id === groupId ? { ...g, windowIds: [...g.windowIds, windowId] } : g
      ),
      windows: s.windows.map((w) =>
        w.id === windowId ? { ...w, x, y, width, height, maximized, snappedTo, restoreState, tabGroupId: groupId } : w
      ),
    }))
  },

  removeFromTabGroup(windowId) {
    const { tabGroups, windows } = get()
    const win = windows.find((w) => w.id === windowId)
    if (!win?.tabGroupId) return

    const group = tabGroups.find((g) => g.id === win.tabGroupId)
    if (!group) return

    const remaining = group.windowIds.filter((id) => id !== windowId)

    if (remaining.length <= 1) {
      // Dissolve the group — clear tabGroupId on all members
      set((s) => ({
        tabGroups: s.tabGroups.filter((g) => g.id !== group.id),
        windows: s.windows.map((w) =>
          group.windowIds.includes(w.id) ? { ...w, tabGroupId: null } : w
        ),
      }))
    } else {
      // Keep the group — pick a new activeId if needed
      const newActiveId = group.activeId === windowId ? remaining[0] : group.activeId
      set((s) => ({
        tabGroups: s.tabGroups.map((g) =>
          g.id === group.id ? { ...g, windowIds: remaining, activeId: newActiveId } : g
        ),
        windows: s.windows.map((w) =>
          w.id === windowId ? { ...w, tabGroupId: null } : w
        ),
      }))
    }
  },

  setActiveTab(groupId, windowId) {
    const { tabGroups, windows } = get()
    const group = tabGroups.find((g) => g.id === groupId)
    if (!group) return
    const currentActiveWin = windows.find((w) => w.id === group.activeId)
    if (!currentActiveWin) return

    // Copy outgoing active window's geometry to the newly active window
    const { x, y, width, height, maximized, snappedTo, restoreState } = currentActiveWin

    set((s) => ({
      tabGroups: s.tabGroups.map((g) =>
        g.id === groupId ? { ...g, activeId: windowId } : g
      ),
      windows: s.windows.map((w) =>
        w.id === windowId ? { ...w, x, y, width, height, maximized, snappedTo, restoreState } : w
      ),
    }))
    get().focusWindow(windowId)
  },

  minimizeAll() {
    set((s) => ({
      windows: s.windows.map((w) => ({ ...w, minimized: true, focused: false })),
    }))
  },

  restoreAll() {
    const nextZ = get().maxZIndex + 1
    set((s) => ({
      maxZIndex: nextZ + s.windows.length,
      windows: s.windows.map((w, i) =>
        w.minimized ? { ...w, minimized: false, zIndex: nextZ + i } : w
      ),
    }))
  },

  arrangeTile() {
    const { windows } = get()
    if (windows.length === 0) return

    const vw = canvasWidth()
    const vh = window.innerHeight - 40 // TopBar

    // Step 1: Restore all minimized/maximized windows to "normal" state
    let restored = windows.map((w) => ({
      ...w,
      minimized: false,
      maximized: false,
      snappedTo: null as SnapZone,
      restoreState: undefined,
    }))

    // Step 2: Determine layout
    const chatWindow = restored.find((w) => w.componentKey === 'chat')
    const others = restored.filter((w) => w.componentKey !== 'chat')

    if (chatWindow && others.length > 0) {
      // Chat gets full-height right column, 1/3 canvas width
      const chatWidth = Math.floor(vw / 3)
      const remainingWidth = vw - chatWidth
      chatWindow.x = remainingWidth
      chatWindow.y = 0
      chatWindow.width = chatWidth
      chatWindow.height = vh

      // Others tile in the remaining left area
      const { cols, rows } = computeGrid(others.length)
      const cellW = Math.floor(remainingWidth / cols)
      const cellH = Math.floor(vh / rows)
      others.forEach((w, i) => {
        const col = i % cols
        const row = Math.floor(i / cols)
        w.x = col * cellW
        w.y = row * cellH
        w.width = cellW
        w.height = cellH
      })
    } else {
      // No chat (or chat is the only window): balanced grid
      const all = chatWindow ? [chatWindow, ...others] : others
      if (all.length === 0) return

      const { cols, rows } = computeGrid(all.length)
      const cellW = Math.floor(vw / cols)
      const cellH = Math.floor(vh / rows)
      all.forEach((w, i) => {
        const col = i % cols
        const row = Math.floor(i / cols)
        w.x = col * cellW
        w.y = row * cellH
        w.width = cellW
        w.height = cellH
      })
    }

    // Step 3: Rebuild windows array preserving IDs
    const nextZ = get().maxZIndex + 1
    const tiled = restored.map((w, i) => ({ ...w, zIndex: nextZ + i }))

    set({ windows: tiled, maxZIndex: nextZ + tiled.length })
  },
}))
