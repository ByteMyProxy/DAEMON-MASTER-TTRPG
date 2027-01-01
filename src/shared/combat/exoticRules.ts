/**
 * #598: what the own text of an exotic weapon says of it (Core Rulebook PDF p.96, p.343, p.348-350). The import reads it into
 * `exotic_rules` of the weapon's row; words this does not know give nothing (#252). An object that is there, even an empty one,
 * means that the text was read, so that whatever it does not say is as with the weapon it is like. Pure, server and UI.
 */

/** Families of ammunition a text can name; `AMMO_TYPES` of the catalog without the bullet, which comes in calibres (#597). */
export const EXOTIC_AMMO = ['arrow', 'grenade', 'rocket', 'shell', 'slug'] as const;
export const LOADS_ONLY = ['any', 'non_basic', 'named'] as const;

export interface ExoticLoads {
  type: (typeof EXOTIC_AMMO)[number];
  /** `any`: special ammunition too; `non_basic`: only that; `named`: only the one `named` is the beginning of. */
  only: (typeof LOADS_ONLY)[number];
  named?: string;
}

export interface ExoticRules {
  magazine?: number;
  /** It says something of its magazine or its ammunition that nobody here can read. */
  feed_unclear?: true;
  battery?: { shots: number; hours?: number; cost?: number };
  loads?: ExoticLoads;
  reload_actions?: number;
  min_body?: number;
  /** The BODY is not needed while it is mounted. */
  mountable?: true;
  no_aimed?: true;
  no_autofire?: true;
  autofire_only?: true;
  autofire_rounds?: number;
  autofire_max?: number;
  ignores_sp_below?: number;
  /** Only with the right biometric key. */
  needs_key?: true;
  no_damage?: true;
  /** What a target it hits has to beat, and what happens if they do not. */
  check?: { dv: number; skill: string; injury?: string; disables?: number };
  /** SP it takes off the armor it hits; `with`: only when it is filled so. */
  lowers_sp?: { by: number; with?: string };
  leaves_at_one?: true;
  no_ablation?: true;
  /** What the shooter suffers without protection for that sense. */
  shooter?: { without: 'ear' | 'eye'; injury: string };
  built_in?: string;
  /** The built-in attachment has to be connected before the weapon works. */
  needs_connection?: true;
  /** For cyberlimb options; read by `hostOf` (#609). */
  option_slots?: number;
  /** Room for weapon attachments, which an exotic has only when it says so. */
  attachment_slots?: number;
}

/** [least, most] of every number; caps of the app, not of the book. */
export const EXOTIC_LIMITS = Object.freeze({
  magazine: [1, 200], reload_actions: [2, 5], min_body: [1, 20], autofire_rounds: [1, 200], autofire_max: [2, 10],
  ignores_sp_below: [1, 50], option_slots: [1, 20], attachment_slots: [1, 20], by: [1, 20],
  shots: [1, 200], hours: [1, 1000], cost: [0, 100_000], dv: [1, 30], disables: [1, 10],
} as const satisfies Record<string, readonly [number, number]>);
export const EXOTIC_FLAGS = [
  'feed_unclear', 'mountable', 'no_aimed', 'no_autofire', 'autofire_only', 'needs_key', 'no_damage', 'leaves_at_one', 'no_ablation', 'needs_connection',
] as const satisfies readonly (keyof ExoticRules)[];
export const EXOTIC_NUMBERS = [
  'magazine', 'reload_actions', 'min_body', 'autofire_rounds', 'autofire_max', 'ignores_sp_below', 'option_slots', 'attachment_slots',
] as const satisfies readonly (keyof ExoticRules)[];
/** A name inside the rules: of a Skill, an injury, an ammunition or an attachment. */
export const EXOTIC_NAME = '^[A-Za-z][A-Za-z0-9/& -]{1,59}$';

const TEXT_MAX = 2000;
const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** A number in digits or as one of WORDS; undefined for anything else. */
export function readCount(said: string | undefined): number | undefined {
  if (said === undefined) return undefined;
  const at = WORDS.indexOf(said.toLowerCase());
  const n = at >= 0 ? at + 1 : Number(said);
  return Number.isInteger(n) ? n : undefined;
}
/* In the patterns below `(\d{1,3}|[a-z]{3,6})` is a number, in digits or as one of WORDS (`num` drops every other word), and
 * `([A-Z][A-Za-z/ -]{2,40}?)` a name. Written out, never put together at run time. */

const MAGAZINE_RE = /\b(?:holds|(?:clip|magazine|drum) of) (\d{1,3}|[a-z]{3,6}) (?:Non-Basic )?(?:shots?|rounds?|bullets?|grenades?|rockets?|arrows?|shells?|slugs?)\b/i;
const MAGAZINE_WORD_RE = /\b(?:magazine|clip|drum|holds)\b/i;
const BATTERY_RE = /\bbattery packs that need to be replaced after (\d{1,3}|[a-z]{3,6}) shots\b/i;
const HOURS_RE = /\brechargeable \((\d{1,3}|[a-z]{3,6}) hours?\)/i;
const PACK_COST_RE = /\bExtra battery packs are ([\d,]{1,7}) ?eb\b/i;
const LOADS_NON_BASIC_RE = /\bcan only (?:load|fire) Non-Basic (arrow|grenade|rocket|shell|slug)s?\b/i;
const LOADS_NAMED_RE = /\bcan only (?:load|fire) ([a-z][a-z-]{2,30}) (?:shotgun )?(arrow|grenade|rocket|shell|slug)s?\b/i;
const LOADS_ANY_RE = /\bcapable of firing all forms of (arrow|grenade|rocket|shell|slug)s? Ammunition\b/i;
const LOADS_WORD_RE = /\bcan only (?:load|fire)\b/i;
const RELOAD_RE = /\bReloading this weapon requires using (\d{1,3}|[a-z]{3,6}) Actions\b/i;
const BODY_RE = /\bBODY (\d{1,2}) or higher( unless it is mounted\b)?/;
const NO_AIMED_RE = /\bcannot (?:be used to )?make Aimed Shots\b|\bincapable of (?:Autofire (?:and|or) )?Aimed Shots\b/i;
const NO_AUTOFIRE_RE = /\bincapable of (?:Aimed Shots (?:and|or) )?Autofire\b/i;
const AUTOFIRE_ONLY_RE = /\bcan only be fired using Autofire\b/i;
const AUTOFIRE_ROUNDS_RE = /\bconsumes (\d{1,3}|[a-z]{3,6}) (?:bullets|rounds|shots) with every attack\b/i;
const AUTOFIRE_MAX_RE = /\bup to a maximum of (\d{1,3}|[a-z]{3,6})\b/i;
const IGNORES_RE = /\bignores the target's armor entirely if it is lower than SP (\d{1,2})\b/i;
const KEY_RE = /\bWith the correct biometric key, damage\b/i;
const NO_DAMAGE_RE = /\bInstead of dealing damage\b|\bthus deal no damage\b/i;
const CHECK_RE = /\bforces the target to try to beat an? DV ?(\d{1,2}) ([A-Z][A-Za-z/ -]{2,40}?) Check\b/;
const FAIL_INJURY_RE = /\bIf they fail, they suffer the ([A-Z][A-Za-z/ -]{2,40}?) Critical Injury\b/;
const FAIL_DISABLES_RE = /\bIf they fail, the GM chooses (\d{1,3}|[a-z]{3,6}) pieces of their cyberware\b/i;
const LOWERS_RE = /\blowers the SP of the target's armor [^.]{0,60}?\bby (\d{1,3}|[a-z]{3,6})\b/i;
const FILLED_RE = /\bIf you filled the [a-z ]{3,30} with ([A-Za-z]{3,20})\b/i;
const LEAVES_RE = /\breduce a target to under 1 HP, they are instead Unconscious at 1 HP\b/i;
const NO_ABLATION_RE = /\b(?:doesn't|does not|cannot) ablate armor\b/i;
const SHOOTER_RE = /\bfires this weapon without some form of (ear|eye) protection, they suffer the ([A-Z][A-Za-z/ -]{2,40}?) Critical Injury\b/;
const BUILT_IN_RE = /\bpermanently installed with the ([A-Z][A-Za-z/ -]{2,40}?) weapon attachment\b/;
const CONNECT_RE = /\bmust be connected\b/i;
const SLOTS_RE = /\bContains (\d{1,3}|[a-z]{3,6}) option slots for Cyberarm\b/i;
const ATTACHMENTS_RE = /\bhas (\d{1,3}|[a-z]{3,6}) (?:Weapon )?Attachment Slots?\b/i;
const HANDS_RE = /\b(One|Two)-Handed (?:[A-Z][A-Za-z-]{1,20} ){0,2}Exotic\b/;
const ROF_RE = /\bExotic ([12]) ROF\b/;
const DAMAGE_RE = /\bdeals (\d{1,2}d\d{1,2}) damage with a single shot\b/i;
const SKILL_RE = /\bfired with the ([A-Z][A-Za-z/ -]{2,40}?) Skill instead of\b/;
const QUALITY_RE = /\bAn? (Excellent|Poor) Quality (?:[A-Z][A-Za-z-]{1,20} ){0,3}Exotic\b/;

const inLimit = (key: keyof typeof EXOTIC_LIMITS, n: number): boolean =>
  Number.isInteger(n) && n >= EXOTIC_LIMITS[key][0] && n <= EXOTIC_LIMITS[key][1];

export interface ExoticText {
  rules: ExoticRules;
  /** As printed: the caller knows the Skills there are. */
  skill?: string;
  quality: 'excellent' | 'poor' | 'average';
  hands?: 1 | 2;
  rof?: 1 | 2;
  damage?: string;
}

/** What the text under an exotic weapon's name says. Null: it neither calls itself exotic nor says anything known, so it may be about something else. */
export function readExoticText(text: string): ExoticText | null {
  const t = text.slice(0, TEXT_MAX).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/\b(SP|BODY) ?(\d)(?: ?(\d))?\b/g, (_, word: string, a: string, b = '') => `${word} ${a}${b}`); // the conversion breaks "SP11" into "SP1 1"
  const num = (key: keyof typeof EXOTIC_LIMITS, pattern: RegExp): number | undefined => {
    const n = readCount(pattern.exec(t)?.[1].replace(/,/g, ''));
    return n !== undefined && inLimit(key, n) ? n : undefined;
  };
  const flag = <K extends string>(key: K, on: boolean) => (on ? { [key]: true as const } : {}) as { [P in K]?: true };
  const some = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

  const shots = num('shots', BATTERY_RE);
  const magazine = num('magazine', MAGAZINE_RE);
  const [any, nonBasic, named] = [LOADS_ANY_RE.exec(t), LOADS_NON_BASIC_RE.exec(t), LOADS_NAMED_RE.exec(t)];
  const typed = (hit: RegExpExecArray, group: number) => hit[group].toLowerCase() as ExoticLoads['type'];
  const loads: ExoticLoads | undefined = any ? { type: typed(any, 1), only: 'any' } : nonBasic ? { type: typed(nonBasic, 1), only: 'non_basic' }
    : named ? { type: typed(named, 2), only: 'named', named: named[1].toLowerCase() } : undefined;
  const body = BODY_RE.exec(t);
  const min_body = num('min_body', BODY_RE);
  const check = CHECK_RE.exec(t);
  const dv = num('dv', CHECK_RE);
  const shooter = SHOOTER_RE.exec(t);
  const built = BUILT_IN_RE.exec(t);
  const by = num('by', LOWERS_RE);
  const filled = FILLED_RE.exec(t)?.[1].toLowerCase();
  const ignores = num('ignores_sp_below', IGNORES_RE);
  const autofireOnly = AUTOFIRE_ONLY_RE.test(t);

  const rules: ExoticRules = some({
    magazine,
    ...(shots === undefined ? {} : { battery: some({ shots, hours: num('hours', HOURS_RE), cost: num('cost', PACK_COST_RE) }) }),
    loads,
    ...flag('feed_unclear', shots === undefined && ((magazine === undefined && MAGAZINE_WORD_RE.test(t)) || (!loads && LOADS_WORD_RE.test(t)))),
    reload_actions: num('reload_actions', RELOAD_RE),
    min_body,
    ...flag('mountable', min_body !== undefined && body?.[2] !== undefined),
    ...flag('no_aimed', NO_AIMED_RE.test(t)),
    ...flag('no_autofire', NO_AUTOFIRE_RE.test(t)),
    ...flag('autofire_only', autofireOnly),
    ...(autofireOnly ? { autofire_rounds: num('autofire_rounds', AUTOFIRE_ROUNDS_RE), autofire_max: num('autofire_max', AUTOFIRE_MAX_RE) } : {}),
    ignores_sp_below: ignores,
    ...flag('needs_key', ignores !== undefined && KEY_RE.test(t)),
    ...flag('no_damage', NO_DAMAGE_RE.test(t)),
    ...(check && dv !== undefined ? { check: some({ dv, skill: check[2], injury: FAIL_INJURY_RE.exec(t)?.[1], disables: num('disables', FAIL_DISABLES_RE) }) } : {}),
    ...(by === undefined ? {} : { lowers_sp: { by, ...(filled ? { with: filled } : {}) } }),
    ...flag('leaves_at_one', LEAVES_RE.test(t)),
    ...flag('no_ablation', NO_ABLATION_RE.test(t)),
    ...(shooter ? { shooter: { without: shooter[1] as 'ear' | 'eye', injury: shooter[2] } } : {}),
    ...(built ? { built_in: built[1], ...flag('needs_connection', CONNECT_RE.test(t)) } : {}),
    option_slots: num('option_slots', SLOTS_RE),
    attachment_slots: num('attachment_slots', ATTACHMENTS_RE),
  });
  const skill = SKILL_RE.exec(t)?.[1];
  if (!/\bExotic\b/i.test(t) && Object.keys(rules).length === 0) return null;
  const [hands, rof, damage] = [HANDS_RE.exec(t)?.[1], ROF_RE.exec(t)?.[1], DAMAGE_RE.exec(t)?.[1]];
  return {
    rules, ...(skill ? { skill } : {}), ...(hands ? { hands: hands === 'One' ? 1 as const : 2 as const } : {}), ...(rof ? { rof: Number(rof) as 1 | 2 } : {}),
    ...(damage ? { damage: damage.toLowerCase() } : {}), quality: (QUALITY_RE.exec(t)?.[1].toLowerCase() as 'excellent' | 'poor' | undefined) ?? 'average',
  };
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const NAME_RE = new RegExp(EXOTIC_NAME);
type Test = (v: unknown) => boolean;
const aNumber = (key: keyof typeof EXOTIC_LIMITS): Test => (v) => typeof v === 'number' && inLimit(key, v);
const aName: Test = (v) => typeof v === 'string' && NAME_RE.test(v);
const among = (list: readonly string[]): Test => (v) => typeof v === 'string' && list.includes(v);
/** Only these keys, the ones in `needed` for sure. */
const closed = (tests: Readonly<Record<string, Test>>, needed: readonly string[] = []): Test => {
  const known = new Map(Object.entries(tests));
  return (v) => isRec(v) && needed.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => known.get(k)?.(v[k]) === true);
};

/** The catalog guard for `exotic_rules`; `EXOTIC_RULES_SCHEMA` of the extractor says the same. */
export const isExoticRules: Test = closed({
  ...Object.fromEntries(EXOTIC_FLAGS.map((k): [string, Test] => [k, (v) => v === true])),
  ...Object.fromEntries(EXOTIC_NUMBERS.map((k): [string, Test] => [k, aNumber(k)])),
  battery: closed({ shots: aNumber('shots'), hours: aNumber('hours'), cost: aNumber('cost') }, ['shots']),
  loads: closed({ type: among(EXOTIC_AMMO), only: among(LOADS_ONLY), named: aName }, ['type', 'only']),
  check: closed({ dv: aNumber('dv'), skill: aName, injury: aName, disables: aNumber('disables') }, ['dv', 'skill']),
  lowers_sp: closed({ by: aNumber('by'), with: aName }, ['by']),
  shooter: closed({ without: among(['ear', 'eye']), injury: aName }, ['without', 'injury']),
  built_in: aName,
});

/** The rules of a live catalog row; undefined for an ordinary weapon and an exotic whose text was not read. */
export function exoticRulesOf(weapon: unknown): ExoticRules | undefined {
  if (!isRec(weapon) || !Object.hasOwn(weapon, 'type') || weapon.type !== 'exotic' || !Object.hasOwn(weapon, 'exotic_rules')) return undefined;
  return isExoticRules(weapon.exotic_rules) ? weapon.exotic_rules as ExoticRules : undefined;
}

/** #602: what a weapon's own text asks of whoever fires it, and how it may be fired; empty for every other weapon. */
export interface ShotLimits {
  min_body?: number;
  mountable?: true;
  no_aimed?: true;
  autofire_only?: true;
}
export function shotLimits(rules: ExoticRules | undefined): ShotLimits | undefined {
  if (!rules) return undefined;
  const { min_body, mountable, no_aimed, autofire_only } = rules;
  const limits = { ...(min_body === undefined ? {} : { min_body }), ...(mountable ? { mountable } : {}), ...(no_aimed ? { no_aimed } : {}), ...(autofire_only ? { autofire_only } : {}) };
  return Object.keys(limits).length > 0 ? limits : undefined;
}

/** #602, `item_data` of an owned weapon, server only: its biometric key is set to the character. */
export const BIOMETRIC_KEY = 'biometric_key';

export const EXOTIC_ERRORS = {
  AIMED: 'This weapon cannot make Aimed Shots',
  AUTOFIRE_ONLY: 'This weapon only fires with Autofire',
  BODY_UNKNOWN: 'This weapon needs a minimum BODY, and nobody knows the BODY of whoever fires it',
  NOT_CONNECTED: 'This weapon does not work until its Smartgun Link is connected, with free Interface Plugs or a Subdermal Grip',
  NOT_FILLED: 'This weapon cannot be filled with anything else',
  NO_KEY: 'This weapon has no biometric key',
  DEFENSE_MOUNT: 'A Defense is a mount of its own',
} as const;
export const tooWeakText = ({ min_body, mountable }: ShotLimits): string => `Firing this weapon takes BODY ${min_body}${mountable ? ' unless it is mounted' : ''}`;

/** Why it cannot be fired like that by somebody with this BODY (null: nobody knows it), or null. */
export function limitProblem(limits: ShotLimits | undefined, shot: { mode: 'single' | 'autofire' | 'area'; aimed: boolean; body: number | null | undefined; mounted: boolean }): string | null {
  if (!limits) return null;
  if (limits.autofire_only && shot.mode !== 'autofire') return EXOTIC_ERRORS.AUTOFIRE_ONLY;
  if (limits.no_aimed && shot.aimed) return EXOTIC_ERRORS.AIMED;
  if (limits.min_body === undefined || (limits.mountable && shot.mounted)) return null;
  if (shot.body == null) return EXOTIC_ERRORS.BODY_UNKNOWN;
  return shot.body < limits.min_body ? tooWeakText(limits) : null;
}

export const EXOTIC_ATTACHMENT = 'An exotic weapon takes no attachments';
/** Why no attachment can be fitted, or null (Core PDF p.343, p.348). */
export function attachmentProblem(weapon: { type?: unknown; exotic_rules?: unknown }): string | null {
  return weapon.type === 'exotic' && exoticRulesOf(weapon)?.attachment_slots === undefined ? EXOTIC_ATTACHMENT : null;
}

const AMMO_WORDS: Readonly<Record<ExoticLoads['type'], string>> = { arrow: 'arrows', grenade: 'grenades', rocket: 'rockets', shell: 'shotgun shells', slug: 'slugs' };

/** What is special about an exotic, in short sentences for the player and the GM; empty when its text was not read. */
export function exoticRuleLines(weapon: unknown): string[] {
  const r = exoticRulesOf(weapon);
  if (!r || !isRec(weapon)) return [];
  const { battery, loads, check, lowers_sp: lowers, shooter } = r;
  const kind = loads && AMMO_WORDS[loads.type];
  const say = (on: unknown, text: string): string[] => (on ? [text] : []);
  return [
    ...say(r.magazine !== undefined, `Holds ${r.magazine} rounds`),
    ...say(r.feed_unclear, 'What it loads could not be read from the book'),
    ...say(battery, `Runs on a battery pack: ${battery?.shots} shots${battery?.hours ? `, recharged in ${battery.hours} h` : ''}${battery?.cost ? `, a spare costs ${battery.cost}eb` : ''}`),
    ...(!loads ? say(weapon.ammo_type !== undefined && !battery, 'Basic Ammunition only')
      : [loads.only === 'any' ? `Fires every kind of ${kind}` : loads.only === 'non_basic' ? `Fires only Non-Basic ${kind}` : `Fires only ${loads.named ?? 'one kind of'} ${kind}`]),
    ...say(r.reload_actions, `Reloading takes ${r.reload_actions} Actions, one per Turn`),
    ...say(r.min_body, `Firing it takes BODY ${r.min_body}${r.mountable ? ' unless it is mounted' : ''}`),
    ...say(r.no_aimed, 'No Aimed Shots'),
    ...say(r.no_autofire, 'No Autofire'),
    ...say(r.autofire_only, `Autofire only${r.autofire_rounds ? `, ${r.autofire_rounds} rounds each time` : ''}${r.autofire_max ? `, damage times ${r.autofire_max} at most` : ''}`),
    ...say(r.ignores_sp_below, `Ignores armor below SP ${r.ignores_sp_below}${r.needs_key ? ', with the right biometric key' : ''}`),
    ...say(r.no_damage, 'Deals no damage'),
    ...say(check, `Whoever it hits rolls ${check?.skill} against DV ${check?.dv}; on a failure ${check?.injury ? `they suffer ${check.injury}` : check?.disables ? `${check.disables} pieces of their cyberware or carried electronics stop for a minute` : 'the GM says what happens'}`),
    ...say(lowers, `Takes ${lowers?.by} SP off the armor it hits${lowers?.with ? ` when filled with ${lowers.with}` : ''}`),
    ...say(r.leaves_at_one, 'Leaves its target Unconscious at 1 HP instead of below'),
    ...say(r.no_ablation, 'Does not ablate armor'),
    ...say(weapon.no_critical_injury, 'Causes no Critical Injury'),
    ...say(typeof weapon.burns === 'number', `Damage through armor sets the target on fire: ${weapon.burns} HP each Turn`),
    ...say(shooter, `Without ${shooter?.without} protection the shooter suffers ${shooter?.injury}`),
    ...say(r.built_in, `Built in: ${r.built_in}${r.needs_connection ? ', which has to be connected' : ''}`),
    ...say(r.option_slots, `${r.option_slots} slots for options of a cyberarm, which work while it is worn. Putting it on or taking it off is an Action. It cannot be concealed`),
    ...(r.attachment_slots ? [`${r.attachment_slots} attachment slots`] : weapon.ammo_type !== undefined || battery ? ['No attachments'] : []),
  ];
}
