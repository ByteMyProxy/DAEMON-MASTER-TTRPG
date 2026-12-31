/**
 * #637: reads the three street encounter tables (Core Rulebook PDF p.418-426) from the text of the book. No LLM and no book data here. An entry is
 * a range, a title and prose; its last bracket says which stat blocks they are and what is different about them, the prose says how many and what
 * a second roll decides. What is not said clearly stays out of the fields and in `text`, for the GM (#252).
 */
import { CATALOG_VALIDATORS, ENCOUNTER_LIMITS, isEncounterChange, isEncounterSize } from '../../shared/data/catalogGuards.js';
import { ENCOUNTER_TABLES, type EncounterGroup, type EncounterOutcome, type EncounterRow, type EncounterTable } from '../../shared/types/gamedata.js';
import type { GroupSize } from '../../shared/combat/encounterGroup.js';
import { MAX_EVIDENCE_LINE_CHARS } from './extractorRules.js';

/** Invented caps: the book has about twenty entries in a table. */
const MAX_ENTRIES = 100;
const MAX_MENTIONS = 16;
/** Far more than a row holds; `fitting` then says that there is more. */
const MAX_CHANGES = 100;

const TABLE_RE = /^#{1,6} (daytime|evening|midnight) encounters in\b/i;
const PAGE_RE = /^#{1,6} Page \d{1,5}$/i;
const ENTRY_RE = /^(?:- )?\((\d{1,2})(?:-(\d{2,3}|\d))?\) ([^:]{1,120}): (.+)$/;
const CREDIT_RE = /^BY [A-Z .'-]{2,60}$/;
/** What the last bracket of an entry says: a block, a page with one, or somebody else from the table. */
const PEOPLE_RE = /\buse (?:a |\d|[A-Z[])|\bsee [^()]{1,60} on pg\b|\broll again\b/i;

type Change = NonNullable<EncounterGroup['changes']>[number];

/** Single spaces, no trademark signs, no blank in front of a sign or inside a bracket. */
const tidy = (line: string): string => line.replace(/&amp;/g, '&').replace(/[®™©℠]/g, ' ').replace(/\s+/g, ' ').replace(/ ([;:,.)/])/g, '$1').replace(/([(/]) /g, '$1').trim();

/** The outermost brackets, from `(` to `)`; one that is never closed runs to the end. */
function brackets(text: string): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  let [depth, from] = [0, 0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(' && depth++ === 0) from = i;
    else if (text[i] === ')' && depth > 0 && --depth === 0) found.push({ from, to: i + 1 });
  }
  return depth > 0 ? [...found, { from, to: text.length }] : found;
}

/** An entry while its lines are put together. Only the new text is looked through for each line, since a book can cut an entry into very many (CWE-407). */
interface OpenEntry {
  table: EncounterTable; from: number; to: number; title: string; text: string;
  /** How many brackets are open, and where the last outer one began. */
  depth: number; bracket: number;
  /** Its last bracket names the people: what follows is not part of it. */
  closed: boolean;
}
function append(entry: OpenEntry, more: string): void {
  let at = entry.text.length;
  entry.text += more;
  let end = -1;
  for (; at < entry.text.length; at++) {
    if (entry.text[at] === '(' && entry.depth++ === 0) entry.bracket = at;
    else if (entry.text[at] === ')' && entry.depth > 0 && --entry.depth === 0) end = at;
  }
  entry.closed = entry.depth === 0 && end !== -1 && /^\.?$/.test(entry.text.slice(end + 1)) && PEOPLE_RE.test(entry.text.slice(entry.bracket, end + 1));
}

// ── The bracket ──────────────────────────────────────────────────────────────

const NUMBERS: ReadonlyMap<string, number> = new Map(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].map((w, i) => [w, i + 1]));
const numberOf = (word: string): number | undefined => (/^\d{1,2}$/.test(word) ? Number(word) : word === 'single' ? 1 : NUMBERS.get(word));

const items = (list: string): string[] => list.split(/, and |, & |, | and /).map((i) => i.replace(/^(?:an?|the|some) /i, '').trim()).filter(Boolean);
const added = (item: string): Change => {
  const skill = /^(.{1,60}) Skill Base of (\d{1,2})$/i.exec(item);
  return skill ? { kind: 'skill', skill: skill[1], base: Number(skill[2]) } : { kind: 'add', item };
};

/** One instruction of the list; anything that is not a plain one is a note. */
function changesOf(clause: string): Change[] {
  const note: Change[] = [{ kind: 'note', text: clause }];
  if (/\bof your choice\b|\bas desired\b/i.test(clause)) return note;
  const [, verb = '', rest = ''] = /^(replace|remove|add|swap) (.+)$/i.exec(clause) ?? [];
  switch (verb.toLowerCase()) {
    case 'remove': return items(rest).map((item) => ({ kind: 'remove', item }));
    case 'add': return items(rest).map(added);
    case 'swap': {
      const m = /^(.{1,60}) Skill for (.{1,60}) Skill$/i.exec(rest);
      return m ? [{ kind: 'swap_skill', skill: m[1], with: m[2] }] : note;
    }
    case 'replace': {
      const out: Change[] = [];
      let old: string[] = []; // "A and B with C": both go
      for (const part of rest.split(' and ')) {
        const at = part.indexOf(' with ');
        if (at === -1) { old.push(part); continue; }
        const instead = items(part.slice(at + 6))[0] ?? '';
        for (const item of [...old, part.slice(0, at)]) out.push(...items(item).map((i): Change => ({ kind: 'replace', item: i, with: instead })));
        old = [];
      }
      return out.length === 0 ? note : [...out, ...old.flatMap(items).map(added)];
    }
    default: return note;
  }
}

/** "6 X", "a number of X equal to half the players and 2 Y", or just the name. */
function blocksOf(use: string): EncounterGroup[] {
  const shared = /^a number of (.{1,80}?) (equal to .{1,60}?)(?: and (.{1,80}))?$/i.exec(use);
  if (shared) return [{ block: shared[1], ...sized(shareIn(shared[2])) }, ...(shared[3] ? blocksOf(shared[3]) : [])];
  const [, word = '', name = ''] = /^(\w{1,6}) (.+)$/.exec(use) ?? [];
  const count = numberOf(word.toLowerCase());
  return [count === undefined ? { block: use } : { block: name, size: { count } }];
}

interface Group extends EncounterGroup {
  /** Trauma Team and the like come as they are. */
  team?: true;
}

function groupsOf(bracket: string): Group[] {
  const clauses = bracket.replace(/ on pg\.? ?\d{1,4}\b/gi, '').replace(/: ?(?=use )/gi, ';')
    .split(/;|\.(?= |$)/).flatMap((c) => c.split(/(?:,? and |, )(?=(?:add|remove|replace|swap|keep) )/i)).map((c) => c.trim()).filter(Boolean);
  const out: Group[] = [];
  let current: Group[] = [];
  clauses.forEach((clause, i) => {
    if (out.length > ENCOUNTER_LIMITS.groups) return; // more than a row holds: none of them is used
    const starts = (c: string | undefined): boolean => c !== undefined && /^(?:use|see) |^roll again\b/i.test(c);
    if (starts(clauses[i + 1]) && !/^(?:replace|remove|add|swap|keep|use|see) /i.test(clause)) return; // a label
    if (starts(clause)) {
      const label = i > 0 && !/^(?:replace|remove|add|swap|keep|use|see) /i.test(clauses[i - 1]) ? { name: clauses[i - 1] } : {};
      const [, verb, rest] = /^(\w+) (.+)$/.exec(clause)!;
      current = verb.toLowerCase() === 'roll' ? [{ reroll: true, ...label }]
        : verb.toLowerCase() === 'see' ? [{ block: rest.split(' for ')[0], ...label, team: true }]
        : blocksOf(rest).map((g) => ({ ...g, ...label }));
      out.push(...current);
      return;
    }
    const some = /^(.+) to (\w{1,5}) of them$/i.exec(clause);
    const few = some && numberOf(some[2].toLowerCase());
    if (few && current[0]?.block !== undefined) { // only some of them get it: they are a group of their own
      const { size: _all, team: _team, ...same } = current[0];
      out.push({ ...same, size: { count: few }, changes: [...(same.changes ?? []), ...changesOf(some![1])] });
      return;
    }
    const changes = changesOf(clause);
    for (const g of current) if (g.block !== undefined && (g.changes?.length ?? 0) < MAX_CHANGES) g.changes = [...(g.changes ?? []), ...changes.slice(0, MAX_CHANGES)];
  });
  return out;
}

// ── How many ─────────────────────────────────────────────────────────────────

const SHARE_RE = /\b(?:equals?(?: to)?( half)?(?: the)? players\b(?: in number)?(?: (minus|plus) (\d{1,2})(?!\d|d\d))?|outnumber(?: the)? players by (\d{1,2})(?!\d|d\d))[ ,.;:?!)]{0,2}(?:\(minimum (\d{1,2})\))?/gi;
function shareOf(m: RegExpExecArray): GroupSize {
  const plus = m[4] !== undefined ? Number(m[4]) : m[3] === undefined ? 0 : m[2].toLowerCase() === 'minus' ? -Number(m[3]) : Number(m[3]);
  return { per_player: m[1] ? 0.5 : 1, ...(plus !== 0 ? { plus } : {}), ...(m[5] ? { at_least: Number(m[5]) } : {}) };
}
/** What may follow a share: nothing, or words that say what these people do or have. After anything else the number may be another one, so it is none (#252). */
const AFTER_RE = /^[ ,.;:?!)]*(?:$|(?:[a-z]{2,20}ing|armed|armored|dressed|led|who|that|while|from|for|of|on|in|at|with|intent|each|have|is|are|and)\b)/i;
/** Words that change the number in front of them. */
const MORE_RE = /^(?:and (?:an? |one )?half\b|and then some\b|(?:and|with) \d{1,2}d\d|(?:\S+ ){0,4}(?:more|others?|extra|additional|again|less|fewer|times|doubled|tripled)\b)/i;
const isWhole = (after: string): boolean => AFTER_RE.test(after) && !MORE_RE.test(after.replace(/^[ ,.;:?!)]+/, ''));
const shareIn = (text: string): GroupSize | undefined => { const m = new RegExp(SHARE_RE).exec(text); return m && isWhole(text.slice(m.index + m[0].length)) ? shareOf(m) : undefined; };
const sized = (size: GroupSize | undefined): { size?: GroupSize } => (size ? { size } : {});

/** An amount in words: never one person, and no number the app knows. */
const AMOUNT_RE = /^(?:\S+ ){0,2}(?:group|number|team|crew|gang|pack|bunch|dozen|pair|trio|duo|quartet|handful|squad|mob|few|lot|band|swarm|crowd|hundred|score|troop|posse|horde|platoon|patrol|convoy|squadron|cluster|unit|party|cell)s?\b/i;
/** Who "a" speaks of, up to what they do or have; "a … of them" and a plural are more than one. */
const isOne = (next: string): boolean => {
  if (/ (?:or (?:two|more|so)|and (?:\d{1,2}|two|three|four|five|six) (?:others?|friends|more))\b/i.test(next)) return false;
  const who = next.split(/ (?:and|with|who|from|on|in|at|to|for|armed|[a-z]{2,20}ing)\b/i)[0].replace(/[.,;:?!]$/, '');
  return who !== '' && !/\bof\b|[^s]s$/i.test(who) && !AMOUNT_RE.test(who);
};
/** What stands around a number that is only a part of another one. */
const PART_BEFORE_RE = /(?:\b(?:or|to|half|between|least|most|than|over|under|about|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|(?:dozen|hundred|thousand|score|two|three|four|five|six|seven|eight|nine|ten)(?: and)?) |\d(?: and)? )$/i;
const PART_AFTER_RE = /^(?:or|to|and|of the|dozen|hundred|thousand|score|times|[^,.;(]{0,60}\b(?:per|for each|than(?: the)?) players?)\b/i;

/** A number of people in the prose. */
interface Mention {
  size: GroupSize;
  /** The words next to it that can say who they are. */
  words: string;
  /** A share of the players says more than a number, and a number more than "a". */
  rank: 3 | 2 | 1;
  /** It counts people without saying who ("2-person", "three of them"). */
  people: boolean;
  /** The outcome it stands in, by its first number. */
  on: number | null;
}

const first = (text: string, n: number): string => text.trim().split(' ').slice(0, n).join(' ');
const last = (text: string, n: number): string => text.trim().split(' ').slice(-n).join(' ');

function mentionsIn(prose: string, on: number | null): Mention[] {
  const out: Mention[] = [];
  for (const sentence of prose.split(/(?<=[.?!;]) /)) {
    let before = 0;
    for (const m of sentence.matchAll(SHARE_RE)) {
      const [start, end] = [before, m.index + m[0].length];
      const gang = /^ ?from (?:the )?/i.exec(sentence.slice(end, end + 12));
      before = end;
      if (!isWhole(sentence.slice(end))) continue;
      out.push({ size: shareOf(m), words: `${last(sentence.slice(start, m.index), 6)} ${gang ? first(sentence.slice(end + gang[0].length), 4) : ''}`, rank: 3, people: false, on });
    }
    const plain = sentence.replace(SHARE_RE, ' | ').replace(/\(minimum \d{1,2}\)/gi, ' ');
    const carried = /\b(?:with|wielding|carrying|wearing|in|on|of) $/i;
    for (const m of plain.matchAll(/(?<![\w/.,+-])(\d{1,2}|[a-z]{3,6}|an?|their)(-person)?(?= )/gi)) {
      const word = m[1].toLowerCase();
      const next = first(plain.slice(m.index + m[0].length, m.index + m[0].length + 200).split(/[|,(]/)[0], 5);
      if (word === 'a' || word === 'an' || word === 'their') {
        const who = next.split(/ (?:and|with|who|from) /)[0].replace(/[.,;:?!]$/, '');
        if (/^(?:\S+ )?couple\b(?! (?:dozen|hundred|thousand|score|or|and|more)\b)/i.test(next)) out.push({ size: { count: 2 }, words: next, rank: 2, people: false, on });
        else if (who && !carried.test(plain.slice(Math.max(0, m.index - 12), m.index)) && isOne(next)) out.push({ size: { count: 1 }, words: who, rank: 1, people: false, on });
        continue;
      }
      const count = numberOf(word);
      if (count === undefined || count === 0 || PART_AFTER_RE.test(next) || numberOf(first(next, 1).toLowerCase()) !== undefined) continue;
      if (PART_BEFORE_RE.test(plain.slice(Math.max(0, m.index - 14), m.index))) continue;
      out.push({ size: { count }, words: next.split(' and ')[0], rank: 2, people: m[2] !== undefined || /^(?:of them|(?:\S+ )?people)\b/i.test(next), on });
    }
  }
  return out;
}

const SMALL_WORDS: ReadonlySet<string> = new Set(['the', 'and', 'with', 'from', 'their', 'them', 'for', 'who', 'are', 'example']);
/** Words as they are compared: no plural, no small words. */
const stems = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !SMALL_WORDS.has(w)).map((w) => w.replace(/ies$/, 'y').replace(/(?<!s)s$/, ''));
/** The same word, or another form of it ("deputy", "deputized"). */
const alike = (a: string, b: string): boolean => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short === long || (short.length > 5 && long.startsWith(short.slice(0, -1)));
};
const glued = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');

/** How well the words next to a number name these people; 0: not at all. */
function fit(g: Group, title: string, m: Mention): number {
  const label = stems(g.name ?? title);
  const there = stems(m.words);
  const names = (w: string): boolean => there.some((t) => alike(t, w));
  const named = label.filter(names).length;
  const initials = title.split(' ').filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).join('');
  const short = g.name === undefined && initials.length > 1 && m.words.split(' ').includes(initials);
  const block = stems(g.block ?? '').filter(names).length;
  if (named === 0 && block === 0 && !short) return 0;
  return ((label.length > 0 && named === label.length) || short ? 1000 : 0) + Math.min(named, 9) * 100 + Math.min(block, 9) * 10 + m.rank;
}

const sameSize = (a: GroupSize, b: GroupSize): boolean => JSON.stringify(a) === JSON.stringify(b);

/** One number for each group: as many groups as can be named, then the best fit; two different numbers that fit equally well are none. */
function assign(groups: readonly Group[], title: string, all: readonly Mention[]): Map<Group, Mention> {
  const mentions = all.slice(0, MAX_MENTIONS);
  const fits = groups.map((g) => mentions.map((m) => fit(g, title, m)));
  // The best score for every set of groups that have a number (at most 12 groups and 16 numbers), and which group took each number for it
  let best = new Float64Array(1 << groups.length).fill(-1);
  best[0] = 0;
  const taker = mentions.map((_m, j) => {
    const next = best.slice();
    const took = new Int8Array(best.length).fill(-1);
    best.forEach((score, set) => {
      if (score < 0) return;
      for (let i = 0; i < groups.length; i++) {
        const more = set | (1 << i);
        if (more === set || fits[i][j] === 0 || next[more] >= score + 1e6 + fits[i][j]) continue;
        next[more] = score + 1e6 + fits[i][j];
        took[more] = i;
      }
    });
    best = next;
    return took;
  });
  let set = best.indexOf(best.reduce((a, b) => Math.max(a, b)));
  const pairs: [number, number][] = [];
  for (let j = mentions.length - 1; j >= 0; j--) {
    const i = taker[j][set];
    if (i !== -1) { pairs.push([i, j]); set ^= 1 << i; }
  }
  const taken = new Set(pairs.map(([, j]) => j));
  return new Map(pairs.filter(([i, j]) => !mentions.some((m, k) => !taken.has(k) && fits[i][k] === fits[i][j] && !sameSize(m.size, mentions[j].size))).map(([i, j]) => [groups[i], mentions[j]]));
}

// ── The second roll ──────────────────────────────────────────────────────────

interface Prose { general: string; follow_up?: EncounterRow['follow_up'] }

/** Without the sign that leads on to the next range, and without the end of a bracket that began before it. */
const plainEnd = (text: string): string => { const t = text.trim().replace(/;$/, ''); return t.includes('(') ? t : t.replace(/\)\.?$/, ''); };

/** The ranges of a d10 from 1 on, each with its text; they are also there without the words that name the die, when they cover it. */
function outcomesOf(prose: string): Prose {
  const roll = /\broll 1d10\b/i.exec(prose);
  const start = roll?.index ?? 0;
  const cuts: { from: number; to: number; at: number; text: number }[] = [];
  for (const m of prose.slice(start).matchAll(/(?:\bon (?:an? )?)?(?<![\w-])(\d{1,2})-(\d{1,2})(?![\w-])[,:]? /gi)) {
    const [from, to] = [Number(m[1]), Number(m[2])];
    if (from === (cuts.at(-1)?.to ?? 0) + 1 && to >= from && to <= ENCOUNTER_LIMITS.die) cuts.push({ from, to, at: start + m.index, text: start + m.index + m[0].length });
  }
  if (cuts.length === 0 || (!roll && (cuts.length < 2 || cuts.at(-1)!.to !== ENCOUNTER_LIMITS.die))) return { general: prose };
  const both = prose.slice(cuts.at(-1)!.text).search(/(?<=[.!?] )each side\b/i);
  const end = both === -1 ? prose.length : cuts.at(-1)!.text + both;
  const outcomes = cuts.map((c, i): EncounterOutcome => ({ from: c.from, to: c.to, text: plainEnd(prose.slice(c.text, cuts[i + 1]?.at ?? end)) }));
  return {
    general: `${prose.slice(0, cuts[0].at)} ${prose.slice(end)}`.trim(),
    follow_up: { ...(/\bfor each of the sides\b/i.test(prose) ? { each_side: true as const } : {}), outcomes },
  };
}

/** A text as it is compared, worked out once for all groups. */
interface Said { glued: string; words: readonly string[] }
const said = (text: string): Said => ({ glued: glued(text), words: [...new Set(stems(text))] });

/** The outcome somebody belongs to, when they are in no other and nothing before the roll speaks of them. */
function onlyOn(g: Group, m: Mention | undefined, before: Said, outcomes: readonly (EncounterOutcome & { glued: string })[]): number | undefined {
  if (g.name === undefined || outcomes.length === 0) return undefined;
  const label = glued(g.name);
  const whole = outcomes.filter((o) => o.glued.includes(label));
  if (g.reroll) return whole.length === 1 && !before.glued.includes(label) ? whole[0].from : undefined; // nobody who could have been there before
  if (before.glued.includes(label) || stems(g.name).some((w) => before.words.some((e) => alike(e, w)))) return undefined;
  if (m) return m.on ?? undefined;
  return whole.length === 1 ? whole[0].from : undefined;
}

/** The changes a row can hold; when that is not all of them it says so. */
function fitting(changes: readonly Change[]): Change[] {
  const good = changes.filter(isEncounterChange);
  if (good.length === changes.length && good.length <= ENCOUNTER_LIMITS.changes) return good;
  return [...good.slice(0, ENCOUNTER_LIMITS.changes - 1), { kind: 'note', text: 'More is different about them: see the entry' }];
}

// ── An entry ─────────────────────────────────────────────────────────────────

function readEntry(title: string, text: string): Pick<EncounterRow, 'text' | 'sides' | 'groups' | 'follow_up'> {
  const lists = brackets(text).filter((b) => PEOPLE_RE.test(text.slice(b.from, b.to)));
  let inside = lists.map((b) => groupsOf(text.slice(b.from + 1, text[b.to - 1] === ')' ? b.to - 1 : b.to)));
  // No row can hold these: left out before their words are compared with the prose (CWE-407)
  if (inside.flat().length > ENCOUNTER_LIMITS.groups || inside.flat().some((g) => Math.max(g.name?.length ?? 0, g.block?.length ?? 0) > ENCOUNTER_LIMITS.title)) inside = [];
  if (inside.length > 1) for (const g of inside[0]) if (g.block !== undefined) g.name ??= title;
  let [prose, at] = ['', 0];
  for (const b of lists) { prose += `${text.slice(at, b.from).trim()} `; at = b.to; }
  prose = `${prose}${text.slice(at)}`.replace(/ [.]?\s*$/, '').trim();
  const { general, follow_up } = outcomesOf(prose);
  const outcomes = follow_up?.outcomes ?? [];

  const eachSide = /\beach side has a number of \w+ [^.]{0,200}/i.exec(general)?.[0];
  const bothSame = eachSide === undefined ? undefined : shareIn(eachSide);
  const sides = /\beach side (?:has|is)\b/i.test(general) && !follow_up?.each_side;
  const before = bothSame && eachSide ? general.replace(eachSide, ' ') : general;

  const mentions = [...mentionsIn(before, null), ...outcomes.flatMap((o) => mentionsIn(o.text, o.from))];
  const groups = inside.flat();
  const open = groups.filter((g) => g.block !== undefined && !g.team && !g.size);
  const found = assign(open, title, mentions);
  const left = open.filter((g) => !found.has(g));
  const free = (ms: readonly Mention[]): Mention | undefined => {
    const unused = ms.filter((m) => ![...found.values()].includes(m));
    return unused.length > 0 && unused.every((m) => sameSize(m.size, unused[0].size)) ? unused[0] : undefined;
  };
  const shares = mentions.filter((m) => m.rank === 3);
  const alone = groups.length > 0 && open.length === 1 && groups.every((g) => g === open[0] || g.size) ? open[0] : undefined;
  if (alone && !bothSame && shares.length > 0) { // one group: a share of the players can only be theirs
    const m = shares.every((s) => sameSize(s.size, shares[0].size)) ? shares[0] : undefined;
    if (m) found.set(alone, m); else found.delete(alone);
  } else if (left.length === 1 && !bothSame) {
    const m = free(mentions.filter((x) => x.people));
    if (m) found.set(left[0], { ...m, on: mentions.filter((x) => x.people).length > 1 ? null : m.on });
  }

  const early = said(before);
  const results = outcomes.map((o) => ({ ...o, glued: glued(o.text) }));
  return {
    text, ...(sides ? { sides: 2 as const } : {}),
    ...(groups.length === 0 ? {} : {
      groups: groups.map((g): EncounterGroup => {
        const { team: _team, ...group } = g;
        const size = g.size ?? found.get(g)?.size ?? (g.block !== undefined && !g.team ? bothSame : undefined);
        const on = onlyOn(g, found.get(g), early, results);
        const { size: _size, changes, ...who } = group;
        return { ...who, ...(changes ? { changes: fitting(changes) } : {}), ...(isEncounterSize(size) ? { size } : {}), ...(on === undefined ? {} : { on }) };
      }),
    }),
    ...(follow_up ? { follow_up } : {}),
  };
}

/** The entries of all tables in the order of the book. The first table of each time counts. */
export function parseEncounterTables(markdown: string): EncounterRow[] {
  const entries: OpenEntry[] = [];
  const seen = new Set<EncounterTable>();
  let table: EncounterTable | null = null;
  let entry: OpenEntry | null = null;
  let [inBlock, afterPage, count] = [false, false, 0];
  for (const raw of markdown.split('\n')) {
    if (raw.length > MAX_EVIDENCE_LINE_CHARS) continue;
    if (inBlock || raw.startsWith('<!-- dm:block ')) { inBlock = !raw.startsWith('<!-- /dm:block '); continue; }
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line === '') continue;
    if (/^#{1,6} /.test(line)) {
      const named = TABLE_RE.exec(line)?.[1].toLowerCase();
      const next = ENCOUNTER_TABLES.find((t) => t === named);
      if (next !== undefined) {
        [table, entry, count] = [seen.has(next) ? null : next, null, 0];
        seen.add(next);
      } else if (PAGE_RE.test(line)) { afterPage = true; continue; }
      else if (!afterPage) [table, entry] = [null, null]; // right after a page break it is only its header
      afterPage = false;
      continue;
    }
    afterPage = false;
    if (table === null || CREDIT_RE.test(line)) continue;
    const text = tidy(line);
    const m = ENTRY_RE.exec(text);
    if (m) {
      const number = (s: string): number => (s === '00' ? 100 : Number(s));
      entry = null;
      if (++count > MAX_ENTRIES) continue;
      entry = { table, from: number(m[1]), to: number(m[2] ?? m[1]), title: m[3].trim().slice(0, ENCOUNTER_LIMITS.title).replace(/[\uD800-\uDBFF]$/, '').trim(), text: '', depth: 0, bracket: 0, closed: false };
      append(entry, m[4]);
      entries.push(entry);
    } else if (entry && entry.text.length <= ENCOUNTER_LIMITS.text && !entry.closed) append(entry, ` ${text}`);
  }

  const rows: EncounterRow[] = [];
  let end: { table: EncounterTable; to: number } | null = null;
  for (const e of entries) {
    // The book gives one number to two entries that follow each other: it belongs to the first
    const from = end?.table === e.table && e.from === end.to && e.to > e.from ? e.from + 1 : e.from;
    end = e;
    if (e.text.length > ENCOUNTER_LIMITS.text) continue;
    const range = from === e.to ? `${from}` : `${from}-${e.to}`;
    const whole: EncounterRow = { name: `${e.table[0].toUpperCase()}${e.table.slice(1)} ${range}: ${e.title}`, table: e.table, from, to: e.to, title: e.title, ...readEntry(e.title, tidy(e.text)) };
    // A name or an outcome that does not fit costs that part, not the entry: the text is still there
    const { groups: _groups, sides: _sides, ...alone } = whole;
    const { follow_up: _roll, ...bare } = alone;
    const row = [whole, alone, bare].find((r) => CATALOG_VALIDATORS.encounters(r));
    if (row) rows.push(row);
  }
  return rows;
}
