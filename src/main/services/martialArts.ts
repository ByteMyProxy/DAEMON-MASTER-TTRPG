/**
 * #527: reads what the Martial Arts Special Moves need and do (Core Rulebook PDF p.179-181) that a rule must know: the form, the DV or the
 * STAT minimum, the injuries, the extra ablation. No LLM and no book data here: a move with anything unclear gives no row (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SPECIAL_MOVES, SPECIAL_MOVE_IDS, type SpecialMoveId } from '../../shared/combat/specialMoves.js';
import type { SpecialMoveRow } from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS } from './extractorRules.js';

/** What a whole Core Rulebook gives. */
export const CORE_SPECIAL_MOVE_COUNT = SPECIAL_MOVE_IDS.length;

const HEADING_RE = /^#{1,6} (.{1,200})$/;
const REGION_RE = /^forms and special moves$/;
/** Page numbers, and the running title between two pages: no headings of the text. */
const PAGE_RE = /^page \d{1,5}$/;
const RUNNING_TITLE = 'friday night firefight';
/** The region is three pages; a heading that is neither a form, a move nor known noise ends the move before it, not the region. */
const MAX_REGION_LINES = 400;
/** A book names the section once, a contents page or an errata a second time; every further heading would read the same lines again (CWE-407). */
const MAX_REGIONS = 10;
const NUMBER_WORDS: ReadonlyMap<string, number> = new Map(['one', 'two', 'three', 'four', 'five', 'six'].map((w, i) => [w, i + 1]));

const DV_RE = /\bbeat a DV ?(\d{1,2})\b/gi;
const STAT_RE = /\b(WILL|MOVE) (\d{1,2}) or higher\b/g;
const INJURY_RE = /\bsuffers? the ([A-Z][a-z]{1,20}(?: [A-Z][a-z]{1,20}){0,2}) Critical Injury\b/g;
const ABLATE_RE = /\bworn armor ablated by an additional (\w{1,10}) points?\b/gi;
const MOVED_RE = /\bmoved at least (\d{1,2}) ?m\b/gi;
const REACH_RE = /\bup to (\d{1,2}) ?m\b/gi;

/** A heading as it reads: the arrows of the layout and its mixed case taken out. */
const plain = (text: string): string => text.replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** The only value the text gives, whatever number of times; undefined when there is none or they differ. */
function only(text: string, re: RegExp): string | undefined {
  const found = new Set([...text.matchAll(re)].map((m) => m[1]));
  return found.size === 1 ? [...found][0] : undefined;
}

function rowOf(move: SpecialMoveId, form: string, text: string): SpecialMoveRow | null {
  const { name, needs } = SPECIAL_MOVES[move];
  const row: Record<string, unknown> = { name, move, form };
  for (const need of needs) {
    if (need === 'dv') row.dv = Number(only(text, DV_RE));
    else if (need === 'requires') {
      const stats = [...text.matchAll(STAT_RE)];
      if (stats.length !== 1) return null;
      row.requires = { stat: stats[0][1], min: Number(stats[0][2]) };
    } else if (need === 'ablate') {
      const amount = only(text, ABLATE_RE)?.toLowerCase();
      row.ablate = amount === undefined ? undefined : NUMBER_WORDS.get(amount) ?? Number(amount);
    } else if (need === 'moved') row.moved = Number(only(text, MOVED_RE));
    else if (need === 'reach') row.reach = Number(only(text, REACH_RE));
    else if (need === 'injury') {
      // The plain strike comes first, the one at the head second
      const names = [...text.matchAll(INJURY_RE)].map((m) => m[1]);
      if (names.length !== (needs.includes('head_injury') ? 2 : 1)) return null;
      row.injury = names[0];
      if (names.length === 2) row.head_injury = names[1];
    }
  }
  return CATALOG_VALIDATORS['special-moves'](row) ? row : null;
}

/**
 * The rows of the first region that has any. The conversion can move the end of a move in front of the first form: such a paragraph is taken only
 * for the one move whose own text breaks off, and only when exactly one paragraph outside every section has all it lacks.
 */
export function parseSpecialMoves(markdown: string): SpecialMoveRow[] {
  const lines = markdown.split('\n');
  for (let i = 0, tried = 0; i < lines.length && tried < MAX_REGIONS; i++) {
    if (lines[i].length > 220 || !REGION_RE.test(plain(HEADING_RE.exec(lines[i])?.[1] ?? ''))) continue;
    tried++;
    const rows = parseRegion(lines.slice(i + 1, i + 1 + MAX_REGION_LINES));
    if (rows.length > 0) return rows;
  }
  return [];
}

function parseRegion(lines: readonly string[]): SpecialMoveRow[] {
  const forms = new Map(Object.values(SPECIAL_MOVES).map((m) => [m.form.toLowerCase(), m.form]));
  const moves = new Map(SPECIAL_MOVE_IDS.map((id) => [plain(SPECIAL_MOVES[id].name), id]));
  const sections = new Map<SpecialMoveId, { form: string; text: string[] } | null>();
  const loose: string[] = [];
  let form: string | null = null;
  let current: string[] | null = null;
  for (const line of lines) {
    if (line.length > MAX_EVIDENCE_LINE_CHARS) { current = null; continue; }
    const heading = HEADING_RE.exec(line)?.[1];
    if (heading === undefined) {
      const text = line.replace(/\s+/g, ' ').trim();
      if (current) current.push(text);
      else if (form === null && text !== '') loose.push(text);
      continue;
    }
    const title = plain(heading);
    if (PAGE_RE.test(title) || title === RUNNING_TITLE) continue;
    current = null;
    const move = moves.get(title);
    if (move === undefined) { form = forms.get(title) ?? (form === null ? null : ''); continue; }
    if (sections.has(move) || form !== SPECIAL_MOVES[move].form) { sections.set(move, null); continue; } // printed twice, or under another form
    current = [];
    sections.set(move, { form, text: current });
  }
  return SPECIAL_MOVE_IDS.flatMap((move) => {
    const section = sections.get(move);
    if (!section) return [];
    const text = section.text.join(' ');
    const row = rowOf(move, section.form, text);
    if (row) return [row];
    if (!SPECIAL_MOVES[move].needs.includes('ablate') || [DV_RE, ABLATE_RE].some((re) => text.search(re) >= 0)) return [];
    const tails = loose.filter((t) => only(t, DV_RE) !== undefined && only(t, ABLATE_RE) !== undefined);
    const whole = tails.length === 1 ? rowOf(move, section.form, tails[0]) : null;
    return whole ? [whole] : [];
  });
}
