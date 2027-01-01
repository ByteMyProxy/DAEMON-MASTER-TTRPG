/**
 * Skill bonuses of cyberware (#549, Core Rulebook PDF p.359-368) and carried gear (#608, p.353-356): "+N to <Skills>" while the piece works, for some only
 * on certain checks, with a partner piece, or with enough copies.
 *
 * Pure, for the server and the UI. A bonus is read from the catalog text when it is needed; a list that names anything
 * but catalog Skills gives nothing and is never guessed (#252).
 */
import { meaningNameKey } from '../types/gamedata.js';
import { cleanModifierLabel, type RollModifier } from '../dice/modifiers.js';

export interface SkillBonus {
  value: number;
  /** The printed list of Skills; `bonusSkills` says which they are. */
  list: string;
  /** Only on such checks, as printed. The app cannot know it: the player says so. */
  when?: string;
  /** Only while this other piece works too. */
  with?: string;
  /** Only with this many working copies. */
  copies?: number;
}

/** A bonus the character has now. */
export interface SkillBonusView { name: string; value: number; skills: string[]; when?: string; gear?: true }

/** Invented bounds. */
export const SKILL_BONUS_LIMITS = Object.freeze({ value: 10, perCheck: 3, views: 40, claimed: 5, clauses: 10 });

export const SKILL_BONUS_ERRORS = Object.freeze({
  INVALID: 'Invalid skill_name or cyberware',
  NONE: 'That item gives no bonus on this check',
} as const);

const TEXT_MAX = 2000;
const WHEN_MAX = 60;
/** The longest text `BOTH_RE` can match. */
const BOTH_MAX = 200;
const CLAUSE_RE = /\+(\d{1,2}) to (?:their |your |the )?/gi;
const LIST_END_RE = /\s(?:Skills?|Checks?)\b|\s(?=(?:if|for|when|while|during|on)\s)/i;
/** Words that open a condition and never a glued-on sentence. */
const OPENER_RE = /^(?:only|if|when|while|during|for|on|in|at|with|against|involving|which|that)\b/i;
/** A condition at the start of a sentence, also without a comma behind it. */
const LEADING_RE = /^(?:only|if|when|while|during)\b/i;
const BOTH_RE = /\buser with ([^,]{1,80}?) and ([^,]{1,80}?) adds? $/i;
const ALSO_HAS_RE = /^if (?:the )?user also has (.{1,80})$/i;
/** "In addition to all this, ..." looks back and is no condition. */
const LEAD_IN_RE = /(?:^|\s)in addition to (?:all )?(?:this|that)$/i;
const COPIES_RE = /\b(two|three|four|five|[2-5]) or more\b/i;
const COUNTS = ['two', 'three', 'four', 'five'];

const BUT_RE = /^[\s,]*but\b/i;
/** A condition as it is shown: without what joins it to the sentence, cut between two words. */
function shortCondition(condition: string): string {
  const said = condition.replace(BUT_RE, '').replace(/^[\s,]+/, '').replace(/^for /i, '');
  if (said.length <= WHEN_MAX) return said.trim();
  const end = said.lastIndexOf(' ', WHEN_MAX);
  return said.slice(0, end > 0 ? end : WHEN_MAX).replace(/(?<![\s,;])[\s,;]+$/, '');
}

/**
 * What stands behind the list. Only a glued-on sentence, "and also adds" and "for having both" (its partner is read from
 * the start of the sentence) say nothing about it; anything else is a condition, so a wording that is not known here
 * never makes a bonus unconditional.
 */
function conditionIn(said: string): string | undefined {
  const rest = said.trim();
  const plain = rest.replace(/^Checks?\b/i, '').replace(/^[\s,;:(–—-]+/, '');
  if (plain === '' || /^and(?: also)?(?: adds?)?$/.test(plain) || /^for having both\b/i.test(plain)) return undefined;
  return !/^(?:Checks?)?\s*[(:]/i.test(rest) && /^[A-Z]/.test(plain) && !OPENER_RE.test(plain) ? undefined : rest;
}

/** What one catalog text gives to Skills. Initiative, Aimed Shots and plain Checks are no Skills: `bonusSkills` drops them. */
export function readSkillBonuses(name: string, description: unknown): SkillBonus[] {
  if (typeof description !== 'string' || !description.includes('+')) return [];
  const text = description.slice(0, TEXT_MAX).replace(/\s+/g, ' ');
  // Every bonus reads its sentence again: no real text has this many (CWE-407)
  if ((text.match(CLAUSE_RE)?.length ?? 0) > SKILL_BONUS_LIMITS.clauses) return [];
  const out: SkillBonus[] = [];
  for (const sentence of text.split(/\.(?=\s|$)/)) {
    const clauses = [...sentence.matchAll(CLAUSE_RE)];
    // Whatever stands before a comma ahead of the first bonus is a condition ("When singing, ...")
    const before = sentence.slice(0, clauses[0]?.index).trim();
    const ahead = before.slice(0, Math.max(0, before.lastIndexOf(','))).replace(LEAD_IN_RE, '').replace(/(?<![\s,])[\s,]+$/, '').trim();
    const leading = ahead !== '' ? ahead : LEADING_RE.test(before) ? before : undefined;
    // A condition anywhere in the sentence counts for every bonus in it that has none of its own
    const conditions = clauses.map((m, i) => {
      const said = sentence.slice(m.index + m[0].length, clauses[i + 1]?.index);
      const end = LIST_END_RE.exec(said);
      return (end ? conditionIn(said.slice(end.index + end[0].length)) : undefined) ?? leading;
    });
    // "+2 to A and +2 to B, but only if ..." says it of B alone
    const shared = conditions.filter((c, i) => c !== undefined && !(i > 0 && i === clauses.length - 1 && BUT_RE.test(c))).pop();
    const found: SkillBonus[] = [];
    for (const [i, m] of clauses.entries()) {
      const value = Number(m[1]);
      const start = m.index + m[0].length;
      const said = sentence.slice(start, clauses[i + 1]?.index);
      const end = LIST_END_RE.exec(said);
      const list = (end ? said.slice(0, end.index) : said).trim();
      if (list === '' || value < 1 || value > SKILL_BONUS_LIMITS.value) continue;
      const bonus: SkillBonus = { value, list };
      const condition = conditions[i] ?? shared;

      const both = BOTH_RE.exec(sentence.slice(Math.max(0, m.index - BOTH_MAX), m.index));
      const copies = COPIES_RE.exec(`${sentence.slice(0, m.index)} ${condition ?? ''}`);
      const also = condition === undefined ? null : ALSO_HAS_RE.exec(condition);
      if (copies) bonus.copies = Math.max(COUNTS.indexOf(copies[1].toLowerCase()) + 2, Number(copies[1]) || 0);
      else if (both) {
        const self = meaningNameKey(name);
        const partner = [both[1], both[2]].filter((p) => meaningNameKey(p) !== self);
        if (partner.length !== 1) continue;
        bonus.with = partner[0];
      } else if (also) bonus.with = also[1];
      if (condition !== undefined && !also && !COPIES_RE.test(condition)) bonus.when = shortCondition(condition);
      found.push(bonus);
    }
    out.push(...found);
  }
  return out;
}

const words = (s: string): string[] =>
  s.toLowerCase().replace(/\(x2\)/g, ' ').replace(/&/g, ' and ').split(/[^a-z0-9']+/).filter(Boolean);

type KnownSkills = { name: string; key: string[] }[];
const knownSkills = (names: readonly string[]): KnownSkills =>
  names.map((name) => ({ name, key: words(name) })).filter((s) => s.key.length > 0).sort((a, b) => b.key.length - a.key.length);

/** The catalog Skills a printed list names, [] when it says anything else. The longest name wins ("Human Perception" is not "Perception"). */
export const bonusSkills = (list: string, skillNames: readonly string[]): string[] => skillsIn(list, knownSkills(skillNames));

function skillsIn(list: string, known: KnownSkills): string[] {
  const rest = words(list);
  const found: string[] = [];
  for (let i = 0; i < rest.length;) {
    const hit = known.find(({ key }) => key.every((w, k) => rest[i + k] === w));
    if (hit) {
      if (!found.includes(hit.name)) found.push(hit.name);
      i += hit.key.length;
    } else if (rest[i] === 'and' && i > 0) i++;
    else return [];
  }
  return found;
}

/** A text that gives a bonus to Skills without saying which: the short printed list leaves them out (the book's own table has them). */
export function namesNoSkills(description: unknown): boolean {
  return typeof description === 'string' && /\+\d{1,2} to (?:multiple|several|many|various) [^.]{0,40}\bSkills\b/i.test(description.slice(0, TEXT_MAX));
}

/** #608: cyberware that is a whole piece of gear in the body ("Fully functional <gear> (...)"): the gear's name. */
export const readWorksAs = (description: unknown): string | undefined =>
  (typeof description === 'string' ? /\bFully functional ([A-Z][A-Za-z ]{1,40}?) \(/.exec(description.slice(0, TEXT_MAX))?.[1] : undefined);

/** What a catalog row of gear gives to whoever carries it. A drug gives something while it works, never for being owned (Core PDF p.227). */
export const gearSkillBonuses = (name: string, description: unknown): SkillBonus[] =>
  (typeof description === 'string' && /^\s*Primary Effect\b/i.test(description) ? [] : readSkillBonuses(name, description));

interface Piece { name: string; working: boolean; medicalGrade?: boolean; gear?: boolean; wornIn?: string; rules: { skill_bonuses?: readonly SkillBonus[]; paired?: boolean } }

/** What the working pieces give now. Copies of a piece, also one carried and one in the body, and two pieces that ask for each other, give their bonus once. */
export function skillBonusViews(pieces: readonly Piece[], skillNames: readonly string[]): SkillBonusView[] {
  const known = knownSkills(skillNames);
  const count = new Map<string, number>();
  const working = pieces.filter((p) => p.working && !p.medicalGrade);
  for (const p of working) count.set(meaningNameKey(p.name), (count.get(meaningNameKey(p.name)) ?? 0) + (p.wornIn !== undefined && p.rules.paired ? 2 : 1)); // #609: a pair in one row
  const done = new Set<string>();
  const out: SkillBonusView[] = [];
  for (const { name, rules, gear } of working) {
    const own = meaningNameKey(name);
    (rules.skill_bonuses ?? []).forEach((b, i) => {
      if (out.length >= SKILL_BONUS_LIMITS.views) return;
      const partner = b.with === undefined ? undefined : meaningNameKey(b.with);
      if (partner !== undefined && !count.has(partner)) return;
      if (b.copies !== undefined && (count.get(own) ?? 0) < b.copies) return;
      const skills = skillsIn(b.list, known);
      const key = partner === undefined ? `${own}#${i}` : [...[own, partner].sort(), b.value, ...[...skills].sort()].join('|');
      if (skills.length === 0 || done.has(key)) return;
      done.add(key);
      out.push({ name, value: b.value, skills, ...(b.when !== undefined ? { when: b.when } : {}), ...(gear ? { gear: true as const } : {}) });
    });
  }
  return out;
}

/** The Skill of a specialty ("Play Instrument" of "Play Instrument (Guitar)"), in any alphabet. */
export const plainSkill = (name: string): string => name.split('(', 1)[0].trim();

/** The bonuses that belong to a Skill; a specialty ("Play Instrument (Guitar)") has those of its Skill. */
export function bonusesFor(views: readonly SkillBonusView[], skill: string): SkillBonusView[] {
  const key = words(plainSkill(skill)).join(' ');
  return views.filter((v) => v.skills.some((s) => words(s).join(' ') === key));
}

/** The ticked pieces that still have a condition among these bonuses. */
export const claimedNow = (bonuses: readonly SkillBonusView[], claimed: readonly string[]): string[] =>
  bonuses.filter((b) => b.when !== undefined && claimed.includes(b.name)).map((b) => b.name);

/** The terms of a check: those without a condition, and the claimed ones. The highest first, at most three. */
export function skillBonusTerms(views: readonly SkillBonusView[], skill: string, claimed: readonly string[] = []): RollModifier[] {
  return bonusesFor(views, skill)
    .filter((v) => v.when === undefined || claimed.includes(v.name))
    .sort((a, b) => b.value - a.value)
    .slice(0, SKILL_BONUS_LIMITS.perCheck)
    .map((v) => ({ source: v.gear ? 'gear' : 'cyberware', label: cleanModifierLabel(v.name) ?? 'Equipment', value: v.value }));
}
