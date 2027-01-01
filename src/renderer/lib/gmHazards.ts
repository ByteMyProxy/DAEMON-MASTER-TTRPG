// #537, #538, #601: hazards, falls, exposure and what an EMP puts out the GM tells in `state_mutations`: the field says which, the value names who. The server decides.
import type { MechanicsBlock, StateMutation } from '@shared/types/chat';
import { HAZARD_ERRORS, HAZARD_NAMES, HAZARD_REFUSALS, type HazardName } from '@shared/combat/hazards';
import { GRAPPLE_ERRORS } from '@shared/combat/grapple';
import { DYING_ERRORS } from '@shared/combat/dying';
import { DOSE_ERRORS, doseText, drugEndText } from '@shared/combat/doses';
import { EXPOSURE_ERRORS } from '@shared/combat/exposure';
import { FALL_ERRORS, fallText } from '@shared/combat/falling';
import type { DoseResult, DrugEndResult, FallResult, HazardResult } from '@shared/types/combat';
import { ApiError } from '@/lib/api';
import { GM_COMBAT_ERRORS, type GmCombatOutcome, type GmPost } from '@/lib/gmCombat';
import { hazardResultText } from '@/lib/hazards';
import { isSide } from '@shared/data/cyberwareMounts';
import { FLASH_ERRORS, flashText } from '@shared/rules/drugEffects';
import { SHORTED_ERRORS } from '@shared/data/cyberwareCondition';
import { restoredSince } from '@/state/restoreRevisionStore';

/** Invented cap for one message. */
export const MAX_GM_HAZARDS = 3;
const REFUSALS: ReadonlySet<string> = new Set<string>([...HAZARD_REFUSALS, ...Object.values(FALL_ERRORS), ...Object.values(EXPOSURE_ERRORS), ...Object.values(DOSE_ERRORS), ...Object.values(SHORTED_ERRORS), ...Object.values(FLASH_ERRORS), GRAPPLE_ERRORS.NO_BODY, DYING_ERRORS.DEAD]);

export const isGmHazard = (m: StateMutation): boolean => /^(?:hazard|fall|dose|emp|drug)\./i.test(m.field);
export const hasGmHazard = (block: MechanicsBlock): boolean => (block.state_mutations ?? []).some(isGmHazard);
/** What the card shows for the mutation itself; stored model text can have any shape. */
export const hazardLabel = (m: StateMutation): string => (typeof m.value === 'string' ? m.value : '?');

interface Step { path: string; body: Record<string, unknown>; text: (result: unknown) => string }
interface EmpPick { name: string; left: number }
const empText = ({ name, left }: EmpPick): string => `Shorted out: ${name}${left > 0 ? `; ${left} more to pick` : ''}`;
const FALL_WORDS = ['edge', 'grapple', 'cyberlegs'];

/** `fall.<m/yds>` or `fall.fatal`, each with what helps; `hazard.<name>[.<level>|.now]`; `hazard.end.<name>`; `dose.<kind>.<intensity>`,
 * `dose.end[.<intensity>]` (#539); `emp.out[.<side>]` (#601), whose value is the piece; `drug.flash` (#612). The server checks the values. */
function stepOf({ field, value }: StateMutation): Step | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const [kind, first, second, ...more] = field.toLowerCase().split('.');
  if (kind === 'fall') {
    const words = second === undefined ? [] : [second, ...more];
    if (!(first === 'fatal' || /^\d{1,3}$/.test(first ?? '')) || !words.every((w) => FALL_WORDS.includes(w))) return null;
    return { path: 'fall', body: { name: value, ...(first === 'fatal' ? { fatal: true } : { distance: Number(first) }), ...Object.fromEntries(words.map((w) => [w, true])) }, text: (r) => fallText(r as FallResult) };
  }
  if (kind === 'emp') {
    if (first !== 'out' || more.length > 0 || (second !== undefined && !isSide(second))) return null;
    return { path: 'emp', body: { name: value, ...(second === undefined ? {} : { side: second }) }, text: (r) => empText(r as EmpPick) };
  }
  if (kind === 'drug') return first === 'flash' && second === undefined ? { path: 'flash-out', body: { name: value }, text: (r) => flashText((r as { flashed: { name: string; now: boolean } }).flashed) } : null; // #612
  const end = first === 'end';
  if (kind === 'dose') {
    if (more.length > 0) return null;
    return end
      ? { path: 'dose/end', body: { name: value, ...(second === undefined ? {} : { intensity: second }) }, text: (r) => drugEndText((r as DrugEndResult).name, (r as DrugEndResult).ended) }
      : { path: 'dose', body: { name: value, kind: first, intensity: second }, text: (r) => doseText(r as DoseResult) };
  }
  if ((end ? second : first) === 'exposure') {
    if (more.length > 0 || (!end && second !== undefined)) return null;
    return { path: 'exposure', body: { name: value, on: !end }, text: () => `${value}: ${end ? 'no longer exposed to the elements' : 'exposed to the elements'}` };
  }
  const hazard = HAZARD_NAMES.find((h): h is HazardName => h === (end ? second : first));
  if (!hazard || more.length > 0) return null;
  const step = (body: Record<string, unknown>): Step => ({ path: end ? 'hazard/end' : 'hazard', body: { name: value, hazard, ...body }, text: (r) => hazardResultText(r as HazardResult, end) });
  return step(end || second === undefined ? {} : second === 'now' ? { out_of_breath: true } : { level: second });
}

export async function applyGmHazards(campaignId: string, block: MechanicsBlock, post: GmPost): Promise<GmCombatOutcome[]> {
  const all = (block.state_mutations ?? []).filter(isGmHazard);
  const out: GmCombatOutcome[] = [];
  const restored = restoredSince();
  for (const mutation of all.slice(0, MAX_GM_HAZARDS)) {
    if (restored()) return out;
    const step = stepOf(mutation);
    if (!step) { out.push({ kind: 'refused', text: HAZARD_ERRORS.INVALID }); continue; }
    try {
      out.push({ kind: 'applied', text: step.text(await post(`/api/game/${step.path}`, { campaign_id: campaignId, ...step.body })) });
    } catch (err) {
      const limited = err instanceof ApiError && err.status === 429;
      out.push({ kind: 'refused', text: limited ? GM_COMBAT_ERRORS.RATE_LIMITED : err instanceof ApiError && REFUSALS.has(err.message) ? err.message : HAZARD_ERRORS.FAILED });
      if (limited) return out;
    }
  }
  if (all.length > MAX_GM_HAZARDS) out.push({ kind: 'refused', text: HAZARD_ERRORS.TOO_MANY });
  return out;
}
