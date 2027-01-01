/**
 * #537: reads what the "Other Ways to Get Hurt" pages say with a number (Core Rulebook PDF p.181-182): fire, vacuum, electrocution,
 * radiation, exposure, falling, poisons and drugs, and what ramming does (p.193, #591). No LLM and no book data here: a table or sentence that is not whole gives no row (#252).
 */
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { HAZARD_INTENSITIES, HAZARD_KINDS, type HazardIntensity, type HazardKind, type HazardRow } from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

/** What a whole Core Rulebook gives: 3 fires, vacuum, electrocution, 2 radiation zones, exposure, falling, 3 poisons, 3 drugs, ramming. */
export const CORE_HAZARD_ROW_COUNT = 16;

const HEADING_RE = /^#{1,6} (.{1,200})$/;
const PAGE_RE = /^Page \d{1,5}$/i;
const DIRECT_RE = /^(\d{1,2}) damage direct to HP$/i;
const DIRECT_DICE_RE = /^(\d{1,2}d\d{1,2}) damage direct to HP$/i;
const DV_RE = /^(?:DV ?)?(\d{1,2})$/i;

/** Sentences on text with single spaces; every run is bounded. */
const VACUUM_RE = /\bAsphyxiating in space\b[^.]{0,80}? (\d{1,2}d\d{1,2}) in damage[^.]{0,60} INT, REF,? and DEX\b/i;
const SHOCK_RE = /\belectrocuted, you immediately take (\d{1,2}d\d{1,2}) damage\b/i;
const HOT_RE = /(?<!extremely )\bhot zone ?, you are treated as being (\w{4,8}) On Fire\b/i;
const EXTREME_RE = /\bextremely hot zone\b[^.]{0,80} treated as being (\w{4,8}) On Fire\b/i;
const EXPOSURE_RE = /\bextreme elements will deal (\d{1,2}d\d{1,2}) damage directly to your HP at the end of each day\b/i;
const EDGE_RE = /\bedge or ledge is nearby\b[^.]{0,120} DV ?(\d{1,2}) Athletics Check\b/i;
const LANDING_RE = /\bfall (\d{1,3}) ?m\/yds or more take (\d{1,2}d\d{1,2}) damage for every (\d{1,3}) ?m\/yds\b[^.]{0,120} DV ?(\d{1,2}) Athletics Check\b/i;
const CYBERLEG_RE = /\bCyberlegs do nothing\b[^.]{0,120} greater than (\d{1,3}) ?m\/yds\b/i;

const CRASH_RE = /\bboth your vehicle and the pedestrian\b[^.]{0,80} take (\d{1,2}d\d{1,2}) damage, and everyone involved in the crash\b[^.]{0,120} suffers the ([A-Za-z][A-Za-z' -]{1,60}) Critical Injury\b/i;
const JUMP_RE = /\bramming vehicle on foot\b[^.]{0,80} DV ?(\d{1,2}) Check to dodge with DEX \+ Evasion\b/i;

const INTENSITY_BY_ADVERB: ReadonlyMap<string, HazardIntensity> = new Map([['mildly', 'mild'], ['strongly', 'strong'], ['deadly', 'deadly']]);
const title = (s: string): string => s[0].toUpperCase() + s.slice(1);

/** The three intensities of the table under this heading, or none. */
function tableRows(table: readonly string[], kind: 'fire' | 'poison' | 'drug'): HazardRow[] {
  if (table.length !== 5 || table.some((l) => l.length > MAX_EVIDENCE_LINE_CHARS) || !SEPARATOR_ROW_RE.test(table[1].trim())) return [];
  const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.replace(/\s+/g, ' ').trim()));
  const checked = kind !== 'fire';
  if (!/^intensity$/i.test(header[0]) || header.length !== (checked ? 4 : 3) || !/^effect$/i.test(header.at(-1)!) || (checked && !/Resist Torture ?\/ ?Drugs DV$/i.test(header[2]))) return [];
  const rows = body.map((cells): HazardRow | null => {
    const intensity = HAZARD_INTENSITIES.find((i) => i === cells[0].toLowerCase());
    if (!intensity || cells.length !== header.length) return null;
    const base = { name: `${title(kind)} (${title(intensity)})`, intensity };
    const effect = cells.at(-1)!;
    if (kind === 'fire') return { ...base, kind, damage: Number(DIRECT_RE.exec(effect)?.[1]) };
    const dv = Number(DV_RE.exec(cells[2])?.[1]);
    return kind === 'poison' ? { ...base, kind, dv, dice: DIRECT_DICE_RE.exec(effect)?.[1] ?? '' } : { ...base, kind, dv, effect };
  });
  const whole = rows.filter((r): r is HazardRow => r !== null && CATALOG_VALIDATORS.hazards(r));
  return new Set(whole.map((r) => 'intensity' in r && r.intensity)).size === HAZARD_INTENSITIES.length ? whole : [];
}

const tableKind = (heading: string): 'fire' | 'poison' | 'drug' | null => {
  const words = heading.replace(/[^a-z ]/gi, '').trim().toLowerCase();
  return words === 'being on fire' ? 'fire' : words === 'poisons' ? 'poison' : words === 'drugs' ? 'drug' : null;
};

/** What one paragraph says, by kind. */
function sentenceRows(line: string): HazardRow[] {
  const rows: HazardRow[] = [];
  const vacuum = VACUUM_RE.exec(line);
  if (vacuum) rows.push({ name: 'Vacuum', kind: 'vacuum', dice: vacuum[1] });
  const shock = SHOCK_RE.exec(line);
  if (shock) rows.push({ name: 'Electrocution', kind: 'electrocution', dice: shock[1] });
  const [hot, extreme] = [HOT_RE, EXTREME_RE].map((re) => INTENSITY_BY_ADVERB.get(re.exec(line)?.[1].toLowerCase() ?? ''));
  if (hot && extreme) rows.push({ name: 'Radiation (Hot Zone)', kind: 'radiation', zone: 'hot', as: hot }, { name: 'Radiation (Extremely Hot Zone)', kind: 'radiation', zone: 'extreme', as: extreme });
  const exposure = EXPOSURE_RE.exec(line);
  if (exposure) rows.push({ name: 'Exposure', kind: 'exposure', dice: exposure[1] });
  return rows;
}

/** Falling takes two paragraphs: the edge, and the landing with the limit of the Cyberlegs. */
function fallRow(lines: readonly string[]): HazardRow[] {
  const find = (re: RegExp) => lines.map((l) => re.exec(l)).find((m) => m !== null);
  const [edge, landing, legs] = [find(EDGE_RE), find(LANDING_RE), find(CYBERLEG_RE)];
  if (!edge || !landing || !legs) return [];
  return [{ name: 'Falling', kind: 'fall', edge_dv: Number(edge[1]), from: Number(landing[1]), dice: landing[2], per: Number(landing[3]), landing_dv: Number(landing[4]), cyberleg_limit: Number(legs[1]) }];
}

/** Ramming takes two paragraphs as well: the crash, then the dodge. */
function ramRow(lines: readonly string[]): HazardRow[] {
  const find = (re: RegExp) => lines.map((l) => re.exec(l)).find((m) => m !== null);
  const [crash, jump] = [find(CRASH_RE), find(JUMP_RE)];
  return crash && jump ? [{ name: 'Ramming', kind: 'ram', dice: crash[1], dodge_dv: Number(jump[1]), injury: crash[2].trim() }] : [];
}

/** Every row once, from the first place that has it whole. */
export function parseHazards(markdown: string): HazardRow[] {
  const lines = markdown.split('\n');
  const found = new Map<HazardKind, HazardRow[]>();
  const take = (rows: readonly HazardRow[]): void => {
    const [first] = rows;
    if (first && !found.has(first.kind) && rows.every((r) => CATALOG_VALIDATORS.hazards(r))) found.set(first.kind, [...rows]);
  };
  const falls: string[] = [];
  const crashes: string[] = [];
  let under: 'fire' | 'poison' | 'drug' | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].length > MAX_EVIDENCE_LINE_CHARS) continue;
    const heading = HEADING_RE.exec(lines[i])?.[1].trim();
    if (heading !== undefined) {
      if (!PAGE_RE.test(heading)) under = tableKind(heading);
      continue;
    }
    if (lines[i].startsWith('|')) {
      let end = i + 1;
      while (end < lines.length && lines[end].startsWith('|')) end++;
      if (under) take(tableRows(lines.slice(i, end), under));
      i = end - 1;
      continue;
    }
    if (/\b(?:involved in the crash|ramming vehicle on foot)\b/i.test(lines[i])) {
      crashes.push(lines[i].replace(/\s+/g, ' '));
      if (crashes.length > 2) crashes.shift();
      take(ramRow(crashes));
      continue;
    }
    if (!/hot zone|extreme elements|electrocuted|Asphyxiating|ledge|m\/yds/i.test(lines[i])) continue;
    const text = lines[i].replace(/\s+/g, ' ');
    const said = sentenceRows(text);
    for (const kind of HAZARD_KINDS) take(said.filter((r) => r.kind === kind));
    if (!found.has('fall')) {
      falls.push(text);
      if (falls.length > 4) falls.shift(); // the paragraphs of one section stand together
      take(fallRow(falls));
    }
  }
  return HAZARD_KINDS.flatMap((k) => found.get(k) ?? []);
}
