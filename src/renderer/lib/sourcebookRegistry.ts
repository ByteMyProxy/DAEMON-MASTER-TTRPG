// #255: the one accessor for the optional sourcebook hint table, filename-derived slugs and display names, and the
// pure upload-gate logic (S1). Hints only suggest; a book missing from the table imports under a derived slug.
import registryData from '@shared/data/sourcebook-registry.json';
import type { SourcebookRegistryEntry } from '@shared/types/sourcebook-registry';
import { RESERVED_IMPORT_NAMES } from '@shared/data/reservedSourceNames';
import { capCodePoints, projectFilenameText, stripInvisible } from '@shared/utils/displayText';
import { filenameToSlug } from './slugMatch';

/** Same rule as the server (`VectorizationService.SOURCE_NAME_REGEX`). */
export const SOURCE_NAME_REGEX = /^[a-z0-9-]{1,45}$/;

const SLUG_MAX = 45;
const DISPLAY_NAME_MAX_CODE_POINTS = 80;
const CORE_SLUG = 'cyberpunk-red';
const UNKNOWN_NAME = 'Unknown Sourcebook';

const HINTS: readonly SourcebookRegistryEntry[] = Object.freeze(registryData as SourcebookRegistryEntry[]);
const HINT_BY_SLUG: Record<string, SourcebookRegistryEntry> = Object.create(null);
for (const entry of HINTS) HINT_BY_SLUG[entry.slug] = entry;

export type MatchKind = 'exact' | 'contained';

export function registryHints(): readonly SourcebookRegistryEntry[] {
  return HINTS;
}

export function findHint(slug: string | null | undefined): SourcebookRegistryEntry | undefined {
  return typeof slug === 'string' ? HINT_BY_SLUG[slug] : undefined;
}

/**
 * Exact slug first; else the hint slugs contained in the normalised filename. F3: when several are contained, the Core
 * slug is dropped from the candidates; then the longest slug wins. No token-overlap matching.
 */
export function hintMatch(filename: string): { hint: SourcebookRegistryEntry; kind: MatchKind } | null {
  const normalized = filenameToSlug(filename);
  const exact = HINT_BY_SLUG[normalized];
  if (exact) return { hint: exact, kind: 'exact' };
  let contained = HINTS.filter(e => normalized.includes(e.slug));
  if (contained.length > 1) contained = contained.filter(e => e.slug !== CORE_SLUG);
  if (contained.length === 0) return null;
  const hint = contained.reduce((a, b) => (b.slug.length > a.slug.length ? b : a));
  return { hint, kind: 'contained' };
}

/** filenameToSlug cut to 45 characters on a hyphen boundary (a hyphen-less head is hard-cut), trailing '-' trimmed. */
function cutSlug(slug: string): string {
  if (slug.length <= SLUG_MAX) return slug;
  let head = slug.slice(0, SLUG_MAX);
  if (slug[SLUG_MAX] !== '-') {
    const lastHyphen = head.lastIndexOf('-');
    if (lastHyphen > 0) head = head.slice(0, lastHyphen);
  }
  return head.replace(/-+$/, '');
}

/** The hint's slug when the filename matches one, else the filename's slug; '' when invalid or reserved. */
export function deriveSlug(filename: string): { slug: string; hint: SourcebookRegistryEntry | null; kind: MatchKind | null } {
  const match = hintMatch(filename);
  if (match) return { slug: match.hint.slug, hint: match.hint, kind: match.kind };
  const slug = cutSlug(filenameToSlug(filename));
  const valid = SOURCE_NAME_REGEX.test(slug) && !RESERVED_IMPORT_NAMES.has(slug);
  return { slug: valid ? slug : '', hint: null, kind: null };
}

/** Case-preserving stem: one trailing `.md`, then one trailing `.pdf`, removed. */
function rawStem(name: string): string {
  return name.replace(/\.md$/i, '').replace(/\.pdf$/i, '');
}

/** Comparison key: strip one `.md` then one `.pdf`, lowercase. */
export function fileStem(name: string | null | undefined): string {
  return typeof name === 'string' ? rawStem(name).toLowerCase() : '';
}

/**
 * A1: the stem key of a staged file name or a stored filename, compared after the same projection the server applies
 * to `documents.filename` (`<original minus .pdf>.md`, strip, 120 code points), so both sides project identically.
 */
function stemKey(name: string): string {
  // Browsers percent-encode `"` in the multipart filename, so the stored name holds `%22` (epic #249 final review).
  return fileStem(projectFilenameText(name.replace(/\.pdf$/i, '.md').replace(/%22/g, '"')));
}

/**
 * Hint display name; else the filename stem with invisible characters stripped, `-`/`_` as spaces, capped at 80 code
 * points; else the source name; else a fixed fallback.
 */
export function displayNameFor(sourceName?: string | null, filename?: string | null): string {
  const hint = findHint(sourceName);
  if (hint) return hint.display_name;
  if (typeof filename === 'string') {
    const pretty = capCodePoints(stripInvisible(rawStem(filename)).replace(/[-_]/g, ' ').trim(), DISPLAY_NAME_MAX_CODE_POINTS).trim();
    if (pretty !== '') return pretty;
  }
  if (typeof sourceName === 'string' && sourceName !== '') return sourceName;
  return UNKNOWN_NAME;
}

// --- Upload gate (S1) ---

export type ListStatus = 'loading' | 'loaded' | 'failed';

/** What the upload form knows about the imported books; read only through `selectListState`. */
export interface ListState {
  status: ListStatus;
  items: readonly { source_name: string | null; filename?: string | null }[];
}

export interface Confirm {
  reason: 'replace' | 'core' | 'unverified';
  name: string;
}

export interface GateRow {
  slug: string;
  fileName: string;
  kind: MatchKind | null;
}

export interface PendingRow extends GateRow {
  /** The `rowConfirm` value the user ticked, or null. */
  confirmed: Confirm | null;
}

/**
 * The confirmation a row needs, first that applies: `unverified` (list failed, non-empty slug; fail-closed), `replace`
 * (an imported row with this source name and a different stem; a missing filename counts as different; A2: the first
 * such row in list order names it), `core` (a contained match onto the Core slug). Null when none is needed.
 */
export function rowConfirm(row: GateRow, list: ListState): Confirm | null {
  if (row.slug === '') return null;
  if (list.status === 'failed') return { reason: 'unverified', name: row.slug };
  const stem = stemKey(row.fileName);
  const other = list.items.find(item =>
    item.source_name === row.slug && (typeof item.filename !== 'string' || stemKey(item.filename) !== stem));
  if (other) return { reason: 'replace', name: displayNameFor(row.slug, other.filename) };
  if (row.kind === 'contained' && row.slug === CORE_SLUG) return { reason: 'core', name: row.slug };
  return null;
}

/** S1d: a tick counts only while it matches the confirmation the row needs now. */
export function isConfirmed(row: PendingRow, list: ListState): boolean {
  const needed = rowConfirm(row, list);
  if (needed === null) return true;
  return row.confirmed !== null && row.confirmed.reason === needed.reason && row.confirmed.name === needed.name;
}

export type BlockedCause = 'loading' | 'slug' | 'duplicate' | 'confirm';

/** A8: the first reason the pending rows cannot be uploaded, or null when they can. */
export function uploadBlockedCause(rows: readonly PendingRow[], list: ListState): BlockedCause | null {
  if (list.status === 'loading') return 'loading';
  if (rows.some(r => r.slug === '' || r.slug === '__custom' || !SOURCE_NAME_REGEX.test(r.slug))) return 'slug';
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.slug)) return 'duplicate';
    seen.add(r.slug);
  }
  if (rows.some(r => !isConfirmed(r, list))) return 'confirm';
  return null;
}

/** True when the pending rows cannot be uploaded (list not loaded, bad/duplicate slug, unticked confirmation). */
export function uploadBlocked(rows: readonly PendingRow[], list: ListState): boolean {
  return uploadBlockedCause(rows, list) !== null;
}
