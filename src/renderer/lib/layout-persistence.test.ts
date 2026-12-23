import { describe, it, expect, beforeEach, vi } from 'vitest'
import { COMPONENT_DEFAULTS } from '../state/windowManagerStore'
import type { LayoutSnapshot } from '../state/windowManagerStore'

// Populate COMPONENT_DEFAULTS with a known entry for testing
beforeEach(() => {
  // Reset COMPONENT_DEFAULTS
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

  // Mock window dimensions
  vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 768 })

  // Mock localStorage
  const store: Record<string, string> = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v },
    removeItem: (k: string) => { delete store[k] },
  })
})

// Dynamic imports after mocks are set up
async function getUtils() {
  const mod = await import('./layout-persistence')
  return mod
}

describe('validateBounds', () => {
  it('clamps x to 0 minimum', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'chat', x: -100, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null })
    expect(result.x).toBe(0)
  })

  it('clamps x so window stays on screen (x <= vw - minWidth)', async () => {
    const { validateBounds } = await getUtils()
    // vw=1280, minWidth=320 → max x = 960
    const result = validateBounds({ componentKey: 'chat', x: 1200, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null })
    expect(result.x).toBeLessThanOrEqual(1280 - 320)
  })

  it('clamps y to 0 minimum', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'chat', x: 80, y: -50, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null })
    expect(result.y).toBe(0)
  })

  it('clamps width to minWidth minimum', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'chat', x: 80, y: 80, width: 100, height: 700, minimized: false, maximized: false, snappedTo: null })
    expect(result.width).toBe(320)
  })

  it('clamps width to canvas width maximum (vw - DOCK_WIDTH)', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'chat', x: 80, y: 80, width: 9999, height: 700, minimized: false, maximized: false, snappedTo: null })
    // vw=1280, DOCK_WIDTH=96 → canvasW = 1184
    expect(result.width).toBe(1184)
  })

  it('clamps height to minHeight minimum', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'chat', x: 80, y: 80, width: 480, height: 50, minimized: false, maximized: false, snappedTo: null })
    expect(result.height).toBe(400)
  })

  it('clamps height to vh - 40 maximum', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'chat', x: 80, y: 80, width: 480, height: 9999, minimized: false, maximized: false, snappedTo: null })
    expect(result.height).toBe(728) // 768 - 40
  })

  it('uses fallback minWidth 400 for unknown componentKey', async () => {
    const { validateBounds } = await getUtils()
    const result = validateBounds({ componentKey: 'unknown', x: 80, y: 80, width: 100, height: 300, minimized: false, maximized: false, snappedTo: null })
    expect(result.width).toBe(400)
  })

  it('passes through valid in-bounds window unchanged', async () => {
    const { validateBounds } = await getUtils()
    const pw = { componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null }
    const result = validateBounds(pw)
    expect(result).toEqual(pw)
  })
})

describe('loadLayout', () => {
  it('returns null when no data in localStorage', async () => {
    const { loadLayout } = await getUtils()
    expect(loadLayout('campaign-123')).toBeNull()
  })

  it('returns null for invalid JSON', async () => {
    const { loadLayout } = await getUtils()
    localStorage.setItem('dm-layout-campaign-123', 'not-json{{')
    expect(loadLayout('campaign-123')).toBeNull()
  })

  it('returns null for non-object/non-array JSON', async () => {
    const { loadLayout } = await getUtils()
    localStorage.setItem('dm-layout-campaign-123', JSON.stringify(42))
    expect(loadLayout('campaign-123')).toBeNull()
  })

  it('filters out entries with unknown componentKey', async () => {
    const { loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-000000000123'
    const data = [
      { componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null },
      { componentKey: 'unknown-app', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null },
    ]
    localStorage.setItem(`dm-layout-${id}`, JSON.stringify(data))
    const result = loadLayout(id)
    expect(result!.windows).toHaveLength(1)
    expect(result!.windows[0].componentKey).toBe('chat')
  })

  it('filters out entries with NaN numeric fields', async () => {
    const { loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-000000000123'
    const data = [{ componentKey: 'chat', x: 'foo', y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null }]
    localStorage.setItem(`dm-layout-${id}`, JSON.stringify(data))
    expect(loadLayout(id)).toBeNull()
  })

  it('filters out entries with missing boolean fields', async () => {
    const { loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-000000000123'
    const data = [{ componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, snappedTo: null }]
    localStorage.setItem(`dm-layout-${id}`, JSON.stringify(data))
    expect(loadLayout(id)).toBeNull()
  })

  it('strips extra properties from valid entries', async () => {
    const { loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-000000000123'
    const data = [{ componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null, __proto__: null, injected: 'evil' }]
    localStorage.setItem(`dm-layout-${id}`, JSON.stringify(data))
    const result = loadLayout(id)
    expect(result!.windows[0]).not.toHaveProperty('injected')
  })

  it('returns valid entries correctly', async () => {
    const { loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-000000000123'
    const data = [{ componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: true, maximized: false, snappedTo: 'left' }]
    localStorage.setItem(`dm-layout-${id}`, JSON.stringify(data))
    const result = loadLayout(id)
    expect(result!.windows).toHaveLength(1)
    expect(result!.windows[0].minimized).toBe(true)
    expect(result!.windows[0].snappedTo).toBe('left')
  })
})

describe('saveLayout', () => {
  it('writes serialized windows to localStorage', async () => {
    const { saveLayout, loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-0000000000ab'
    const windows = [{ componentKey: 'chat', x: 100, y: 200, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null }]
    saveLayout(id, { windows, tabGroups: [] })
    const result = loadLayout(id)
    expect(result!.windows).toHaveLength(1)
    expect(result!.windows[0].x).toBe(100)
  })

  it('does not throw on localStorage quota error', async () => {
    const { saveLayout } = await getUtils()
    vi.stubGlobal('localStorage', {
      setItem: () => { throw new Error('QuotaExceededError') },
      getItem: () => null,
    })
    expect(() => saveLayout('campaign-abc', { windows: [], tabGroups: [] })).not.toThrow()
  })
})

describe('tab group persistence', () => {
  it('round-trips a single tab group', async () => {
    const { saveLayout, loadLayout } = await getUtils()
    const campaignId = '00000000-0000-0000-0000-000000000001'
    const snapshot: LayoutSnapshot = {
      windows: [
        { componentKey: 'chat', x: 0, y: 0, width: 400, height: 500, minimized: false, maximized: false, snappedTo: null },
        { componentKey: 'combat', x: 10, y: 10, width: 600, height: 400, minimized: false, maximized: false, snappedTo: null },
      ],
      tabGroups: [{ windowIndices: [0, 1], activeIndex: 1 }],
    }
    saveLayout(campaignId, snapshot)
    const loaded = loadLayout(campaignId)
    expect(loaded).not.toBeNull()
    expect(loaded!.windows).toHaveLength(2)
    expect(loaded!.tabGroups).toHaveLength(1)
    expect(loaded!.tabGroups[0].windowIndices).toEqual([0, 1])
    expect(loaded!.tabGroups[0].activeIndex).toBe(1)
  })

  it('migrates old bare-array format to LayoutSnapshot', async () => {
    const { loadLayout } = await getUtils()
    const campaignId = '00000000-0000-0000-0000-000000000002'
    const oldFormat = [
      { componentKey: 'chat', x: 0, y: 0, width: 400, height: 500, minimized: false, maximized: false, snappedTo: null },
    ]
    localStorage.setItem(`dm-layout-${campaignId}`, JSON.stringify(oldFormat))
    const loaded = loadLayout(campaignId)
    expect(loaded).not.toBeNull()
    expect(loaded!.windows).toHaveLength(1)
    expect(loaded!.tabGroups).toEqual([])
  })

  it('rejects tab groups with out-of-bounds indices', async () => {
    const { loadLayout } = await getUtils()
    const campaignId = '00000000-0000-0000-0000-000000000003'
    const malformed = {
      windows: [
        { componentKey: 'chat', x: 0, y: 0, width: 400, height: 500, minimized: false, maximized: false, snappedTo: null },
      ],
      tabGroups: [{ windowIndices: [0, 5], activeIndex: 0 }], // index 5 is out of bounds
    }
    localStorage.setItem(`dm-layout-${campaignId}`, JSON.stringify(malformed))
    const loaded = loadLayout(campaignId)
    expect(loaded).not.toBeNull()
    // Tab group with out-of-bounds index (5 >= 1) is dropped by isPersistedTabGroup
    expect(loaded!.tabGroups).toEqual([])
  })

  it('drops a window whose key is only an inherited name', async () => {
    const { loadLayout } = await getUtils()
    const campaignId = '00000000-0000-0000-0000-000000000004'
    const win = { x: 0, y: 0, width: 400, height: 500, minimized: false, maximized: false, snappedTo: null }
    localStorage.setItem(`dm-layout-${campaignId}`, JSON.stringify([{ ...win, componentKey: 'constructor' }, { ...win, componentKey: 'chat' }]))
    expect(loadLayout(campaignId)?.windows.map((w) => w.componentKey) ?? []).not.toContain('constructor')
  })
})
