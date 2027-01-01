/**
 * Poisons and drugs (#539, Core Rulebook PDF p.182): whoever gets one resists it with Resist Torture/Drugs against its DV. On a failure a
 * poison's dice go straight to HP, and a drug has its effect. Pure, shared by server and renderer; the numbers come from the catalog
 * (`hazards`, kinds `poison` and `drug`). The book gives a drug neither numbers nor an end: the app keeps the name of its effect until the
 * table says that it is over. No Attack, so nothing more for somebody Mortally Wounded. Poison on a weapon or in ammunition has a check of its own.
 */
import { HAZARD_INTENSITIES, type DrugHazardRow, type HazardIntensity, type HazardRow, type PoisonHazardRow } from '../types/gamedata.js';
import type { DoseResult } from '../types/combat.js';
import { capCodePoints, stripInvisible } from '../utils/displayText.js';
import { asObject, ownValue } from '../utils/rawObject.js';
import { STABILIZATION_LOST } from './rules.js';

export const DOSE_KINDS = ['poison', 'drug'] as const;
export type DoseKind = (typeof DOSE_KINDS)[number];
export const RESIST_SKILL = 'Resist Torture/Drugs';

export const DOSE_ERRORS = {
  /** 400 */
  INVALID: 'Invalid poison or drug',
  /** 409s */
  NO_DATA: 'The rulebook data for poisons and drugs is missing: import the Core Rulebook first',
  STAT: 'It takes a Resist Torture/Drugs check, and the WILL of the one who gets it is not known',
  ALREADY: 'This drug is in them already',
  NOT_ON: 'This drug is not in them',
  /** #600 */
  MACHINE: 'Nothing of them is flesh: poison and drugs do nothing',
  /** The window's own */
  FAILED: 'The poison or drug could not be resolved',
} as const;

/** Who gets it: a combatant's id, a name the GM gives, or nobody: the character. */
interface Whom { who?: { id: string } | { name: string } }
export interface DoseRequest extends Whom { kind: DoseKind; intensity: HazardIntensity }
/** Without `intensity` every drug is over. */
export interface DrugEndRequest extends Whom { intensity?: HazardIntensity }

const NAME_MAX = 200;
function readWhom(o: object, isId: (v: string) => boolean): Whom | null {
  const [id, name] = [ownValue(o, 'combatant_id'), ownValue(o, 'name')];
  if (id !== undefined) return name === undefined && typeof id === 'string' && isId(id) ? { who: { id } } : null;
  if (name === undefined) return {};
  return typeof name === 'string' && name.trim() !== '' && name.length <= NAME_MAX ? { who: { name: name.trim() } } : null;
}
const only = (o: object, ...keys: string[]): boolean => Object.keys(o).every((k) => ['campaign_id', 'combatant_id', 'name', ...keys].includes(k));
const intensityOf = (raw: unknown): HazardIntensity | undefined => HAZARD_INTENSITIES.find((i) => i === raw);

/** Request bodies, strict. */
export function readDoseRequest(body: unknown, isId: (v: string) => boolean): DoseRequest | null {
  const o = asObject(body);
  const whom = o && only(o, 'kind', 'intensity') ? readWhom(o, isId) : null;
  const [kind, intensity] = [DOSE_KINDS.find((k) => k === ownValue(o, 'kind')), intensityOf(ownValue(o, 'intensity'))];
  return whom && kind && intensity ? { ...whom, kind, intensity } : null;
}
export function readDrugEnd(body: unknown, isId: (v: string) => boolean): DrugEndRequest | null {
  const o = asObject(body);
  const whom = o && only(o, 'intensity') ? readWhom(o, isId) : null;
  const raw = ownValue(o, 'intensity');
  const intensity = intensityOf(raw);
  return whom && (raw === undefined || intensity) ? { ...whom, ...(intensity ? { intensity } : {}) } : null;
}

export const doseRule = (rows: readonly HazardRow[], kind: DoseKind, intensity: HazardIntensity): PoisonHazardRow | DrugHazardRow | undefined =>
  rows.flatMap((r) => ((r.kind === 'poison' || r.kind === 'drug') && r.kind === kind && r.intensity === intensity ? [r] : []))[0];

/** A drug somebody did not resist. */
export interface Drugged { intensity: HazardIntensity; effect: string }
const EFFECT_MAX = 100;
/** Also stands in prompts. Brackets go last: `stripInvisible` can make one out of a full-width character. */
const cleanEffect = (raw: unknown): string => (typeof raw === 'string' ? capCodePoints(stripInvisible(raw.slice(0, 1000).replace(/\s+/g, ' ')).replace(/[<>\s]+/g, ' ').trim(), EFFECT_MAX).trim() : '');

/** The stored drugs, one per intensity; an entry that cannot be read is left out. */
export function readDrugged(raw: unknown): Drugged[] {
  const list = (Array.isArray(raw) ? raw.slice(0, 20) : []).map(asObject);
  return HAZARD_INTENSITIES.flatMap((intensity) => {
    const effect = cleanEffect(ownValue(list.find((o) => ownValue(o, 'intensity') === intensity) ?? null, 'effect'));
    return effect === '' ? [] : [{ intensity, effect }];
  });
}
/** The effects of the drugs in somebody and the street drugs they are on (#611), as names. */
export const drugEffects = (c: { drugged?: readonly Drugged[]; street_drugs?: readonly { name: string }[] }): string[] => [...(c.drugged ?? []).map((d) => d.effect), ...(c.street_drugs ?? []).map((d) => d.name)];
export const druggedText = (drugged: readonly Drugged[] | undefined): string | null => (drugged?.length ? `Drugged: ${drugEffects({ drugged }).join(', ')}` : null);

/** So that the outcome after them still fits into what the GM is told (`TOLD_TEXT_MAX`). */
const TERMS_MAX = 200;
const signed = (n: number): string => (n < 0 ? `−${-n}` : `+${n}`);
/** What happened, for the card, the log and the GM. */
export function doseText({ name, kind, intensity, check, damage, hp_after, effect, stabilization_lost }: DoseResult): string {
  const terms = capCodePoints(check.applied_modifiers?.map((m) => `${signed(m.value)} ${m.label}`).join(', ') ?? '', TERMS_MAX);
  const start = `${name} gets a ${intensity} ${kind}: ${RESIST_SKILL} ${check.total}${terms ? ` (${terms})` : ''} vs DV ${check.dv}`;
  if (check.passed) return `${start}, resisted. No effect.`;
  if (kind === 'drug') return `${start}, not resisted. Effect: ${effect}.`;
  return `${start}, not resisted. ${damage} straight to HP, HP ${hp_after}${stabilization_lost ? `, ${STABILIZATION_LOST}` : ''}.`;
}
export const drugEndText = (name: string, ended: readonly Drugged[]): string => `${name}: no longer under the effect of a drug (${drugEffects({ drugged: ended }).join(', ')}).`;
