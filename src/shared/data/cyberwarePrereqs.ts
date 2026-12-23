/**
 * Cyberware prerequisite text -> structured rules (issue #477). Pure, shared by server and renderer.
 *
 * The catalog's `requires` holds the prerequisite as the book prints it: one foundation, "A or B" foundations, or
 * STAT minimums joined with other cyberware by " and ". `parseRequires` reads that text against the catalog (through a
 * `NameResolver`) into alternative `hosts`, other cyberware the item `needs`, and STAT minimums (`stat_min`).
 *
 * Fail closed: compound text (a STAT, " and " or " or ") with any piece that does not resolve gives
 * `{ unreadable: true }` and never a partial parse. Only a single unresolved name keeps the pre-#477 behaviour
 * (`hosts: [name]`, so the install answers `parent_missing` until such a row exists).
 *
 * Bounds (CWE-1333): the input is capped at `REQUIRES_MAX_CHARS` before any regex and re-checked after NFKC and the
 * whitespace collapse; splits use literal separators; `STAT_RE`/`COUNT_RE` are anchored with bounded quantifiers;
 * at most `REQUIRES_MAX_PIECES` pieces, `REQUIRES_MAX_RESOLVER_CALLS` resolver calls and `REQUIRES_MAX_ALTERNATIVES`
 * alternatives per text.
 *
 * Name matching (R-S3): the whole text matches by exact canonical name only. The meaning key (plural drift such as
 * "Kits" -> "Kit") is used only on a run of pieces whose literal " and " count equals the matched row name's, never
 * on text containing " or " and never across a STAT piece (R-A5).
 */
import { CPR_STATS, type CprStat } from '../combat/combatants.js';
import { meaningNameKey } from '../types/gamedata.js';
import { canonicalCyberwareName as canon } from '../utils/cyberware.js';
import { ownValue } from '../utils/rawObject.js';

export type LimbKind = 'arm' | 'leg';

/** Core cyberlimb foundations by canonical name (a name rule, like the sided-foundation defaults). */
const LIMB_KIND_BY_NAME: ReadonlyMap<string, LimbKind> = new Map([['cyberarm', 'arm'], ['cyberleg', 'leg']]);

/** The limb kind of a cyberlimb foundation name (`Cyberarm` -> arm, `Cyberleg` -> leg), else undefined. */
export function limbKindOf(name: string): LimbKind | undefined {
  return typeof name === 'string' ? LIMB_KIND_BY_NAME.get(canon(name)) : undefined;
}

/** A catalog (or owned) row a prerequisite name resolved to. `name` is the row's own spelling. */
export interface ResolvedName {
  name: string;
  foundational: boolean;
  /** Foundational or a chipware socket: an item that names it goes INTO it. */
  parent: boolean;
  limbKind?: LimbKind;
}

/** Returned by `NameResolver.meaning` once the lookup build's meaning-key budget is spent (R-S1). */
export const RESOLVER_BUDGET_SPENT = 'budget_spent' as const;

export interface NameResolver {
  /** Exact `canonicalCyberwareName` match; charges no budget. */
  exact(run: string): ResolvedName | undefined;
  /** `meaningNameKey` match; may charge a budget and answer `RESOLVER_BUDGET_SPENT`. */
  meaning(run: string): ResolvedName | typeof RESOLVER_BUDGET_SPENT | undefined;
}

export interface NeedEntry { name: string; count: number }
export interface StatMin { stat: CprStat; min: number }

export interface ParsedRequires {
  /** 1-4 alternative parents, catalog spellings (a single unresolved name is kept as written). */
  hosts?: string[];
  /** Other cyberware that must be installed (takes no slot), count 1-4, at most 4 entries. */
  needs?: NeedEntry[];
  /** STAT minimums, 1-20, one per STAT. */
  stat_min?: StatMin[];
  /** The text asks for two of its host: the item is installed once on each side. */
  paired?: true;
  unreadable?: true;
}

export const REQUIRES_MAX_CHARS = 200;
export const REQUIRES_MAX_PIECES = 12;
/** 12 pieces give 78 runs: the greedy rejoin never needs more lookups than that. */
export const REQUIRES_MAX_RESOLVER_CALLS = 78;
export const REQUIRES_MAX_ALTERNATIVES = 4;
const MAX_COUNT = 4;
const MAX_NEEDS = 4;
const STAT_MIN_RANGE = [1, 20] as const;
const LABEL_MAX_CHARS = 200;

const STAT_RE = /^(INT|REF|DEX|TECH|COOL|WILL|LUCK|MOVE|BODY|EMP) (\d{1,2})$/i;
const COUNT_RE = /^(\d|two|three|four) /i;
const AND_SEP = / and /i;
const AND_SEP_GLOBAL = / and /gi;
const OR_SEP = / or /i;
const WORD_COUNTS: ReadonlyMap<string, number> = new Map([['two', 2], ['three', 3], ['four', 4]]);
const STAT_SET: ReadonlySet<string> = new Set(CPR_STATS);

const UNREADABLE: ParsedRequires = Object.freeze({ unreadable: true }) as ParsedRequires;

/** NFKC, trim and one whitespace collapse: the form every split runs on. */
export function cleanRequiresText(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

/** Literal " and " count of a (cleaned) name: a rejoined run may meaning-match only a row with the same count. */
function andCount(name: string): number {
  if (name.length > REQUIRES_MAX_CHARS * 2) return -1;
  return (cleanRequiresText(name).match(AND_SEP_GLOBAL) ?? []).length;
}

class CallLimit extends Error {}
class BudgetSpent extends Error {}

interface Counted { name: ResolvedName; count: number }

export function parseRequires(text: string, resolve: NameResolver): ParsedRequires {
  if (typeof text !== 'string' || text.length > REQUIRES_MAX_CHARS) return {};
  const clean = cleanRequiresText(text);
  if (clean.length === 0) return {};
  if (clean.length > REQUIRES_MAX_CHARS) return { unreadable: true }; // R-S2: NFKC can expand (U+FDFA)

  let calls = 0;
  const exact = (run: string): ResolvedName | undefined => {
    if (++calls > REQUIRES_MAX_RESOLVER_CALLS) throw new CallLimit();
    return resolve.exact(run);
  };
  const meaning = (run: string, pieces: number): ResolvedName | undefined => {
    if (++calls > REQUIRES_MAX_RESOLVER_CALLS) throw new CallLimit();
    const hit = resolve.meaning(run);
    if (hit === RESOLVER_BUDGET_SPENT) throw new BudgetSpent();
    // A run of n pieces holds n-1 literal " and "; the matched row must hold the same (R-S3).
    return hit !== undefined && andCount(hit.name) === pieces - 1 ? hit : undefined;
  };
  /** Exact first; the meaning key only on text without " or ". */
  const lookupRun = (run: string, pieces: number): ResolvedName | undefined => {
    const hit = exact(run);
    if (hit !== undefined) return hit;
    return OR_SEP.test(run) ? undefined : meaning(run, pieces);
  };

  try {
    // Step 2: the whole text as one name, exact canonical match only.
    const whole = exact(clean);
    if (whole !== undefined) return whole.parent ? { hosts: [whole.name] } : { needs: [{ name: whole.name, count: 1 }] };

    const pieces = clean.split(AND_SEP);
    if (pieces.length > REQUIRES_MAX_PIECES) return UNREADABLE;
    if (pieces.length === 1 && !STAT_RE.test(clean)) return singleOrAlternatives(clean, lookupRun);
    return andList(pieces, lookupRun);
  } catch (e) {
    if (e instanceof CallLimit || e instanceof BudgetSpent) return UNREADABLE;
    throw e;
  }
}

/** No " and ": "A or B" foundations (step 6), else one name (step 7). */
function singleOrAlternatives(
  clean: string,
  lookupRun: (run: string, pieces: number) => ResolvedName | undefined,
): ParsedRequires {
  const alternatives = clean.split(OR_SEP);
  if (alternatives.length > 1) {
    if (alternatives.length > REQUIRES_MAX_ALTERNATIVES) return UNREADABLE;
    const hosts: string[] = [];
    for (const alt of alternatives) {
      const hit = lookupRun(alt, 1);
      if (hit === undefined || !hit.foundational) return UNREADABLE;
      if (!hosts.includes(hit.name)) hosts.push(hit.name);
    }
    return { hosts };
  }
  const hit = lookupRun(clean, 1);
  if (hit === undefined) {
    // "two Cybereyes" (the paired options, Core PDF p.362, p.367): one host per side, so the item is paired.
    const counted = COUNT_RE.exec(clean);
    if (counted && ['two', '2'].includes(counted[1].toLowerCase())) {
      const host = lookupRun(clean.slice(counted[0].length), 1);
      if (host?.foundational) return { hosts: [host.name], paired: true };
    }
    return { hosts: [clean] };
  }
  return hit.parent ? { hosts: [hit.name] } : { needs: [{ name: hit.name, count: 1 }] };
}

/** Pieces split on " and ": STAT pieces, then greedy longest runs per segment between STAT pieces (steps 4-5). */
function andList(
  pieces: readonly string[],
  lookupRun: (run: string, pieces: number) => ResolvedName | undefined,
): ParsedRequires {
  const statMin: StatMin[] = [];
  const segments: string[][] = [[]];
  for (const piece of pieces) {
    const m = STAT_RE.exec(piece);
    if (m) {
      const stat = m[1].toUpperCase();
      const min = Number(m[2]);
      if (!STAT_SET.has(stat) || min < STAT_MIN_RANGE[0] || min > STAT_MIN_RANGE[1]) return UNREADABLE;
      if (statMin.some(s => s.stat === stat)) return UNREADABLE;
      statMin.push({ stat: stat as CprStat, min });
      segments.push([]); // R-A5: a STAT piece is a hard boundary
    } else {
      segments[segments.length - 1].push(piece);
    }
  }

  const resolved: Counted[] = [];
  for (const segment of segments) {
    let i = 0;
    while (i < segment.length) {
      let found: Counted | undefined;
      let used = 0;
      for (let len = segment.length - i; len >= 1 && found === undefined; len--) {
        const run = segment.slice(i, i + len).join(' and ');
        const countMatch = COUNT_RE.exec(run);
        let count = 1;
        let nameRun = run;
        if (countMatch) {
          const word = countMatch[1].toLowerCase();
          count = WORD_COUNTS.get(word) ?? Number(word);
          if (!(count >= 1 && count <= MAX_COUNT)) return UNREADABLE;
          nameRun = run.slice(countMatch[0].length);
        }
        const hit = lookupRun(nameRun, len);
        if (hit !== undefined) { found = { name: hit, count }; used = len; }
      }
      if (found === undefined) return UNREADABLE;
      resolved.push(found);
      i += used;
    }
  }

  const hosts: string[] = [];
  const needs: NeedEntry[] = [];
  for (const { name, count } of resolved) {
    if (name.parent) {
      // A host is one alternative placement: a counted host, or two hosts that must BOTH be present, is unreadable.
      if (count !== 1 || hosts.length > 0) return UNREADABLE;
      hosts.push(name.name);
      continue;
    }
    const existing = needs.find(n => n.name === name.name);
    if (existing) existing.count = Math.min(MAX_COUNT, existing.count + count);
    else needs.push({ name: name.name, count });
    if (needs.length > MAX_NEEDS) return UNREADABLE;
  }
  const out: ParsedRequires = {};
  if (hosts.length > 0) out.hosts = hosts;
  if (needs.length > 0) out.needs = needs;
  if (statMin.length > 0) out.stat_min = statMin;
  return out;
}

/** Display label for derived prerequisite rules (catalog names as plain text; render as React text only). */
export function prereqLabel(r: {
  readonly hosts?: readonly string[];
  readonly needs?: readonly NeedEntry[];
  readonly stat_min?: readonly StatMin[];
  readonly requires_unreadable?: true;
  readonly unreadable?: true;
}): string {
  if (r.requires_unreadable === true || r.unreadable === true) return 'requirements unreadable';
  const parts: string[] = [];
  if (r.hosts && r.hosts.length > 0) parts.push(r.hosts.join(' or '));
  for (const s of r.stat_min ?? []) parts.push(`${s.stat} ${s.min}`);
  for (const n of r.needs ?? []) parts.push(n.count > 1 ? `${n.count}x ${n.name}` : n.name);
  return parts.join(', ').slice(0, LABEL_MAX_CHARS);
}

/**
 * Total `meaningNameKey` calls one resolver (one lookup build) may make (R-S1). An invented engineering bound, not a
 * rule: a Core catalog needs a few dozen; it only caps the parse work a hostile supplement catalog can cause. Past
 * it, `meaning` answers `RESOLVER_BUDGET_SPENT` and only rows that still need the meaning key fail closed (C5).
 */
export const PREREQ_RESOLVER_BUDGET = 20_000;

/** A catalog (or owned) row as a resolver target; undefined for junk entries. Own-property reads only. */
export function resolvedNameOf(item: unknown): ResolvedName | undefined {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined;
  const name = ownValue(item, 'name');
  if (typeof name !== 'string' || name.length === 0) return undefined;
  const foundational = ownValue(item, 'foundational') === true;
  const out: ResolvedName = { name, foundational, parent: foundational || ownValue(item, 'chipware_socket') === true };
  const limbKind = foundational ? limbKindOf(name) : undefined;
  if (limbKind) out.limbKind = limbKind;
  return out;
}

export interface CatalogNameResolver extends NameResolver {
  /** `meaningNameKey` calls charged so far (test and log seam). */
  readonly meaningCalls: number;
  readonly spent: boolean;
  /** The meaning-key match without charging `budget`: only for callers bounded by their own cap (C5). */
  meaningUncharged(run: string): ResolvedName | undefined;
}

/**
 * Map-backed resolver over catalog rows: `byCanon` (canonical name) and `byMeaning` (`meaningNameKey`), first row
 * wins in both. Building it costs one meaning key per row; `meaning` charges `budget` per call (R-S1).
 */
export function makeNameResolver(
  items: readonly unknown[],
  opts: { budget?: number; onSpent?: () => void } = {},
): CatalogNameResolver {
  const byCanon = new Map<string, ResolvedName>();
  const byMeaning = new Map<string, ResolvedName>();
  for (const item of items) {
    const r = resolvedNameOf(item);
    if (!r) continue;
    const c = canon(r.name);
    if (!byCanon.has(c)) byCanon.set(c, r);
    const m = meaningNameKey(r.name);
    if (!byMeaning.has(m)) byMeaning.set(m, r);
  }
  const budget = opts.budget ?? PREREQ_RESOLVER_BUDGET;
  let meaningCalls = 0;
  let spent = false;
  return {
    exact: run => byCanon.get(canon(run)),
    meaning: run => {
      if (meaningCalls >= budget) {
        if (!spent) { spent = true; opts.onSpent?.(); }
        return RESOLVER_BUDGET_SPENT;
      }
      meaningCalls += 1;
      return byMeaning.get(meaningNameKey(run));
    },
    meaningUncharged: run => byMeaning.get(meaningNameKey(run)),
    get meaningCalls() { return meaningCalls; },
    get spent() { return spent; },
  };
}
