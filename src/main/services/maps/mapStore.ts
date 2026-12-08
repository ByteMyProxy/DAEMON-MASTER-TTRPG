// #50 (plan .omc/02_plans/resolved/issue-50.md Phase 1): paths of the rendered map crops,
// `<mapsDir>/<pdf_sha>/<region_id>.png`. Every function takes `mapsDir` explicitly; the sha and region id are
// 64 lowercase hex and every path is built with `confinedPath`, so no caller value can leave `mapsDir`.
// `sweepOrphans` is Phase 2.
import fs from 'fs';
import type Database from 'better-sqlite3';
import { SHA256_RE } from '../recovery/types.js';
import { confinedPath } from '../sourcebooks/dirs.js';
import type { OcrClaims } from '../recovery/ocr/ocrStore.js';

function assertHex64(value: string): void {
  if (typeof value !== 'string' || !SHA256_RE.test(value)) throw new Error('maps: invalid id');
}

/** `<mapsDir>/<sha>`; throws unless `sha` is 64 lowercase hex. */
export function mapDir(mapsDir: string, sha: string): string {
  assertHex64(sha);
  return confinedPath(mapsDir, sha);
}

/** `<mapsDir>/<sha>/<regionId>.png`; throws unless both ids are 64 lowercase hex. */
export function mapPngPath(mapsDir: string, sha: string, regionId: string): string {
  assertHex64(regionId);
  return confinedPath(mapDir(mapsDir, sha), `${regionId}.png`);
}

/** Removes `<mapsDir>/<sha>/` and everything in it. Never throws: an invalid sha or a failed removal logs a fixed line. */
export function removeMapsFor(mapsDir: string, sha: string): void {
  try {
    fs.rmSync(mapDir(mapsDir, sha), { recursive: true, force: true });
  } catch {
    console.warn('[maps] could not remove map files');
  }
}

/**
 * Removes every `<mapsDir>/<sha>/` no `documents` row references (Phase M). Entirely synchronous, so no import can
 * commit between the check and the removal: per entry `lstatSync` (only a real directory named 64 lowercase hex;
 * symlinks and other names are ignored), then the reference query is re-run right before `rmSync`. #437: a sha the
 * pdfStore still retains (`claims.refcount(sha) > 0`) is kept, and so is every sha when no refcount is given
 * (fail-closed, like `sweepOrphanOcr`). Never throws.
 */
export function sweepOrphans(mapsDir: string, db: { getDatabase(): Database.Database }, claims: OcrClaims = {}): void {
  const retained = (sha: string): boolean => (typeof claims?.refcount === 'function' ? claims.refcount(sha) > 0 : true);
  let names: string[];
  try {
    names = fs.readdirSync(mapsDir);
  } catch {
    return;
  }
  try {
    const referenced = db.getDatabase().prepare('SELECT 1 FROM documents WHERE pdf_source_hash = ? LIMIT 1');
    for (const name of names) {
      if (!SHA256_RE.test(name)) continue;
      let dir: string;
      try {
        dir = mapDir(mapsDir, name);
        if (!fs.lstatSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      if (referenced.get(name) !== undefined || retained(name)) continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        console.warn('[maps] could not remove orphan map files');
      }
    }
  } catch {
    console.warn('[maps] orphan sweep failed');
  }
}
