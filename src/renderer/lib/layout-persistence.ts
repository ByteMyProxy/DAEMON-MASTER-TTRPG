import type { PersistedWindow, PersistedTabGroup, LayoutSnapshot } from '../state/windowManagerStore'
import { COMPONENT_DEFAULTS } from '../state/windowManagerStore'
import { DOCK_WIDTH } from './layout-constants'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LAYOUT_KEY = (campaignId: string) => `dm-layout-${campaignId}`

export function saveLayout(campaignId: string, snapshot: LayoutSnapshot): void {
  if (!UUID_RE.test(campaignId)) return
  try {
    localStorage.setItem(LAYOUT_KEY(campaignId), JSON.stringify(snapshot))
  } catch {
    // Quota exceeded or private browsing — fail silently
  }
}

function isValidSnapZone(v: unknown): v is 'left' | 'right' | null {
  return v === null || v === 'left' || v === 'right'
}

function isValidRestoreState(
  v: unknown
): v is { x: number; y: number; width: number; height: number } | undefined {
  if (v === undefined || v === null) return true
  if (typeof v !== 'object' || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.x === 'number' && Number.isFinite(o.x) &&
    typeof o.y === 'number' && Number.isFinite(o.y) &&
    typeof o.width === 'number' && Number.isFinite(o.width) && o.width > 0 &&
    typeof o.height === 'number' && Number.isFinite(o.height) && o.height > 0
  )
}

function isPersistedTabGroup(v: unknown, windowCount: number): v is PersistedTabGroup {
  if (typeof v !== 'object' || v === null) return false
  const obj = v as Record<string, unknown>
  if (!Array.isArray(obj.windowIndices) || obj.windowIndices.length === 0) return false
  if (!obj.windowIndices.every(
    (i: unknown) => typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < windowCount
  )) return false
  if (typeof obj.activeIndex !== 'number' || !Number.isInteger(obj.activeIndex)) return false
  if (obj.activeIndex < 0 || obj.activeIndex >= (obj.windowIndices as number[]).length) return false
  return true
}

/**
 * Type guard: validates a single parsed entry has the correct shape and
 * its componentKey exists in COMPONENT_DEFAULTS. Also serves as the
 * unknown-key filter — entries with unrecognized componentKeys are dropped.
 */
function isPersistedWindow(v: unknown): v is PersistedWindow {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.componentKey === 'string' &&
    o.componentKey in COMPONENT_DEFAULTS &&
    typeof o.x === 'number' && Number.isFinite(o.x) &&
    typeof o.y === 'number' && Number.isFinite(o.y) &&
    typeof o.width === 'number' && Number.isFinite(o.width) &&
    typeof o.height === 'number' && Number.isFinite(o.height) &&
    typeof o.minimized === 'boolean' &&
    typeof o.maximized === 'boolean'
  )
}

export function loadLayout(campaignId: string): LayoutSnapshot | null {
  if (!UUID_RE.test(campaignId)) return null
  try {
    const raw = localStorage.getItem(LAYOUT_KEY(campaignId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)

    // Migration branch A: old format — bare PersistedWindow[]
    if (Array.isArray(parsed)) {
      const windows = parsed.filter(isPersistedWindow).map((v) => ({
        componentKey: v.componentKey,
        x: v.x, y: v.y, width: v.width, height: v.height,
        minimized: v.minimized, maximized: v.maximized,
        snappedTo: isValidSnapZone(v.snappedTo) ? v.snappedTo : null,
        restoreState: isValidRestoreState(v.restoreState) ? (v.restoreState ?? undefined) : undefined,
        history: Array.isArray(v.history) ? v.history.filter((r: unknown): r is string => typeof r === 'string') : undefined,
        historyIndex: typeof v.historyIndex === 'number' && Number.isInteger(v.historyIndex) && v.historyIndex >= -1 ? v.historyIndex : undefined,
      }))
      return windows.length > 0 ? { windows, tabGroups: [] } : null
    }

    // Migration branch B: new format — LayoutSnapshot object
    if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as Record<string, unknown>).windows)) {
      const p = parsed as Record<string, unknown>
      const windows = (p.windows as unknown[]).filter(isPersistedWindow).map((v) => ({
        componentKey: v.componentKey,
        x: v.x, y: v.y, width: v.width, height: v.height,
        minimized: v.minimized, maximized: v.maximized,
        snappedTo: isValidSnapZone(v.snappedTo) ? v.snappedTo : null,
        restoreState: isValidRestoreState(v.restoreState) ? (v.restoreState ?? undefined) : undefined,
        history: Array.isArray(v.history) ? v.history.filter((r: unknown): r is string => typeof r === 'string') : undefined,
        historyIndex: typeof v.historyIndex === 'number' && Number.isInteger(v.historyIndex) && v.historyIndex >= -1 ? v.historyIndex : undefined,
      }))
      if (windows.length === 0) return null
      const tabGroups = Array.isArray(p.tabGroups)
        ? (p.tabGroups as unknown[]).filter((g) => isPersistedTabGroup(g, windows.length))
            .map((g) => g as PersistedTabGroup)
        : []
      return { windows, tabGroups }
    }

    return null
  } catch {
    return null
  }
}

export function validateBounds(pw: PersistedWindow): PersistedWindow {
  const canvasW = window.innerWidth - DOCK_WIDTH // canvas width (excludes dock)
  const vh = window.innerHeight - 40 // 40px TopBar
  const defaults = COMPONENT_DEFAULTS[pw.componentKey]
  const minW = defaults?.minWidth ?? 400
  const minH = defaults?.minHeight ?? 300
  return {
    ...pw,
    width: Math.min(Math.max(pw.width, minW), canvasW),
    height: Math.min(Math.max(pw.height, minH), vh),
    x: Math.min(Math.max(pw.x, 0), canvasW - minW),
    y: Math.min(Math.max(pw.y, 0), vh - minH),
  }
}
