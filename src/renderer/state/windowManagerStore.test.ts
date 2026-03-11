import { describe, it, expect, beforeEach } from 'vitest'
import { useWindowManagerStore, COMPONENT_DEFAULTS } from './windowManagerStore'

beforeEach(() => {
  // Reset store state between tests
  useWindowManagerStore.setState({ windows: [], maxZIndex: 100 })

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

    useWindowManagerStore.getState().restoreLayout(persisted)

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

    useWindowManagerStore.getState().restoreLayout(persisted)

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

    useWindowManagerStore.getState().restoreLayout(persisted)

    const { windows } = useWindowManagerStore.getState()
    expect(windows.every((w) => w.focused === false)).toBe(true)
  })

  it('correctly sets maxZIndex to baseZ + window count', () => {
    const persisted = [
      { componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null },
      { componentKey: 'combat', x: 200, y: 200, width: 800, height: 600, minimized: false, maximized: false, snappedTo: null as null },
    ]

    useWindowManagerStore.getState().restoreLayout(persisted)

    expect(useWindowManagerStore.getState().maxZIndex).toBe(102) // baseZ(100) + 2
  })

  it('restores minimized state', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 80, y: 80, width: 480, height: 700,
      minimized: true,
      maximized: false,
      snappedTo: null as null,
    }]

    useWindowManagerStore.getState().restoreLayout(persisted)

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

    useWindowManagerStore.getState().restoreLayout(persisted)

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

    useWindowManagerStore.getState().restoreLayout(persisted)

    expect(useWindowManagerStore.getState().windows[0].snappedTo).toBe('left')
  })

  it('uses COMPONENT_DEFAULTS for title and min dimensions', () => {
    const persisted = [{
      componentKey: 'chat',
      x: 80, y: 80, width: 480, height: 700,
      minimized: false, maximized: false, snappedTo: null as null,
    }]

    useWindowManagerStore.getState().restoreLayout(persisted)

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

    useWindowManagerStore.getState().restoreLayout(persisted)

    const win = useWindowManagerStore.getState().windows[0]
    expect(win.minWidth).toBe(400)
    expect(win.minHeight).toBe(300)
  })

  it('does nothing when passed an empty array', () => {
    useWindowManagerStore.getState().restoreLayout([])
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
    useWindowManagerStore.getState().restoreLayout(persisted)

    const { windows } = useWindowManagerStore.getState()
    expect(windows).toHaveLength(1)
    expect(windows[0].componentKey).toBe('combat')
  })
})
