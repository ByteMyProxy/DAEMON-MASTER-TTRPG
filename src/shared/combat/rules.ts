/**
 * Pure Cyberpunk RED combat rules shared by the server (CombatService) and the UI (CombatPage).
 * References are Core Rulebook sections; every input is treated as untrusted (`unknown`).
 */
import { rollD10 } from '../dice/index.js';
import type { RngFn } from '../dice/index.js';

export type HealSkill = 'First Aid' | 'Paramedic' | 'Surgery';
export const HEAL_SKILLS: readonly HealSkill[] = ['First Aid', 'Paramedic', 'Surgery'];

/** Stabilization is TECH + First Aid or Paramedic + 1d10 (Cybertech cannot stabilize). */
export type StabilizeSkill = 'First Aid' | 'Paramedic';
export const STABILIZE_SKILLS: readonly StabilizeSkill[] = ['First Aid', 'Paramedic'];

export type TreatmentKind = 'quick_fix' | 'treatment';
export const TREATMENT_KINDS: readonly TreatmentKind[] = ['quick_fix', 'treatment'];

/** Melee weapons and Martial Arts ignore half the SP (rounded up); Brawling and ranged attacks do not. */
export type AttackKind = 'ranged' | 'melee' | 'martial_arts' | 'brawling';
export const ATTACK_KINDS: readonly AttackKind[] = ['ranged', 'melee', 'martial_arts', 'brawling'];

/**
 * Aimed Shot pool modifier (Core Rulebook PDF p.728): an attack aimed at a specific location (e.g. the head) takes -8
 * to the attack check. Applied by the #468 `aimed` modifier provider.
 */
export const AIMED_SHOT_MODIFIER = -8;

export type TreatmentOption = { skill: HealSkill; dv: number };

const MAX_TREATMENT_TEXT = 500;
const OR_SPLIT = /[ \t]{1,5}or[ \t]{1,5}/i;
const OPTION_PART = /^(First Aid|Paramedic|Surgery)(?:[ \t]{1,3}DV[ \t]{0,2}(\d{1,2}))?$/i;

/**
 * Parse a critical-injury Quick Fix / Treatment cell ("Paramedic DV15 or Surgery DV13").
 * A part without a DV takes the DV of the next part to its right ("First Aid or Paramedic DV13" => both 13).
 * Returns null for anything that is not machine-readable (non-string, > 500 chars, unknown skill, DV outside 6-30).
 */
export function parseTreatmentOptions(text: unknown): TreatmentOption[] | 'N/A' | 'permanent' | null {
  if (typeof text !== 'string' || text.length > MAX_TREATMENT_TEXT) return null;
  const trimmed = text.trim();
  if (/^N\/A$/i.test(trimmed)) return 'N/A';
  if (/^Quick Fix removes Injury Effect permanently\.?$/i.test(trimmed)) return 'permanent';

  const parts = trimmed.split(OR_SPLIT);
  if (parts.length > 4) return null;
  const parsed: { skill: HealSkill; dv: number | undefined }[] = [];
  for (const part of parts) {
    const m = OPTION_PART.exec(part);
    if (!m) return null;
    const skill = HEAL_SKILLS.find(s => s.toLowerCase() === m[1].toLowerCase());
    if (!skill) return null;
    parsed.push({ skill, dv: m[2] === undefined ? undefined : Number(m[2]) });
  }
  const options: TreatmentOption[] = new Array(parsed.length);
  let nextDv: number | undefined;
  for (let i = parsed.length - 1; i >= 0; i--) {
    const dv = parsed[i].dv ?? nextDv;
    if (dv === undefined || dv < 6 || dv > 30) return null;
    options[i] = { skill: parsed[i].skill, dv };
    nextDv = dv;
  }
  return options;
}

export type WoundState = 'full' | 'light' | 'serious' | 'mortal';

/** Lightly: less than full HP; Seriously: less than 1/2 HP (round up); Mortally: less than 1 HP. */
export function woundState(hp: number, max: number): WoundState {
  if (hp < 1) return 'mortal';
  if (hp < Math.ceil(max / 2)) return 'serious';
  if (hp < max) return 'light';
  return 'full';
}

export const stabilizationDv: Readonly<Record<Exclude<WoundState, 'full'>, number>> = {
  light: 10,
  serious: 13,
  mortal: 15,
};

/** `treated` = removed permanently; `quick_fixed` = removed until the end of the day (Rest). */
export function injuryEffectActive(injury: { treated?: unknown; quick_fixed?: unknown }): boolean {
  return !injury.treated && !injury.quick_fixed;
}

export type BodyDamageDice = '1d6' | '2d6' | '3d6' | '4d6';

function bodyDamageDice(body: number): BodyDamageDice {
  if (!Number.isFinite(body) || body <= 4) return '1d6';
  if (body <= 6) return '2d6';
  if (body <= 10) return '3d6';
  return '4d6';
}

/** Brawling damage by BODY; with a Cyberarm it is always at least 2d6. */
export function brawlingDamageDice(body: number, cyberarm: boolean): BodyDamageDice {
  const dice = bodyDamageDice(body);
  return cyberarm && dice === '1d6' ? '2d6' : dice;
}

/** Martial Arts damage by BODY (the table has no Cyberarm rule). */
export function martialArtsDamageDice(body: number): BodyDamageDice {
  return bodyDamageDice(body);
}

const MAX_CYBERWARE_SCAN = 100;

function hasActiveCyberware(character: unknown, wanted: string): boolean {
  if (!character || typeof character !== 'object') return false;
  const cyberware = (character as { cyberware?: unknown }).cyberware;
  if (!Array.isArray(cyberware)) return false;
  for (const entry of cyberware.slice(0, MAX_CYBERWARE_SCAN)) {
    if (typeof entry === 'string') {
      if (entry.trim().toLowerCase() === wanted) return true;
    } else if (entry && typeof entry === 'object') {
      const { name, active } = entry as { name?: unknown; active?: unknown };
      if (typeof name === 'string' && name.trim().toLowerCase() === wanted && active !== false) return true;
    }
  }
  return false;
}

export function hasCyberarm(character: unknown): boolean {
  return hasActiveCyberware(character, 'cyberarm');
}

/** Enhanced Antibodies double natural healing (BODY x 2 per day). */
export function hasEnhancedAntibodies(character: unknown): boolean {
  return hasActiveCyberware(character, 'enhanced antibodies');
}

const MAX_TIE_ROUNDS = 20;

function compareRollsDesc(a: number[] | undefined, b: number[] | undefined): number {
  const x = a ?? [];
  const y = b ?? [];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    if (x[i] !== y[i]) return y[i] - x[i];
  }
  return 0;
}

/**
 * Initiative order, highest first. Ties are resolved "by rolling again": each tied member rolls a d10,
 * members still tied re-roll, at most 20 rounds, then id order.
 * `tieBreaks` (optional, updated in place) keeps settled rolls per id: a tied group whose members all have
 * an entry reuses them (no rng call); otherwise the whole group rolls fresh. Callers delete the entry of an
 * id whose initiative changes.
 */
export function orderInitiative(
  entries: readonly { id: string; initiative: number }[],
  rng?: RngFn,
  tieBreaks?: Map<string, number[]>,
): string[] {
  const value = (n: number) => (Number.isFinite(n) ? n : -Infinity);
  const sorted = [...entries].sort((a, b) => value(b.initiative) - value(a.initiative));
  const out: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i + 1;
    while (j < sorted.length && value(sorted[j].initiative) === value(sorted[i].initiative)) j++;
    const group = sorted.slice(i, j);
    i = j;
    if (group.length === 1) {
      out.push(group[0].id);
      continue;
    }

    let rolls: Map<string, number[]>;
    if (tieBreaks && group.every(e => tieBreaks.has(e.id))) {
      rolls = new Map(group.map(e => [e.id, tieBreaks.get(e.id)!]));
    } else {
      rolls = new Map(group.map(e => [e.id, [] as number[]]));
      const settle = (ids: string[], round: number) => {
        if (ids.length < 2 || round >= MAX_TIE_ROUNDS) return;
        const byRoll = new Map<number, string[]>();
        for (const id of ids) {
          const r = rollD10(rng);
          rolls.get(id)!.push(r);
          byRoll.set(r, [...(byRoll.get(r) ?? []), id]);
        }
        for (const still of byRoll.values()) settle(still, round + 1);
      };
      settle(group.map(e => e.id), 0);
      if (tieBreaks) for (const [id, r] of rolls) tieBreaks.set(id, r);
    }

    const ordered = group
      .map(e => e.id)
      .sort((a, b) => compareRollsDesc(rolls.get(a), rolls.get(b)) || (a < b ? -1 : a > b ? 1 : 0));
    out.push(...ordered);
  }
  return out;
}
