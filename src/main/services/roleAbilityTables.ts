/**
 * #502: reads the tables of the Role Abilities that the app cannot ship: the classes of Team Members of an Exec (Core Rulebook PDF
 * p.156-158), who answers a Lawman's call (p.159-160), what each Operator rank gives a Fixer (p.161-162) and the DVs of a
 * Rockerboy's Charismatic Impact (#504, p.145) and what a Solo's Combat Awareness costs (#505, p.147). No LLM and no book
 * data here. A class that is not whole is left out; of the ranks there are all ten or none (#252).
 */
import { CATALOG_VALIDATORS, ROLE_ABILITY_LIMITS } from '../../shared/data/catalogGuards.js';
import { CYBERPUNK_ROLES, roleAbilityName } from '../../shared/types/character.js';
import { PRICE_CATEGORIES, TEAM_MEMBER_STATS, meaningNameKey, type AwarenessAbility, type AwarenessRow, type BackupRow, type ImpactRow, type OperatorRankRow, type RoleAbilityRow, type TeamMemberRow } from '../../shared/types/gamedata.js';
import { MAX_EVIDENCE_LINE_CHARS, SEPARATOR_ROW_RE, splitCells } from './extractorRules.js';

/** What a whole Core Rulebook gives: five classes, six groups of Backup, six bands of Operator, three audiences, six abilities of a Solo. */
export const CORE_ROLE_ABILITY_ROW_COUNT = 26;
const LIMITS = { lines: 400, chars: 6000, sections: 20 } as const;
const ROLLS = 6;

const PAGE_RE = /^#{1,6} Page \d{1,5}$/i;
/** The running header of these pages; it can stand in the middle of a class. */
const RUNNING_HEADER = 'gettingitdone';
const CLASS_RE = /^#{1,6} [^\w\n]{0,10}Company ([A-Za-z][A-Za-z ]{1,58})$/i;
const RANK_RE = /^(backup|operator)ranks?(\d{1,2})(?:(?:and|thru)(\d{1,2}))?$/;

/** The conversion's own marks (`recovery/`). */
const BLOCK_OPEN = '<!-- dm:block ';
const BLOCK_CLOSE = '<!-- /dm:block ';

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const fold = (s: string): string => s.replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const titleCase = (s: string): string => s.toLowerCase().split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
/** "1 1": the conversion splits a number. */
const num = (s: string | undefined): number => Number((s ?? 'x').replace(' ', ''));

interface Section { text: string; table: string[] }

/** The lines under a heading up to the next one; null when that is more than such a section can be: it is never cut. */
function sectionAfter(lines: readonly string[], start: number): Section | null {
  const text: string[] = [];
  const table: string[] = [];
  let chars = 0;
  let read = 0;
  let recovered = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    // Every line counts, also one that is left out: else a book of page headings is walked to its end for each section (CWE-407)
    if (line.length > MAX_EVIDENCE_LINE_CHARS || ++read > LIMITS.lines) return null;
    // A block rebuilt from a picture stands in the middle of a section: a credit, or a heading printed twice
    if (line.startsWith(BLOCK_OPEN)) recovered = true;
    if (recovered) {
      if (line.startsWith(BLOCK_CLOSE)) recovered = false;
      continue;
    }
    if (line.startsWith('#')) {
      if (PAGE_RE.test(line) || letters(line) === RUNNING_HEADER) continue;
      break;
    }
    if ((chars += line.length) > LIMITS.chars) return null;
    if (line.trim() === '') continue;
    (line.startsWith('|') ? table : text).push(line);
  }
  return { text: fold(text.join(' ')), table };
}

/** The text behind each of these labels ("<label> :"), wherever they stand, up to the next one. A label that is there twice is none. */
function labelled(text: string, labels: readonly string[]): Map<string, string> | null {
  const places: { label: string; at: number; end: number }[] = [];
  for (const label of labels) {
    for (const mark of [`${label} :`, `${label}:`]) {
      const at = text.indexOf(mark);
      if (at < 0) continue;
      if (text.includes(mark, at + 1) || places.some((p) => p.label === label)) return null;
      places.push({ label, at, end: at + mark.length });
    }
  }
  places.sort((a, b) => a.at - b.at);
  return new Map(places.map((p, i) => [p.label, text.slice(p.end, places[i + 1]?.at).replace(/[\s•·]{1,5}$/, '').trim()]));
}

/** No catalog row takes an empty name, so neither the class nor the band is there. */
const UNREADABLE: string[] = [''];
/** An artist's credit, or a label of Skills that nobody could read, which ran into the list. */
const RUN_IN_RE = / BY [A-Z]{2}|\bSkills at\b|\+ ?\d/;

/**
 * A comma list; commas in brackets belong to their entry. Brackets that do not match, a colon outside of them (a label nobody
 * knew ran into the list) and a credit make it unreadable.
 */
function listOf(text: string): string[] {
  if (RUN_IN_RE.test(text)) return UNREADABLE;
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') { if (--depth < 0) return UNREADABLE; }
    else if (text[i] === ':' && depth === 0) return UNREADABLE;
    else if (text[i] === ',' && depth === 0) { out.push(text.slice(from, i)); from = i + 1; }
  }
  if (depth !== 0) return UNREADABLE;
  return [...out, text.slice(from)].map((s) => s.trim().replace(/\(SP ?(\d) ?(\d)\)/, '(SP$1$2)'));
}

function statRows(table: readonly string[]): TeamMemberRow['stats'] | null {
  if (table.length !== ROLLS + 2 || !SEPARATOR_ROW_RE.test(table[1].trim())) return null;
  const [header, , ...body] = table.map((l) => splitCells(l).map((c) => c.trim()));
  if (header.map(letters).join('|') !== ['roll', ...TEAM_MEMBER_STATS.map(letters)].join('|')) return null;
  const rows = body.map((cells, i) => (cells.length === header.length && cells[0] === String(i + 1)
    ? Object.fromEntries(TEAM_MEMBER_STATS.map((s, n) => [s, num(cells[n + 1] || undefined)])) as TeamMemberRow['stats'][number] : null));
  return rows.every((r) => r !== null) ? rows : null;
}

const SKILL_LABELS = Array.from({ length: 10 }, (_, i) => `Skills at +${i + 1}`);

function teamMember(className: string, { text, table }: Section): TeamMemberRow | null {
  const found = labelled(text.replace(/Skills at ?\+ ?(?=\d)/g, 'Skills at +'), ['Cover Jobs', 'True Job', ...SKILL_LABELS, 'Cyberware', 'Gear']);
  const stats = statRows(table);
  const [job, cyberware, gear] = ['True Job', 'Cyberware', 'Gear'].map((l) => found?.get(l));
  if (!found || !stats || !job || !cyberware || !gear) return null;
  const skills: TeamMemberRow['skills'] = [];
  const roles: Pick<TeamMemberRow, 'role' | 'role_ability_rank'>[] = [];
  for (const [i, label] of SKILL_LABELS.entries()) {
    const list = found.get(label);
    if (list === undefined) continue;
    for (const entry of listOf(list)) {
      const role = CYBERPUNK_ROLES.find((r) => entry === `${roleAbilityName(r)} (${r} Role Ability)`);
      if (role) roles.push({ role, role_ability_rank: i + 1 });
      else skills.push({ name: entry.replace(/ ?\(x2\)$/, ''), level: i + 1 });
    }
  }
  if (roles.length > 1 || new Set(skills.map((s) => meaningNameKey(s.name))).size !== skills.length) return null;
  const cover = found.get('Cover Jobs');
  if (RUN_IN_RE.test(`${job} ${cover ?? ''}`)) return null;
  return { name: `Company ${titleCase(fold(className))}`, kind: 'team-member', job, ...(cover ? { cover } : {}), stats, skills, cyberware: listOf(cyberware), gear: listOf(gear), ...roles[0] };
}

const NUMBER = '(\\d ?\\d?)';
const GROUP_RE = new RegExp(`^Combat Number ?: ?${NUMBER} ?[•·] ?SP ?: ?${NUMBER} ?[•·] ?HP ?: ?${NUMBER} ?[•·] ?MOVE & BODY ?: ?${NUMBER} (?=[A-Z])`);
const WHO_RE = /^([A-Z][^.]{2,98}?) ?\. (?=[A-Z])/;
const COUNT_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ABLE_RE = /\bcan use their Combat Number for these Skills ?: ([^.]{1,600})\./;

/** How many come: the number the description begins with, else "One arrives", else a pair. */
function countOf(text: string): number {
  const first = COUNT_WORDS.indexOf(text.split(' ', 1)[0].toLowerCase()) + 1;
  return first || (/\bOne arrives\b/.test(text) ? 1 : /\bin pairs\b/.test(text) ? 2 : 0);
}

function backup(from: number, to: number, { text, table }: Section): BackupRow | null {
  const numbers = GROUP_RE.exec(text);
  const rest = numbers ? text.slice(numbers[0].length) : '';
  const who = WHO_RE.exec(rest);
  if (!numbers || !who || table.length > 0) return null;
  const [combat_number, sp, hp, both] = numbers.slice(1).map((n) => num(n.trim()));
  const said = rest.slice(who[0].length);
  const able = ABLE_RE.exec(said)?.[1];
  return {
    name: who[1], kind: 'backup', from, to, count: countOf(said), combat_number, sp, hp, move: both, body: both, text: said,
    ...(able ? { skills: listOf(able).map((s) => s.replace(/^and /, '')) } : {}),
  };
}

// Only the wordings listed here: a gap for other words would also take a "not" or another condition (#252).
const PERCENT_RE = /^If successful, you (?:can )?get (\d{1,2})% (?:more or less|less or more) than (?:the )?market price when (?:buying or selling|selling or buying)\.$/;
const EXTRA_RE = /^If successful, when you buy (\d{1,2}) or more of (?:the same|one) item, you (?:can )?get one more (?:of that item )?for free\.$/;
const JOB_RE = /^If successful, you (?:can )?negotiate the pay per person (?:for a Job )?up (\d{1,2})%\.$/;
const DOUBLE_RE = /^If successful, you (?:can negotiate to )?double the pay per person for a Dangerous Job\.$/;
const LATER_RE = /^If successful, when buying an? ([A-Z][A-Za-z ]{1,40}) item, you (?:can )?pay half now and half in (one|two|three|six) months?\./;
const CULTURES_RE = /\b(\d{1,2}) (?:other|additional) cultures? (?:in your area )?as well as (?:gaining a|a gaining|a) single language (?:(?:which )?you don't already know )?(?:associated with|of) (?:that|each) culture at Skill Level (\d{1,2})(?! ?\d)/;
const NEGATION_RE = /\b(?:not?|never|cannot|without)\b|n't\b/i;

function dealOf(text: string): OperatorRankRow['deal'] | null {
  const percent = PERCENT_RE.exec(text);
  if (percent) return { type: 'percent', percent: Number(percent[1]) };
  const extra = EXTRA_RE.exec(text);
  if (extra) return { type: 'extra_item', per: Number(extra[1]) };
  const job = JOB_RE.exec(text);
  if (job) return { type: 'job_pay', percent: Number(job[1]) };
  if (DOUBLE_RE.test(text)) return { type: 'job_pay', percent: 100, dangerous: true };
  const later = LATER_RE.exec(text);
  if (!later) return null;
  const categories = later[1].split(' or ').map((w) => PRICE_CATEGORIES.find((c) => c === w.toLowerCase().replace(/ /g, '_')));
  return categories.every((c) => c !== undefined) ? { type: 'half_later', categories, months: COUNT_WORDS.indexOf(later[2]) + 1 } : null;
}

function operator(from: number, to: number, { text, table }: Section): OperatorRankRow | null {
  const found = labelled(text, ['Contacts & Clients', 'Reach', 'Haggle', 'Grease']);
  const [contacts, haggle, grease] = ['Contacts & Clients', 'Haggle', 'Grease'].map((l) => found?.get(l));
  const deal = haggle ? dealOf(haggle) : null;
  if (!contacts || !haggle || !grease || !deal || table.length > 0) return null;
  const gain = CULTURES_RE.exec(grease.replace(/ \(\d{1,2} in total\)/, ''));
  if (gain && NEGATION_RE.test(grease.slice(0, gain.index))) return null;
  if (!gain && /\blanguages?\b|\bSkill Level\b/i.test(grease)) return null; // it gives one, and nobody knows how many
  return {
    name: `Operator Rank ${from === to ? from : `${from}-${to}`}`, kind: 'operator', from, to, contacts, haggle, deal, grease,
    ...(gain ? { grease_gain: { cultures: Number(gain[1]), language_level: Number(gain[2]) } } : {}),
  };
}

const IMPACT_START = 'rolling Charismatic Impact';
const IMPACT_RE = /^rolling Charismatic Impact \+ ?1d10 vs\.? (?:a )?DV ?(\d{1,2}) for a (Single [A-Z][a-z]{1,20}), (?:a )?DV ?(\d{1,2}) for a (Small Group) of up to (\d{1,3}),? or (?:a )?DV ?(\d{1,2}) for a (Huge Group)(?![A-Za-z])/;

/** #504: the one sentence with the DV for each audience; null when the line names the roll in other words. */
function impact(line: string): ImpactRow[] | null {
  const at = line.indexOf(IMPACT_START);
  const found = IMPACT_RE.exec(fold(line.slice(at, at + 400)));
  if (!found) return null;
  const [, one, single, few, small, upTo, many, huge] = found;
  return [
    { name: single, kind: 'impact', audience: 'single', dv: Number(one) },
    { name: small, kind: 'impact', audience: 'small', dv: Number(few), up_to: Number(upTo) },
    { name: huge, kind: 'impact', audience: 'huge', dv: Number(many) },
  ];
}

/** The heading the abilities stand under; the example box in front of it names some of them too. */
const AWARENESS_HEADING = 'combatawarenesssoloroleability';
/** Each ability by its heading, with what one step of it reads like. `each`: point by point. */
const AWARENESS: ReadonlyMap<string, { ability: AwarenessAbility; name: string; step: RegExp | 'once' | { each: RegExp } }> = new Map([
  ['damagedeflection', { ability: 'deflection', name: 'Damage Deflection', step: /^decrease the first damage you take this Round by (\d{1,2})$/i }],
  ['fumblerecovery', { ability: 'fumble', name: 'Fumble Recovery', step: 'once' }],
  ['initiativereaction', { ability: 'initiative', name: 'Initiative Reaction', step: { each: /\bEach point adds a \+ ?(\d{1,2}) to Initiative rolls\b/i } }],
  ['precisionattack', { ability: 'precision', name: 'Precision Attack', step: /^you add a \+ ?(\d{1,2}) to any Attacks made$/i }],
  ['spotweakness', { ability: 'weakness', name: 'Spot Weakness', step: { each: /\bEach point adds a \+ ?(\d{1,2}) to the damage\b/i } }],
  ['threatdetection', { ability: 'detection', name: 'Threat Detection', step: { each: /\bEach point adds a \+ ?(\d{1,2}) to any Perception Checks\b/i } }],
]);
const ONCE_RE = /\bFor (\d{1,2}) points, you ignore critical failures\b/i;
const ANY_STEP_RE = /\bFor \d{1,3} points?\b/gi;
const STEP_RE = /\bFor (\d{1,2}) points, ([^.]{1,80})\./gi;

/** #505: what one ability costs; null when its text says it in other words, or its steps do not go up evenly by 1. */
function awareness({ ability, name, step }: NonNullable<ReturnType<typeof AWARENESS.get>>, text: string): AwarenessRow | null {
  if (step === 'once') {
    const cost = Number(ONCE_RE.exec(text)?.[1] ?? 'x');
    return Number.isInteger(cost) ? { name, kind: 'awareness', ability, cost, max: 1 } : null;
  }
  const steps = [...text.matchAll(STEP_RE)];
  if (steps.length !== (text.match(ANY_STEP_RE) ?? []).length) return null; // a step in other words: nobody knows the highest one
  if (!(step instanceof RegExp)) return steps.length === 0 && step.each.exec(text)?.[1] === '1' ? { name, kind: 'awareness', ability, cost: 1 } : null;
  const cost = Number(steps[0]?.[1] ?? 'x');
  const even = steps.every(([, points, what], n) => Number(points) === cost * (n + 1) && Number(step.exec(what)?.[1]) === n + 1);
  return steps.length > 0 && even ? { name, kind: 'awareness', ability, cost, max: steps.length } : null;
}

/** Every whole class once, and the ranks of Backup and Operator, each all ten or none; the audiences and the abilities of a Solo likewise. */
export function parseRoleAbilities(markdown: string): RoleAbilityRow[] {
  const lines = markdown.split(/\r?\n/);
  const classes = new Map<string, TeamMemberRow>();
  const ranks: Record<'backup' | 'operator', { rows: (BackupRow | OperatorRankRow)[]; seen: number; broken: boolean }> = {
    backup: { rows: [], seen: 0, broken: false }, operator: { rows: [], seen: 0, broken: false },
  };
  let classesSeen = 0;
  let audiences: ImpactRow[] | null = null;
  let unclear = false; // #504: the sentence in other words, or twice with other numbers: nobody knows which counts (#252)
  const solo = new Map<AwarenessAbility, AwarenessRow>(); // #505
  let soloSeen = 0;
  let soloBroken = false;
  let underSolo = false;
  for (let i = 0; i < lines.length; i++) {
    if (!unclear && lines[i].length <= MAX_EVIDENCE_LINE_CHARS && lines[i].includes(IMPACT_START)) {
      const rows = impact(lines[i]);
      unclear = !rows?.every(CATALOG_VALIDATORS['role-abilities']) || (audiences !== null && JSON.stringify(audiences) !== JSON.stringify(rows));
      audiences = rows;
      continue;
    }
    if (!lines[i].startsWith('#') || lines[i].length > 200) continue;
    const className = CLASS_RE.exec(lines[i])?.[1];
    if (className !== undefined) {
      if (++classesSeen > LIMITS.sections) continue;
      const section = sectionAfter(lines, i);
      const row = section && teamMember(className, section);
      if (row && CATALOG_VALIDATORS['role-abilities'](row) && !classes.has(meaningNameKey(row.name))) classes.set(meaningNameKey(row.name), row);
      continue;
    }
    const heading = letters(lines[i]);
    if (heading === AWARENESS_HEADING) {
      underSolo = true;
      continue;
    }
    const of = underSolo && !soloBroken ? AWARENESS.get(heading) : undefined;
    if (of) {
      const section = ++soloSeen > LIMITS.sections ? null : sectionAfter(lines, i);
      const row = section && section.table.length === 0 ? awareness(of, section.text) : null;
      const before = solo.get(of.ability);
      if (!row || !CATALOG_VALIDATORS['role-abilities'](row) || (before && JSON.stringify(before) !== JSON.stringify(row))) soloBroken = true;
      else solo.set(of.ability, row);
      continue;
    }
    const rank = RANK_RE.exec(heading);
    if (!rank) continue;
    const kind = ranks[rank[1] as 'backup' | 'operator'];
    const [from, to] = [Number(rank[2]), Number(rank[3] ?? rank[2])];
    if (kind.broken || ++kind.seen > LIMITS.sections) continue;
    const section = sectionAfter(lines, i);
    const row = section && (rank[1] === 'backup' ? backup : operator)(from, to, section);
    if (!row || !CATALOG_VALIDATORS['role-abilities'](row) || from !== (kind.rows.at(-1)?.to ?? 0) + 1) kind.broken = true;
    else kind.rows.push(row);
  }
  const whole = (['backup', 'operator'] as const).flatMap((k) => (!ranks[k].broken && ranks[k].rows.at(-1)?.to === 10 ? ranks[k].rows : []));
  return [...classes.values(), ...whole, ...(unclear ? [] : audiences ?? []), ...(!soloBroken && solo.size === AWARENESS.size ? solo.values() : [])];
}
