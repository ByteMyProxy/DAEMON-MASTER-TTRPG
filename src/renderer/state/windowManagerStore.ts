import { create } from 'zustand'
import { DOCK_WIDTH } from '../lib/layout-constants'

export type SnapZone = 'left' | 'right' | null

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
}

interface WindowManagerStore {
  windows: WindowState[]
  maxZIndex: number
  openWindow: (componentKey: string, initialProps?: Record<string, unknown>) => void
  closeWindow: (id: string) => void
  focusWindow: (id: string) => void
  moveWindow: (id: string, x: number, y: number) => void
  resizeWindow: (id: string, width: number, height: number) => void
  minimizeWindow: (id: string) => void
  restoreWindow: (id: string) => void
  maximizeWindow: (id: string) => void
  snapWindow: (id: string, zone: 'left' | 'right') => void
  restoreLayout: (persisted: PersistedWindow[]) => void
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

export const useWindowManagerStore = create<WindowManagerStore>((set, get) => ({
  windows: [],
  maxZIndex: 100,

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
    const safeProps =
      initialProps && allowedProps && allowedProps.length > 0
        ? Object.fromEntries(
            Object.entries(initialProps).filter(([k]) => allowedProps.includes(k))
          )
        : undefined

    // De-duplication: if a window with this componentKey already exists, focus it and
    // update its initialProps so components can react to navigation changes (e.g. tab switching)
    const existing = get().windows.find((w) => w.componentKey === componentKey)
    if (existing) {
      const nextZ = get().maxZIndex + 1
      set((s) => ({
        maxZIndex: nextZ,
        windows: s.windows.map((w) =>
          w.id === existing.id
            ? {
                ...w,
                zIndex: nextZ,
                minimized: false,
                focused: true,
                ...(safeProps !== undefined ? { initialProps: safeProps } : {}),
              }
            : { ...w, focused: false }
        ),
      }))
      return
    }

    const nextZ = get().maxZIndex + 1
    const offset = get().windows.length * 24

    set((s) => ({
      maxZIndex: nextZ,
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
          zIndex: nextZ,
          minimized: false,
          maximized: false,
          focused: true,
          snappedTo: null,
          initialProps: safeProps,
        },
      ],
    }))
  },

  closeWindow(id) {
    set((s) => ({ windows: s.windows.filter((w) => w.id !== id) }))
  },

  focusWindow(id) {
    const nextZ = get().maxZIndex + 1
    set((s) => ({
      maxZIndex: nextZ,
      windows: s.windows.map((w) => ({
        ...w,
        focused: w.id === id,
        zIndex: w.id === id ? nextZ : w.zIndex,
        minimized: w.id === id ? false : w.minimized,
      })),
    }))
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
                width: window.innerWidth - DOCK_WIDTH,
                height: window.innerHeight - 40, // 40px for TopBar
                restoreState: { x: w.x, y: w.y, width: w.width, height: w.height },
              }
            : w
        ),
      }))
    }
  },

  snapWindow(id, zone) {
    const vw = window.innerWidth - DOCK_WIDTH // canvas width (excludes dock)
    const vh = window.innerHeight - 40 // 40px for TopBar
    const half = Math.floor(vw / 2)

    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === id
          ? {
              ...w,
              snappedTo: zone,
              maximized: false,
              x: zone === 'left' ? 0 : half,
              y: 0,
              width: half,
              height: vh,
              // Snapshot pre-snap geometry only if not already in a constrained state
              restoreState: w.snappedTo === null && !w.maximized
                ? { x: w.x, y: w.y, width: w.width, height: w.height }
                : w.restoreState,
            }
          : w
      ),
    }))
  },

  restoreLayout(persisted) {
    if (persisted.length === 0) return
    const baseZ = 100
    const windows: WindowState[] = persisted.map((pw, i) => {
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
        width: pw.width,
        height: pw.height,
        minWidth: defaults.minWidth,
        minHeight: defaults.minHeight,
        zIndex: baseZ + i,
        minimized: pw.minimized,
        maximized: pw.maximized,
        focused: false,
        snappedTo: pw.snappedTo,
        restoreState: pw.restoreState,
      }
    })
    set({ windows, maxZIndex: baseZ + persisted.length })
  },
}))
