import { describe, it, expect, beforeEach, vi } from 'vitest'
import { COMPONENT_DEFAULTS } from '../state/windowManagerStore'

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
    // vw=1280, DOCK_WIDTH=76 → canvasW = 1204
    expect(result.width).toBe(1204)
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

  it('returns null for non-array JSON', async () => {
    const { loadLayout } = await getUtils()
    localStorage.setItem('dm-layout-campaign-123', JSON.stringify({ componentKey: 'chat' }))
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
    expect(result).toHaveLength(1)
    expect(result![0].componentKey).toBe('chat')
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
    expect(result![0]).not.toHaveProperty('injected')
  })

  it('returns valid entries correctly', async () => {
    const { loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-000000000123'
    const data = [{ componentKey: 'chat', x: 80, y: 80, width: 480, height: 700, minimized: true, maximized: false, snappedTo: 'left' }]
    localStorage.setItem(`dm-layout-${id}`, JSON.stringify(data))
    const result = loadLayout(id)
    expect(result).toHaveLength(1)
    expect(result![0].minimized).toBe(true)
    expect(result![0].snappedTo).toBe('left')
  })
})

describe('saveLayout', () => {
  it('writes serialized windows to localStorage', async () => {
    const { saveLayout, loadLayout } = await getUtils()
    const id = '00000000-0000-0000-0000-0000000000ab'
    const windows = [{ componentKey: 'chat', x: 100, y: 200, width: 480, height: 700, minimized: false, maximized: false, snappedTo: null as null }]
    saveLayout(id, windows)
    const result = loadLayout(id)
    expect(result).toHaveLength(1)
    expect(result![0].x).toBe(100)
  })

  it('does not throw on localStorage quota error', async () => {
    const { saveLayout } = await getUtils()
    vi.stubGlobal('localStorage', {
      setItem: () => { throw new Error('QuotaExceededError') },
      getItem: () => null,
    })
    expect(() => saveLayout('campaign-abc', [])).not.toThrow()
  })
})
