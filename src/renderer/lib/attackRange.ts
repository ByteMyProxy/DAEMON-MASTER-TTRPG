/** #519: what the Attack form shows of the range table and of one Attack Action. Pure; the server decides. */
import { RANGE_ERRORS, bandAt, rangeNamesOf, rangeRowByLabel, rangeRowFor } from '@shared/combat/rangeTable';
import { actionNow, attackRof, nextAttack, type Rof } from '@shared/combat/attackAction';
import { weaponRowFacts, type WeaponRowFacts } from '@shared/combat/derivedStats';
import { namedWeapon } from '@shared/data/cyberweapon';
import { npcWeaponKind, type AttackKind } from '@shared/combat/rules';
import { MAX_DISTANCE, type AttackBonusView } from '@shared/data/attackBonus';
import type { CombatResult, CombatantView } from '@shared/types/combat';
import type { RangeBand, RangeMode, RangeTableRow, Weapon } from '@shared/types/gamedata';

const span = (b: { from: number; to: number }): string => `${b.from}–${b.to} m/yds`;

export const bandLabel = (b: RangeBand): string => `${span(b)} (${b.dv === null ? 'out of range' : `DV ${b.dv}`})`;

/** The weapon types of these entries. The caller passes those of one way to fire (#271). */
export const rangeTypes = (rows: readonly RangeTableRow[]): string[] => rows.map((r) => r.weapon);

/** What the player said about the shot: the start of a band, the exact distance when it matters, a weapon type when the weapon has none. */
export interface RangeChoice { type: string; band: string; exact: string }
export const NO_RANGE: RangeChoice = { type: '', band: '', exact: '' };

export interface RangeView {
  /** The weapon itself says its type. */
  known: boolean;
  row?: RangeTableRow;
  band?: RangeBand;
  /** A cyberoptic starts to help inside this band (#551): the exact distance decides. */
  asksExact: boolean;
}

export function rangeView(rows: readonly RangeTableRow[], names: readonly string[], choice: RangeChoice, bonuses: readonly AttackBonusView[], mode: RangeMode = 'single'): RangeView {
  const own = rangeRowFor(rows, names, mode);
  const row = own ?? (choice.type === '' ? undefined : rangeRowByLabel(rows, choice.type, mode));
  const band = choice.band === '' ? undefined : row?.bands.find((b) => b.dv !== null && String(b.from) === choice.band);
  const asksExact = band !== undefined && bonuses.some((b) => b.kind === 'range' && b.min_range > band.from && b.min_range <= band.to);
  return { known: own !== undefined, asksExact, ...(row && { row }), ...(band && { band }) };
}

export const RANGE_REQUIRED = 'Choose the range';

/** The distance to send: the exact one when it was asked for and given, else the start of the band. */
export function rangeDistance(view: RangeView, choice: RangeChoice): { ok: true; distance: number } | { ok: false; error: string } {
  if (!view.row) return { ok: false, error: RANGE_ERRORS.TYPE_UNKNOWN };
  if (!view.band) return { ok: false, error: RANGE_REQUIRED };
  const text = view.asksExact ? choice.exact.trim() : '';
  if (text === '') return { ok: true, distance: view.band.from };
  const n = /^\d{1,5}$/.test(text) ? Number(text) : NaN;
  if (!(n <= MAX_DISTANCE) || bandAt(view.row, n) !== view.band) return { ok: false, error: `The distance must be a whole number in this range (${span(view.band)})` };
  return { ok: true, distance: n };
}

/** Where the DV of a shot came from; '' for an attack without one. */
export function rangeText(r: Pick<CombatResult, 'range'>): string {
  return r.range ? `Range table: ${r.range.weapon}, ${span(r.range)}, DV ${r.range.dv}` : '';
}

/** #524: `grenade` = thrown, not a weapon of the catalog: the dice are the launcher's. */
export interface NamedWeapon { name: string; facts: WeaponRowFacts; rangeNames: string[]; grenade?: true }

/** The catalog weapons of one kind with damage dice, for an attacker without an inventory. */
export function namedWeapons(weapons: readonly Weapon[], kind: AttackKind): NamedWeapon[] {
  const kinds: unknown[] = kind === 'thrown' ? ['thrown', 'melee'] : npcWeaponKind(kind) === null ? [] : [kind]; // #497: any melee weapon can be thrown
  const launcher = kind === 'thrown' ? namedWeapon(weapons, 'Grenade Launcher') : undefined;
  const damage = launcher && weaponRowFacts(null, { ...launcher }).damage;
  const grenade: NamedWeapon[] = damage === undefined ? [] : [{ name: 'Grenade', grenade: true, rangeNames: [], facts: { quality: 'standard', kind: 'thrown', skill: 'Athletics', damage } }];
  return [...grenade, ...weapons.map((w) => ({ name: w.name, facts: weaponRowFacts(null, { ...w }), rangeNames: rangeNamesOf(w) }))
    .filter((w) => kinds.includes(w.facts.kind) && w.facts.damage !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name))];
}

/** What is left of the attacker's Action this Round, for the attack as it stands; '' while Rounds are not counted or nothing is used. */
export function actionLine(attacker: Pick<CombatantView, 'turn_action'>, round: number | null, attack: { kind: AttackKind; rof?: Rof; aimed: boolean }): { text: string; blocked: boolean } {
  const now = actionNow(attacker.turn_action, round);
  if (now === null || round === null) return { text: '', blocked: false };
  const next = nextAttack(now, round, { rof: attackRof(attack.kind, attack.rof), aimed: attack.aimed });
  return 'refused' in next ? { text: next.refused, blocked: true } : { text: 'One more attack in this Action.', blocked: false };
}
