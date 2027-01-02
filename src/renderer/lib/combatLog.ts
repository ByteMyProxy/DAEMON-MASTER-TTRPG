/** #784: the lines of the combat log and the one word that says what a result did. Pure but for `readLog`/`writeLog`. */
import type { AreaAttackResult, CombatResult, SuppressionResult } from '@shared/types/combat';
import type { CombatActionResult } from '@/state/combatStore';
import { damageSummary, unitOf } from '@/lib/damageText';

export interface LogLine { text: string; /** Null: before Initiative, or no fight. */ round: number | null; tag?: string; /** #789: the Turn it was written in (`turnKey`); an undo takes its lines. */ turn?: string }

export const LOG_MAX = 100;
export const KEY = 'daemon-combat-log';
/** Fights whose log this browser keeps: one per campaign that is being played, more or less. */
const FIGHTS_MAX = 5;
const TEXT_MAX = 8000;
const TAG_MAX = 40;

const lost = (before: number, after: number, unit = 'HP') => (before > after ? `-${before - after} ${unit}` : null);

/** Nobody goes below 0 HP, so the numbers alone would say that armor held (Core PDF p.187: such a hit still counts). */
const atZero = (r: Pick<CombatResult, 'hp_before' | 'hp_after' | 'damage'>) => (
  r.hp_before === 0 && r.hp_after === 0 && ((r.damage?.penetrating_damage ?? 0) > 0 || (r.damage?.bonus_damage ?? 0) > 0) ? 'HIT AT 0 HP' : null);

/** #600: a failed check that puts to sleep. */
const asleep = (r: Pick<CombatResult, 'resist'>) => (r.resist?.sleep && r.resist.passed === false && !r.resist.out_already ? 'ASLEEP' : null);

/** #601: a failed check against an EMP. */
const shorted = (r: Pick<CombatResult, 'resist'>) => (r.resist?.disables && r.resist.passed === false ? 'EMP' : null);

const attackTag = (r: CombatResult): string => {
  if (!r.attack.hit) return 'MISS';
  if (r.window) return r.window.hp_after === 0 ? 'GLASS BROKEN' : 'GLASS HELD'; // #593
  if (r.shield) return 'SHIELD';
  if (r.human_shield) return `${lost(r.human_shield.hp_before, r.human_shield.hp_after) ?? 'NO DAMAGE'}, IN THE WAY`;
  if (r.unconscious) return 'UNCONSCIOUS'; // #603
  if (r.damage?.armor_lowered && r.damage.armor_sp > 0) return `ARMOR -${r.damage.armor_sp - r.damage.sp_after_ablation} SP`;
  if (r.vehicle?.destroyed) return r.hp_before > 0 ? 'DESTROYED' : 'DESTROYED ALREADY'; // #590
  return lost(r.hp_before, r.hp_after, unitOf(r)) ?? atZero(r) ?? asleep(r) ?? shorted(r) ?? (r.damage && !r.resist ? 'ARMOR HELD' : 'NO DAMAGE');
};
const areaTag = (r: AreaAttackResult): string => {
  if (!r.attack.hit && !r.placed) return 'MISS';
  // #590: SDP are no HP, so they are counted for themselves
  const sdp = r.targets.reduce((sum, t) => sum + (t.vehicle ? Math.max(0, t.hp_before - t.hp_after) : 0), 0);
  const total = r.targets.reduce((sum, t) => sum + (t.vehicle ? 0 : Math.max(0, t.hp_before - t.hp_after)) + (t.human_shield ? Math.max(0, t.human_shield.hp_before - t.human_shield.hp_after) : 0), 0);
  return ([lost(total, 0), lost(sdp, 0, 'SDP')].filter(Boolean).join(', ') || null) ?? r.targets.filter((t) => !t.vehicle).map(atZero).find((t) => t !== null) ?? r.targets.map(asleep).find((t) => t !== null) ?? r.targets.map(shorted).find((t) => t !== null) ?? 'NO DAMAGE';
};
const suppressionTag = (r: SuppressionResult): string => {
  const down = r.targets.filter((t) => t.must_take_cover).length;
  return down > 0 ? `${down} TO COVER` : 'HOLD OUT';
};

/** What a result comes down to; undefined when its text says it all. */
export function resultTag(r: CombatActionResult | null): string | undefined {
  if (r === null) return undefined;
  if ('suppression' in r) return suppressionTag(r);
  if ('area' in r) return areaTag(r);
  if ('attack' in r) return attackTag(r);
  if ('amount_healed' in r) return `+${r.amount_healed} HP`;
  if ('survived' in r) return r.survived ? 'SURVIVED' : 'FAILED';
  return undefined;
}

/** The damage of a hit, for its log line; '' when something else says it (a shield, a poison) or nothing was dealt. */
export function hitDamageText(r: CombatResult): string {
  return r.damage && !r.resist && !r.shield && !r.human_shield && !r.window ? damageSummary(r) : '';
}

/** What a GM's own damage or healing did; undefined for an answer that does not say it. */
export function hpTag(res: unknown): string | undefined {
  const r = (res ?? {}) as Partial<CombatResult>;
  if (!Number.isFinite(r.hp_before) || !Number.isFinite(r.hp_after)) return undefined;
  const change = r.hp_after! - r.hp_before!;
  return change !== 0 ? `${change > 0 ? '+' : ''}${change} HP` : atZero(r as CombatResult) ?? 'NO DAMAGE';
}

function readAll(): { fight: string; lines: LogLine[] }[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(stored)) return [];
    return stored.slice(0, FIGHTS_MAX).flatMap((f: { fight?: unknown; lines?: unknown } | null) => (
      typeof f?.fight === 'string' && Array.isArray(f.lines) ? [{ fight: f.fight, lines: f.lines.slice(0, LOG_MAX).flatMap(readLine) }] : []));
  } catch {
    return [];
  }
}

/** Another version of the app, or somebody's own hand, may have written it. */
function readLine(raw: { text?: unknown; round?: unknown; tag?: unknown; turn?: unknown } | null): LogLine[] {
  if (typeof raw?.text !== 'string') return [];
  return [{
    text: raw.text.slice(0, TEXT_MAX), round: Number.isInteger(raw.round) ? raw.round as number : null,
    ...(typeof raw.tag === 'string' ? { tag: raw.tag.slice(0, TAG_MAX) } : {}),
    ...(typeof raw.turn === 'string' ? { turn: raw.turn.slice(0, 120) } : {}),
  }];
}

export const readLog = (fight: string): LogLine[] => readAll().find((f) => f.fight === fight)?.lines ?? [];

/** No lines: the fight is over and its log goes. Storage that is full or switched off costs the log its survival of a reload only. */
export function writeLog(fight: string, lines: readonly LogLine[]): void {
  try {
    const rest = readAll().filter((f) => f.fight !== fight);
    localStorage.setItem(KEY, JSON.stringify(lines.length > 0 ? [{ fight, lines: lines.flatMap(readLine) }, ...rest].slice(0, FIGHTS_MAX) : rest));
  } catch { /* see above */ }
}
