/** Demons in an Architecture (Core PDF p.213). Pure; stats come from the catalog row or are left out, never made up (#252). */
import { DEMON_STAT_LIMITS } from '../data/catalogGuards.js';
import { programNameKey, type DemonStats, type NetrunnerProgram } from '../types/gamedata.js';
import type { DemonNode } from '../types/netrun.js';
import { plainText } from './abilities.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const inLimits = (key: keyof DemonStats, v: unknown): v is number =>
  Number.isInteger(v) && (v as number) >= DEMON_STAT_LIMITS[key].min && (v as number) <= DEMON_STAT_LIMITS[key].max;

/** The catalog row of a Demon, by name in any spelling the catalog treats as one. */
export function demonRow(programs: readonly NetrunnerProgram[], name: string): NetrunnerProgram | undefined {
  const key = programNameKey(name);
  return programs.find((p) => p.type === 'demon' && p.source !== 'template' && programNameKey(p.name) === key);
}

/** The Demon of floor `at` from a file or a run. It may lack stats: `demonComplete` decides whether it can be used. */
export function readDemon(raw: unknown, at: number, programs: readonly NetrunnerProgram[], inRun: boolean): DemonNode | undefined {
  if (!isRec(raw) || typeof raw.name !== 'string') return undefined;
  const row = demonRow(programs, raw.name);
  const name = plainText(row?.name ?? raw.name, 100);
  if (!name) return undefined;
  const { rez, status, met, waits_for } = raw;
  const stored: Rec = isRec(rez) ? rez : {};
  const stat = (key: keyof DemonStats, own: unknown) => [row?.demon_stats?.[key], own].find((v) => inLimits(key, v)) as number | undefined;
  const max = stat('rez', stored.max);
  const down = status === 'derezzed';
  const { current } = stored;
  const left = typeof current === 'number' && Number.isFinite(current) && current > 0 ? current : undefined;
  return {
    id: `demon-${at}`,
    name,
    status: down ? 'derezzed' : 'active',
    ...(max === undefined ? {} : { rez: { current: down ? 0 : Math.min(left ?? max, max), max } }),
    interface: stat('interface', raw.interface),
    net_actions: stat('net_actions', raw.net_actions),
    combat_number: stat('combat_number', raw.combat_number),
    ...(inRun && !down && Number.isInteger(met) ? { met } : {}),
    ...(typeof waits_for === 'string' && /^\w{1,10}$/.test(waits_for) ? { waits_for } : {}),
  } as DemonNode;
}

/** All of its stats are known. */
export function demonComplete({ rez, interface: rank, net_actions, combat_number }: DemonNode): boolean {
  return inLimits('rez', rez?.max) && inLimits('interface', rank) && inLimits('net_actions', net_actions) && inLimits('combat_number', combat_number);
}
