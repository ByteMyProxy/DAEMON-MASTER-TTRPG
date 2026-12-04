// #339 (plan .omc/02_plans/resolved/issue-339.md A3a, A8-A10): the one cleaner, caps and area enum for map legend
// data, shared by the map pass (write side), the maps route and the GM context (read side) and the renderer.
import { capCodePoints, stripInvisible } from './displayText.js';
import type { MapMarker } from '../types/maps.js';

/** At most this many markers carry legend fields (A5, A9). */
export const MAP_MAX_LEGEND = 100;
/** `name` cap in code points, after `cleanMapText` (A9). */
export const MAP_LEGEND_NAME_MAX = 60;
/** `near` cap in code points, after `cleanMapText` (A9). */
export const MAP_NEAR_MAX = 40;
/** Marker `label` cap in code points (the `deriveMapMeta` cap). */
export const MAP_MARKER_LABEL_MAX = 16;
/** Only a marker whose label has this shape keeps legend fields on read (A10). */
export const LEGEND_LABEL_RE = /^(\d{1,3}[a-z]?|[A-Z])$/;

/** The coarse position of a marker within the extent of the map's markers (A8). Never compass words. */
export const MAP_AREAS = [
  'top left', 'top', 'top right', 'left', 'centre', 'right', 'bottom left', 'bottom', 'bottom right',
] as const;
export type MapArea = typeof MAP_AREAS[number];

const CONTROL_SPACE_RE = /[\t\n\r\v\f]/g;
const LONE_SURROGATE_RE = /\p{Cs}/gu;
const WHITESPACE_RUN_RE = /\s+/g;

/**
 * A3a: tabs and newlines to a space (so `#1\tName` keeps its word break), lone surrogates removed, `stripInvisible`
 * (NFKC, controls, bidi, zero-width, tags, U+2028/9), whitespace runs collapsed, trimmed. Linear and idempotent.
 */
export function cleanMapText(s: string): string {
  return stripInvisible(s.replace(CONTROL_SPACE_RE, ' ').replace(LONE_SURROGATE_RE, ''))
    .replace(WHITESPACE_RUN_RE, ' ')
    .trim();
}

/** Write side (milestone note 1): clean, cap at `max` code points, then trim, so the result survives `parseMapMarkers`. */
export function cleanAndCap(s: string, max: number): string {
  return capCodePoints(cleanMapText(s), max).trim();
}

function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function cleanString(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string' || v === '' || codePoints(v) > max) return undefined;
  return cleanMapText(v) === v ? v : undefined;
}

const AREA_SET: ReadonlySet<string> = new Set(MAP_AREAS);

/**
 * A10: the one reader of `markers_json`. A marker needs a string label of 1-16 code points and finite x, y (clamped
 * to 0..1). Legend fields survive only on a marker-shaped label; each is dropped on its own (never repaired) when it
 * is the wrong type, over its cap, empty, changed by `cleanMapText`, a page outside 1..9999 or an unknown area.
 * Malformed JSON or a non-array gives `[]`.
 */
export function parseMapMarkers(json: string): MapMarker[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: MapMarker[] = [];
  for (const raw of parsed as unknown[]) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const m = raw as Record<string, unknown>;
    const { label, x, y } = m;
    if (typeof label !== 'string' || label === '' || codePoints(label) > MAP_MARKER_LABEL_MAX) continue;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const marker: MapMarker = { label, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    if (LEGEND_LABEL_RE.test(label)) {
      const name = cleanString(m.name, MAP_LEGEND_NAME_MAX);
      if (name !== undefined) marker.name = name;
      const page = m.ref_page;
      if (typeof page === 'number' && Number.isInteger(page) && page >= 1 && page <= 9999) marker.ref_page = page;
      const near = cleanString(m.near, MAP_NEAR_MAX);
      if (near !== undefined) marker.near = near;
      if (typeof m.area === 'string' && AREA_SET.has(m.area)) marker.area = m.area as MapArea;
    }
    out.push(marker);
  }
  return out;
}
