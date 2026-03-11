import type { PersistedWindow } from '../state/windowManagerStore'
import { COMPONENT_DEFAULTS } from '../state/windowManagerStore'
import { DOCK_WIDTH } from './layout-constants'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LAYOUT_KEY = (campaignId: string) => `dm-layout-${campaignId}`

export function saveLayout(campaignId: string, windows: PersistedWindow[]): void {
  if (!UUID_RE.test(campaignId)) return
  try {
    localStorage.setItem(LAYOUT_KEY(campaignId), JSON.stringify(windows))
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

export function loadLayout(campaignId: string): PersistedWindow[] | null {
  if (!UUID_RE.test(campaignId)) return null
  try {
    const raw = localStorage.getItem(LAYOUT_KEY(campaignId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return null
    const validated = parsed
      .filter(isPersistedWindow)
      .map((v) => ({
        componentKey: v.componentKey,
        x: v.x,
        y: v.y,
        width: v.width,
        height: v.height,
        minimized: v.minimized,
        maximized: v.maximized,
        snappedTo: isValidSnapZone(v.snappedTo) ? v.snappedTo : null,
        restoreState: isValidRestoreState(v.restoreState) ? (v.restoreState ?? undefined) : undefined,
      }))
    return validated.length > 0 ? validated : null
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
