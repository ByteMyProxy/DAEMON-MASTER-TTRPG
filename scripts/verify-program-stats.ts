#!/usr/bin/env node
// #261 TIER 1 #5: independent comparison of extracted program stats with the program tables of a PDF-derived
// markdown file. It parses the Black ICE and combat program tables itself (it never imports the extractor's table
// pass), so a bug there cannot hide in both.
//
// Usage (paths must lie under the current directory):
//   npx tsx scripts/verify-program-stats.ts <pdf-markdown.md> <extracted-programs.json> [--secondary <programs.json>]
// <extracted-programs.json> is a JSON array of program rows, or an object with a `programs` array (the
// GET /api/sourcebooks/:id/items?category=programs answer). --secondary diffs are reported only and never change
// the exit code.
// Exit 0 only when the markdown yields the 27 Core Rulebook combat programs (4 booster, 3 defender, 8 attacker,
// 12 black_ice) and every one of them is present once in the extracted rows with the same type, the rule slot_cost
// (Core Rulebook p.371: Black ICE 2, other programs 1) and the same PER/SPD/ATK/DEF/REZ.
import fs from 'fs';
import { fileURLToPath } from 'url';
import { confinedPath } from '../src/main/services/sourcebooks/dirs.js';

export type CombatType = 'booster' | 'defender' | 'attacker' | 'black_ice';
export interface PdfProgramRow {
  name: string;
  type: CombatType;
  stats: { per?: number; spd?: number; atk: number; def: number; rez: number };
  recovered: boolean;
}

export const EXPECTED_COUNTS: Readonly<Record<CombatType, number>> = { booster: 4, defender: 3, attacker: 8, black_ice: 12 };
const STAT_KEYS = ['per', 'spd', 'atk', 'def', 'rez'] as const;
const BLOCK_OPEN = /^<!-- dm:block [0-9a-f]{16} [0-9a-f]{64} -->$/;
const BLOCK_CLOSE = /^<!-- \/dm:block [0-9a-f]{16} -->$/;
const SEPARATOR = /^\|(?:\s*:?-+:?\s*\|)+$/;
const MAX_LINE = 20000;

/** Name fold for matching: trademark signs, Unicode compatibility forms, whitespace, case. */
export function foldName(name: string): string {
  return name.replace(/[®™©℠]/g, '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function cellsOf(line: string): string[] {
  const t = line.trim();
  return t.slice(1, t.endsWith('|') ? -1 : undefined).split('|').map(c => c.trim());
}

function typeOfClass(cls: string): CombatType | undefined {
  const c = cls.toLowerCase();
  if (c.includes('black ice')) return 'black_ice';
  if (c.includes('attacker')) return 'attacker';
  if (c.includes('defender')) return 'defender';
  if (c.includes('booster')) return 'booster';
  return undefined;
}

/**
 * Every combat-program row of every `| Name | Class | ... ATK | DEF | REZ ...|` table (with or without PER/SPD).
 * The Class cell may carry "Icon: ..." (recovered #273 rows); Docling's repeated-cell Icon rows are skipped.
 * A row with an empty name, an unknown class or a stat cell that is not 1-3 digits (PER/SPD too for Black ICE) is
 * skipped.
 */
export function parseProgramTables(markdown: string): PdfProgramRow[] {
  const lines = markdown.split('\n');
  const rows: PdfProgramRow[] = [];
  let inBlock = false;
  let cols: Map<string, number> | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (BLOCK_OPEN.test(line)) { inBlock = true; cols = null; continue; }
    if (BLOCK_CLOSE.test(line)) { inBlock = false; cols = null; continue; }
    if (!line.startsWith('|') || line.length > MAX_LINE) { cols = null; continue; }
    if (SEPARATOR.test(line)) continue;
    const cells = cellsOf(line);
    const header = cells.map(c => c.toLowerCase());
    if (['name', 'class', 'atk', 'def', 'rez'].every(k => header.includes(k)) && SEPARATOR.test((lines[i + 1] ?? '').trim())) {
      cols = new Map(header.map((h, k) => [h, k] as [string, number]).reverse()); // first column of a name wins
      continue;
    }
    if (!cols) continue;
    if (cells.length > 1 && cells.every(c => c === cells[0])) continue; // repeated-cell Icon row
    const at = (k: string) => { const idx = cols!.get(k); return idx === undefined ? '' : (cells[idx] ?? ''); };
    const name = at('name');
    const cls = at('class').split(/\bIcon\s*:/i)[0].trim();
    const type = typeOfClass(cls);
    if (!name || !type) continue;
    const num = (k: string): number | undefined => (/^\d{1,3}$/.test(at(k)) ? Number(at(k)) : undefined);
    const [per, spd, atk, def, rez] = STAT_KEYS.map(num);
    if (atk === undefined || def === undefined || rez === undefined) continue;
    if (type === 'black_ice' && (per === undefined || spd === undefined)) continue;
    const stats: PdfProgramRow['stats'] = type === 'black_ice' ? { per, spd, atk, def, rez } : { atk, def, rez };
    rows.push({ name, type, stats, recovered: inBlock });
  }
  return rows;
}

/** One row per folded name: a plain (non-recovered) row first, else the first row. Names whose copies differ are listed. */
export function expectedPrograms(rows: PdfProgramRow[]): { programs: PdfProgramRow[]; pdfConflicts: string[] } {
  const groups = new Map<string, PdfProgramRow[]>();
  for (const r of rows) {
    const k = foldName(r.name);
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  const programs: PdfProgramRow[] = [];
  const pdfConflicts: string[] = [];
  for (const g of groups.values()) {
    programs.push(g.find(r => !r.recovered) ?? g[0]);
    const sigs = new Set(g.map(r => `${r.type}|${STAT_KEYS.map(k => r.stats[k] ?? '').join('|')}`));
    if (sigs.size > 1) pdfConflicts.push(g[0].name);
  }
  return { programs, pdfConflicts };
}

export { safe };

export interface ComparisonResult {
  lines: string[];
  mismatches: number;
  missing: string[];
  extra: string[];
  countsOk: boolean;
}

const fmt = (v: unknown) => (v === undefined ? '-' : String(v));
/** Printable text: C0/C1 controls and bidi/format characters (Trojan Source) become '_'. */
const safe = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '_').slice(0, 200);
/** Input files larger than this are refused (fixed error text). */
const MAX_INPUT_BYTES = 64 * 1024 * 1024;

function readInput(file: string): string {
  const p = confinedPath(process.cwd(), file);
  if (fs.statSync(p).size > MAX_INPUT_BYTES) throw new Error('input too large');
  return fs.readFileSync(p, 'utf-8');
}

/** Compare extracted rows with the expected PDF programs. Pure: no I/O. */
export function compare(expected: PdfProgramRow[], extracted: unknown[]): ComparisonResult {
  const byKey = new Map<string, Array<Record<string, unknown>>>();
  for (const r of extracted) {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) continue;
    const rec = r as Record<string, unknown>;
    if (typeof rec.name !== 'string') continue;
    const k = foldName(rec.name);
    const g = byKey.get(k);
    if (g) g.push(rec); else byKey.set(k, [rec]);
  }
  const lines: string[] = [];
  const missing: string[] = [];
  let mismatches = 0;
  const counts: Record<CombatType, number> = { booster: 0, defender: 0, attacker: 0, black_ice: 0 };
  const expectedKeys = new Set<string>();
  for (const e of expected) {
    counts[e.type]++;
    expectedKeys.add(foldName(e.name));
    const want = { type: e.type, slot_cost: e.type === 'black_ice' ? 2 : 1, ...e.stats };
    const wantText = `type=${want.type} slot_cost=${want.slot_cost} ${STAT_KEYS.map(k => `${k}=${fmt(e.stats[k])}`).join(' ')}`;
    const got = byKey.get(foldName(e.name)) ?? [];
    if (got.length === 0) {
      missing.push(e.name);
      lines.push(`MISSING ${safe(e.name)} expected ${wantText}`);
      continue;
    }
    const row = got[0];
    const st = (typeof row.stats === 'object' && row.stats !== null ? row.stats : {}) as Record<string, unknown>;
    const gotText = `type=${fmt(row.type)} slot_cost=${fmt(row.slot_cost)} ${STAT_KEYS.map(k => `${k}=${fmt(st[k])}`).join(' ')}`;
    const ok = got.length === 1 && row.type === want.type && row.slot_cost === want.slot_cost
      && STAT_KEYS.every(k => st[k] === e.stats[k]);
    if (!ok) mismatches++;
    lines.push(`${ok ? 'OK' : 'MISMATCH'} ${safe(e.name)} ${ok ? wantText : `expected ${wantText} got ${safe(gotText)}${got.length > 1 ? ` (${got.length} rows)` : ''}`}`);
  }
  const extra: string[] = [];
  for (const [k, g] of byKey) {
    const t = g[0].type;
    if (!expectedKeys.has(k) && typeof t === 'string' && t in EXPECTED_COUNTS) extra.push(String(g[0].name));
  }
  const countsOk = (Object.keys(EXPECTED_COUNTS) as CombatType[]).every(t => counts[t] === EXPECTED_COUNTS[t]);
  lines.push(`EXPECTED_COUNTS booster=${counts.booster} defender=${counts.defender} attacker=${counts.attacker} black_ice=${counts.black_ice} ${countsOk ? 'OK' : 'WRONG'}`);
  lines.push(`MISMATCHES ${mismatches}`);
  lines.push(`MISSING ${missing.length > 0 ? missing.map(safe).join(', ') : 'none'}`);
  lines.push(`EXTRA ${extra.length > 0 ? extra.map(safe).join(', ') : 'none'}`);
  return { lines, mismatches, missing, extra, countsOk };
}

function readJsonRows(file: string): unknown[] {
  const parsed: unknown = JSON.parse(readInput(file));
  if (Array.isArray(parsed)) return parsed;
  if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { programs?: unknown }).programs)) {
    return (parsed as { programs: unknown[] }).programs;
  }
  throw new Error('extracted rows: expected a JSON array or an object with a programs array');
}

function main(argv: string[]): number {
  const [mdFile, rowsFile, flag, secondaryFile] = argv;
  if (!mdFile || !rowsFile || (flag !== undefined && (flag !== '--secondary' || !secondaryFile))) {
    console.error('usage: verify-program-stats <pdf-markdown.md> <extracted-programs.json> [--secondary <programs.json>]');
    return 2;
  }
  const markdown = readInput(mdFile);
  const { programs, pdfConflicts } = expectedPrograms(parseProgramTables(markdown));
  for (const n of pdfConflicts) console.log(`PDF_CONFLICT ${safe(n)} (copies in the markdown differ; plain copy used)`);
  const result = compare(programs, readJsonRows(rowsFile));
  for (const l of result.lines) console.log(l);
  if (secondaryFile) {
    const secondary = compare(programs, readJsonRows(secondaryFile));
    for (const l of secondary.lines) console.log(`SECONDARY ${l}`);
  }
  return result.mismatches === 0 && result.missing.length === 0 && result.countsOk ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch {
    // Fixed text: a parse error message can quote file content
    console.error('verify-program-stats: cannot read the inputs (paths must be under the current directory, at most 64 MiB; JSON must be valid)');
    process.exitCode = 2;
  }
}
