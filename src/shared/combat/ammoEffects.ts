/**
 * What an ammunition does beyond the weapon's damage (#582, Core PDF p.344-346), read from the catalog row's own text at use
 * time; the wording this cannot read is said to the GM, never guessed (#252). Pure.
 */
import { exoticRulesOf } from './exoticRules.js';

const TEXT_MAX = 2000;

/** Beaten, nothing happens. Else the dice straight to HP, or Critical Injuries for a minute without their Bonus Damage (#773). */
export interface Resisted {
  dv: number;
  skill: string;
  dice?: { count: number; sides: 6 | 10 };
  injuries?: string[];
  /** Only somebody with an eye of flesh (teargas, p.347). */
  eyes?: true;
  /** #600 (p.347): Prone, and Unconscious for so long or until damage or somebody's touching Action wakes them. */
  sleep?: { minutes: number };
  /** #600 (FAQ p.10): does nothing to who has nothing of flesh: a drone, a full borg. */
  meat?: true;
  /** A flashbang (p.347): who is immune to its light or its noise does not suffer the injury of that sense (p.352, p.361, p.363). */
  flash?: true;
  /** #601 (EMP, p.346, p.349): so many pieces of cyberware or carried electronics, the GM's pick, are out of order for a minute. */
  disables?: number;
  /** #601 (Shrieker, p.350): one Critical Injury that lasts, with its Bonus Damage: its text waives neither (FAQ p.5). */
  injury?: string;
}
export interface ResistedDamage extends Resisted { dice: { count: number; sides: 6 | 10 } }

export interface SecondChance { by: number; adds: number }

export interface AmmoEffect {
  /** SP lost when armor ablates, instead of 1. */
  ablate?: number;
  /** Rubber (#553, p.345): no Critical Injury, no ablation (`ablate` 0), and a target above 1 HP is left at 1 instead of dropping below 0. */
  spares?: true;
  /** The hit itself deals no damage. */
  noDamage?: true;
  /** The target beats the DV, or takes the dice straight to HP or the injuries. */
  resist?: Resisted;
  /** #773: damage through armor sets the target on fire: this much straight to HP at the end of each of their Turns, until an Action puts it out. */
  burns?: number;
  /** #773: its damage causes no Critical Injury (what the weapon says, p.349). */
  noInjury?: true;
  /** #599 (Expansive, p.346): whoever suffers the Critical Injury of this name rolls again until it is another one, and suffers that too, without its Bonus Damage. */
  again?: string;
  /** #599 (Smart, p.347): a single shot that misses by at most `by` is rolled again at once, with `adds` in place of everything but LUCK. */
  second?: SecondChance;
  /** #602: armor with less SP than this counts for nothing against it (what the weapon says, p.349-350). */
  ignoresBelow?: number;
  /** #603 (stun weapons, p.350): whoever it would leave below 1 HP is Unconscious at 1 HP instead. */
  stuns?: true;
  /** #603 (paintballs with acid, p.348): no damage, but the armor it hits loses so much SP. */
  lowersSp?: number;
  /** It does something the server does not work out: the GM's to describe. */
  other?: true;
}

const ABLATE_RE = /\bablate armor by ([2-9]) instead of 1\b/i;
const NO_DAMAGE_RE = /\bdeal no damage\b/i;
const CHECK_RE = /\b(?:beat|succeed at) an? DV ?(\d{1,2}) {1,3}([A-Z][A-Za-z/ ]{2,40}?) Check\b/;
const FAILED_RE = /\bfails is dealt (\d{1,2})d(6|10) damage directly to their HP\b/i;
const SPARES_RES = [/\bcannot cause a Critical Injury\b/i, /\bcannot ablate armor\b/i, /\bleft at 1 HP\b/i];
const NEEDS_RE = /^([A-Z][A-Za-z -]{2,40}) Cyberware(?: is required\b|\.?$)/;
const INJURIES_RE = /\bfails suffers the ([A-Za-z ,]{1,120}?) Critical Injur(?:y|ies)\b(?: ?\([^)]{0,40}\))? for the next minute\b/i;
const SLEEP_RE = /\bfails is now Prone(?: ?\([^)]{0,40}\))? and Unconscious for (\d{1,2}) minutes? or until they are woken by taking damage, or by someone else using an Action that touches them\b/i;
const DISABLES_RE = /\bIf they fail, the GM chooses (\d{1,2}) pieces of their cyberware or carried electronics to become inoperable for (?:1|a|one) minute\b/i;
/** "Meat eyes" says something about the eyes only. */
const MEAT_RE = /\bmeat\b(?! eyes?\b)/i;
const EYES_RE = /\bAnyone with meat eyes\b/i;
const BURNS_RE = /\bthey take (\d{1,2}) damage (?:directly )?to their HP (?:whenever they end their Turn|at the end of their turns?)\b/i;
const NO_INJURY_RE = /\bDamage dealt by this weapon cannot cause a Critical Injury\b/i;
const AGAIN_RE = /\bwhenever you cause the ([A-Z][A-Za-z -]{1,40}?) Critical Injury, the victim rolls again\b/;
const NO_BONUS_RE = /\bdeals no Bonus Damage\b/i;
const MISS_RE = /\bwhenever you miss a shot by (\d{1,2}) or less\b/i;
const SECOND_RES = [/\bsecond chance to hit\b/i, /\bsingle shot\b/i, /\bonly exception being LUCK\b/i];
const ADDS_RE = /\byou add (\d{1,2}) to the d10\b/i;
const PLAIN_RE = /\bno special features\b/i;

/** A check to resist, and the damage straight to HP for whoever fails it. */
export function readResist(text: string): ResistedDamage | null {
  const t = text.slice(0, TEXT_MAX).replace(/\/ /g, '/'); // the PDF breaks "A/B" after the slash
  const check = CHECK_RE.exec(t);
  const failed = FAILED_RE.exec(t);
  const [dv, count] = [Number(check?.[1]), Number(failed?.[1])];
  return check && failed && dv > 0 && count > 0 && count <= 20 ? { dv, skill: check[2], dice: { count, sides: Number(failed[2]) as 6 | 10 }, ...(MEAT_RE.test(t) ? { meat: true as const } : {}) } : null;
}

/** Most injuries one check can give; a longer list is no text of an ammunition. */
export const RESIST_INJURIES_MAX = 10;

/** Critical Injuries for a minute instead of damage, for whoever fails the check (#773, p.346-347). */
function readResistedInjuries(text: string): Resisted | null {
  const t = text.replace(/\/ /g, '/');
  const check = CHECK_RE.exec(t);
  const injuries = INJURIES_RE.exec(t)?.[1].split(/,| and /).map((n) => n.trim()).filter((n) => n !== '') ?? [];
  return check && Number(check[1]) > 0 && injuries.length > 0 && injuries.length <= RESIST_INJURIES_MAX
    ? { dv: Number(check[1]), skill: check[2], injuries, ...(EYES_RE.test(t) ? { eyes: true as const } : {}) } : null;
}

/** Longest sleep one check can give, in minutes. Invented; the book's is 1. */
export const SLEEP_MAX = 60;
/** #600 (p.347): the check against falling asleep. */
function readSleep(text: string): Resisted | null {
  const t = text.replace(/\/ /g, '/');
  const check = CHECK_RE.exec(t);
  const [dv, minutes] = [Number(check?.[1]), Number(SLEEP_RE.exec(t)?.[1])];
  return check && dv > 0 && minutes >= 1 && minutes <= SLEEP_MAX ? { dv, skill: check[2], sleep: { minutes }, ...(MEAT_RE.test(t) ? { meat: true as const } : {}) } : null;
}

/** Most pieces one check can put out of order. Invented; the book's is 2. */
export const DISABLES_MAX = 10;
/** #601 (p.346): the check against an EMP. */
function readDisables(text: string): Resisted | null {
  const check = CHECK_RE.exec(text);
  const [dv, disables] = [Number(check?.[1]), Number(DISABLES_RE.exec(text)?.[1])];
  return check && dv > 0 && disables >= 1 && disables <= DISABLES_MAX ? { dv, skill: check[2], disables } : null;
}

/** Cap of what a fire does each Turn; the book's worst is 6 (p.180). */
export const FIRE_MAX = 20;
function readBurns(text: string): number | undefined {
  const n = Number(BURNS_RE.exec(text)?.[1]);
  return n >= 1 && n <= FIRE_MAX ? n : undefined;
}

/** #773: what an exotic weapon's own text says of its damage (Core PDF p.348-350); the import keeps it with the weapon. */
export function readWeaponFacts(text: string): { burns?: number; no_critical_injury?: true } {
  const t = text.slice(0, TEXT_MAX);
  const burns = readBurns(t);
  return { ...(burns === undefined ? {} : { burns }), ...(NO_INJURY_RE.test(t) ? { no_critical_injury: true as const } : {}) };
}

/** What an exotic weapon itself says of its damage, by its live catalog row (#773, #598). */
export interface WeaponDamage {
  burns?: number;
  noInjury?: true;
  noDamage?: true;
  /** #601: what a target it hits has to beat instead of taking damage. */
  check?: Resisted;
  /** #601: what every shot does to a shooter without protection for that sense. */
  shooter?: { without: 'ear' | 'eye'; injury: string };
  /** #602: armor below this SP counts for nothing; `needsKey`: only in the hand its biometric key is set to. */
  ignoresBelow?: number;
  needsKey?: true;
  /** #603: see `AmmoEffect`; `with`: only when it is filled so. */
  stuns?: true;
  noAblation?: true;
  lowersSp?: { by: number; with?: string };
  /** Its text was read, so what it does not say is as with any weapon. */
  read?: true;
}
export function weaponDamage(weapon: object): WeaponDamage {
  const { burns, no_critical_injury } = weapon as { burns?: unknown; no_critical_injury?: unknown };
  const rules = exoticRulesOf(weapon);
  const { dv, skill, injury, disables } = rules?.no_damage && rules.check ? rules.check : {};
  const asks = dv !== undefined && skill !== undefined && (injury !== undefined || disables !== undefined);
  return {
    ...(typeof burns === 'number' && Number.isInteger(burns) && burns >= 1 && burns <= FIRE_MAX ? { burns } : {}),
    ...(no_critical_injury === true ? { noInjury: true as const } : {}),
    ...(rules ? { read: true as const } : {}), ...(rules?.no_damage ? { noDamage: true as const } : {}),
    ...(asks ? { check: { dv, skill, ...(injury === undefined ? {} : { injury }), ...(disables === undefined ? {} : { disables }) } } : {}),
    ...(rules?.shooter ? { shooter: rules.shooter } : {}),
    ...(rules?.ignores_sp_below === undefined ? {} : { ignoresBelow: rules.ignores_sp_below, ...(rules.needs_key ? { needsKey: true as const } : {}) }),
    ...(rules?.leaves_at_one ? { stuns: true as const } : {}), ...(rules?.no_ablation ? { noAblation: true as const } : {}),
    ...(rules?.no_damage && rules.lowers_sp ? { lowersSp: rules.lowers_sp } : {}),
  };
}

/**
 * What a hit does: what the weapon says goes before the ammunition; `own` is there for an exotic only. One whose text was not read and
 * whose round burns is the GM's (#252): nobody knows whether the weapon has a fire of its own. `keyed`: it is in the hand its biometric
 * key is set to (#602); whoever does not say so gets the plain weapon. `filled`: with what its text says it can be filled with (#603).
 */
export function weaponEffect(effect: AmmoEffect, own: WeaponDamage | undefined, keyed = false, filled = false): AmmoEffect {
  if (!own) return effect;
  const { burns: lesser, ...rest } = effect;
  const burns = own.burns ?? (own.read ? lesser : undefined);
  return {
    ...rest, ...(burns === undefined ? {} : { burns }), ...(own.noInjury ? { noInjury: true as const } : {}),
    ...(own.noDamage ? { noDamage: true as const } : {}), ...(own.check ? { resist: own.check } : {}),
    ...(own.ignoresBelow === undefined || (own.needsKey && !keyed) ? {} : { ignoresBelow: own.ignoresBelow }),
    ...(own.noAblation ? { ablate: 0 } : {}), ...(own.stuns ? { stuns: true as const } : {}),
    ...(own.lowersSp && (filled || own.lowersSp.with === undefined) ? { lowersSp: own.lowersSp.by } : {}),
    ...(lesser !== undefined && burns === undefined ? { other: true as const } : {}),
  };
}

/** What keeps its wearer from the light or the noise of a flashbang (Core PDF p.352, p.361, p.363), from the catalog text; other wording does nothing (#252). */
export function readSenseGuard(description: unknown): { light?: true; noise?: true } {
  const t = typeof description === 'string' ? description.slice(0, TEXT_MAX).replace(/\s+/g, ' ') : '';
  return {
    ...(/\buser (?:is )?immune to (?:blindness or other )?effects caused by (?:dangerous )?flashes of light\b/i.test(t) ? { light: true as const } : {}),
    ...(/\buser (?:is )?immune to (?:deafness or other )?effects caused by (?:dangerously )?loud (?:noises|sounds)\b/i.test(t) ? { noise: true as const } : {}),
  };
}

/** `name`: of the ammunition; only that says what a check is against. */
export function readAmmoEffect(effect: unknown, name?: unknown): AmmoEffect {
  if (typeof effect !== 'string') return { other: true };
  const text = effect.slice(0, TEXT_MAX);
  if (NO_DAMAGE_RE.test(text)) {
    const resist: Resisted | null = readResist(text) ?? readResistedInjuries(text) ?? readSleep(text) ?? readDisables(text);
    if (resist?.injuries && typeof name === 'string' && /\bflashbang\b/i.test(name)) resist.flash = true;
    return { noDamage: true, ...(resist ? { resist } : { other: true }) };
  }
  const ablate = ABLATE_RE.exec(text);
  if (ablate) return { ablate: Number(ablate[1]) };
  const burns = readBurns(text);
  if (burns !== undefined && /\bignite the target\b/i.test(text)) return { burns };
  if (SPARES_RES.every((re) => re.test(text))) return { ablate: 0, spares: true };
  const again = NO_BONUS_RE.test(text) ? AGAIN_RE.exec(text)?.[1] : undefined;
  if (again !== undefined) return { again };
  const [by, adds] = [Number(MISS_RE.exec(text)?.[1]), Number(ADDS_RE.exec(text)?.[1])];
  if (by >= 1 && by <= 10 && adds >= 1 && adds <= 20 && SECOND_RES.every((re) => re.test(text))) return { second: { by, adds } };
  return PLAIN_RE.test(text) ? {} : { other: true };
}

/** The cyberware without which the ammunition does not fire (#553, Core PDF p.346), read from the row's requirements. */
export function readAmmoNeeds(requirements: unknown): string | undefined {
  return typeof requirements === 'string' ? NEEDS_RE.exec(requirements.slice(0, TEXT_MAX))?.[1] : undefined;
}
