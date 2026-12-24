// Issue #252. Expected values are hand-derived (Core Rulebook Black ICE tables, plan .omc/02_plans/resolved/issue-252.md).
// Rule: ICE stats come from the catalog row, then (load mode only) the node's stored in-range values; nothing is invented.
// A field that resolves from neither is absent, and iceStatsComplete() is then false.
import { describe, it, expect } from 'vitest';
import { resolveIceStats, pickUsableIceType, deriveActivePrograms, type ResolvedIceStats } from './catalogFallbacks.js';
import { iceStatsComplete } from '../../../shared/data/iceStats.js';
import type { NetrunnerProgram } from '../../../shared/types/gamedata.js';

// Kraken (Core Rulebook PDF p.208): PER 6, SPD 2, ATK 8, DEF 4, REZ 30
const KRAKEN = { per: 6, spd: 2, atk: 8, def: 4, rez: 30 };
// Asp (Core Rulebook PDF p.371): PER 4, SPD 6, ATK 2, DEF 2, REZ 15
const STORED_ASP = { status: 'active', per: 4, spd: 6, atk: 2, def: 2, rez: { current: 15, max: 15 } };

const results: ResolvedIceStats[] = [];
function r(...args: Parameters<typeof resolveIceStats>): ResolvedIceStats {
  const out = resolveIceStats(...args);
  results.push(out);
  return out;
}

describe('resolveIceStats', () => {
  it("catalog Kraken, mode 'load', stored REZ current 0 (placeholder), status 'active'", () => {
    const out = r(KRAKEN, { status: 'active', rez: { current: 0, max: 0 } }, 'load');
    expect(out).toEqual({ per: 6, spd: 2, atk: 8, def: 4, rez: { current: 30, max: 30 } });
    expect(iceStatsComplete(out)).toBe(true);
  });
  it("catalog Kraken, mode 'load', stored REZ current 12", () => {
    expect(r(KRAKEN, { status: 'active', rez: { current: 12, max: 30 } }, 'load').rez).toEqual({ current: 12, max: 30 });
  });
  it("catalog Kraken, mode 'load', stored REZ current 45", () => {
    expect(r(KRAKEN, { status: 'active', rez: { current: 45, max: 45 } }, 'load').rez).toEqual({ current: 30, max: 30 });
  });
  it("catalog Kraken, mode 'generate', stored REZ current 12", () => {
    expect(r(KRAKEN, { status: 'active', rez: { current: 12, max: 30 } }, 'generate').rez).toEqual({ current: 30, max: 30 });
  });
  it("catalog Kraken, mode 'load', stored status 'derezzed', REZ current 0", () => {
    expect(r(KRAKEN, { status: 'derezzed', rez: { current: 0, max: 30 } }, 'load').rez).toEqual({ current: 0, max: 30 });
  });
  it("catalog Kraken, mode 'load', stored status 'destroyed', REZ current 0", () => {
    expect(r(KRAKEN, { status: 'destroyed', rez: { current: 0, max: 30 } }, 'load').rez).toEqual({ current: 0, max: 30 });
  });
  it("catalog Kraken, mode 'load', stored status 'derezzed', REZ current NaN", () => {
    expect(r(KRAKEN, { status: 'derezzed', rez: { current: NaN, max: 30 } }, 'load').rez).toEqual({ current: 0, max: 30 });
  });
  it("catalog Kraken, mode 'load', stored status 'bypassed', REZ current 0", () => {
    expect(r(KRAKEN, { status: 'bypassed', rez: { current: 0, max: 30 } }, 'load').rez).toEqual({ current: 30, max: 30 });
  });
  it("no catalog row, stored Asp stats, mode 'load'", () => {
    const out = r(undefined, STORED_ASP, 'load');
    expect(out).toEqual({ per: 4, spd: 6, atk: 2, def: 2, rez: { current: 15, max: 15 } });
    expect(iceStatsComplete(out)).toBe(true);
  });
  it("no catalog row, stored Asp stats, mode 'generate' (fresh LLM output)", () => {
    const out = r(undefined, STORED_ASP, 'generate');
    expect(out).toEqual({});
    expect(iceStatsComplete(out)).toBe(false);
  });
  it("no catalog row, nothing stored, mode 'load'", () => {
    const out = r(undefined, {}, 'load');
    expect(out).toEqual({});
    expect(iceStatsComplete(out)).toBe(false);
  });
  it('catalog row with only atk 8 / def 4 / rez 30 (per, spd optional in validator), nothing stored', () => {
    const out = r({ atk: 8, def: 4, rez: 30 }, undefined, 'load');
    expect(out).toEqual({ atk: 8, def: 4, rez: { current: 30, max: 30 } });
    expect(out).not.toHaveProperty('per');
    expect(out).not.toHaveProperty('spd');
    expect(iceStatsComplete(out)).toBe(false);
  });
  it("same row, stored per 6 / spd 2, mode 'load'", () => {
    const out = r({ atk: 8, def: 4, rez: 30 }, { status: 'active', per: 6, spd: 2 }, 'load');
    expect(out).toEqual({ per: 6, spd: 2, atk: 8, def: 4, rez: { current: 30, max: 30 } });
    expect(iceStatsComplete(out)).toBe(true);
  });
  it("catalog per '6' (string) and NaN spd, nothing stored", () => {
    const out = r({ per: '6', spd: NaN, atk: 8, def: 4, rez: 30 }, undefined, 'load');
    expect(out).not.toHaveProperty('per');
    expect(out).not.toHaveProperty('spd');
  });
  it("stored per 25, no row, mode 'load'", () => {
    expect(r(undefined, { status: 'active', per: 25 }, 'load')).not.toHaveProperty('per');
  });
  it("stored rez {current:5,max:0}, no row, mode 'load'", () => {
    expect(r(undefined, { status: 'active', rez: { current: 5, max: 0 } }, 'load')).not.toHaveProperty('rez');
  });
  it("legacy stored hp {current:8,max:15} instead of rez, no row, mode 'load'", () => {
    expect(r(undefined, { status: 'active', hp: { current: 8, max: 15 } }, 'load').rez).toEqual({ current: 8, max: 15 });
  });
  // A3: stored rez that is not a plain record falls through to legacy hp, then to absent (no TypeError)
  it("stored rez: null, no row, nothing else, mode 'load'", () => {
    expect(r(undefined, { status: 'active', rez: null }, 'load')).not.toHaveProperty('rez');
  });
  it("stored rez: null with valid legacy hp {8,15}, no row, mode 'load'", () => {
    expect(r(undefined, { status: 'active', rez: null, hp: { current: 8, max: 15 } }, 'load').rez).toEqual({ current: 8, max: 15 });
  });
  it("stored rez: 5, no row, mode 'load'", () => {
    expect(r(undefined, { status: 'active', rez: 5 }, 'load')).not.toHaveProperty('rez');
  });
  it('every present result field is finite for all cases above', () => {
    expect(results.length).toBeGreaterThan(15);
    for (const out of results) {
      for (const f of ['per', 'spd', 'atk', 'def'] as const) {
        if (out[f] !== undefined) expect(Number.isFinite(out[f])).toBe(true);
      }
      if (out.rez !== undefined) {
        expect(Number.isFinite(out.rez.current)).toBe(true);
        expect(Number.isFinite(out.rez.max)).toBe(true);
      }
    }
  });
});

describe('pickUsableIceType', () => {
  it("('skunk', ['kraken'])", () => {
    expect(pickUsableIceType('skunk', ['kraken'])).toBe('kraken');
  });
  it("('skunk', ['skunk','kraken'])", () => {
    expect(pickUsableIceType('skunk', ['skunk', 'kraken'])).toBe('skunk');
  });
  it("('killer', [])", () => {
    expect(pickUsableIceType('killer', [])).toBeUndefined();
  });
});

describe('deriveActivePrograms', () => {
  const sword: NetrunnerProgram = { name: 'Sword', type: 'attacker', cost: 100, slot_cost: 1, stats: { atk: 1, def: 0, rez: 0 } };
  const zetatech: NetrunnerProgram = { name: 'Zetatech', type: 'cyberdeck', cost: 100 };
  const catalog = new Map<string, NetrunnerProgram>([['Sword', sword], ['Zetatech', zetatech]]);

  it("['Sword','Ghost','Zetatech']", () => {
    expect(deriveActivePrograms(['Sword', 'Ghost', 'Zetatech'], n => catalog.get(n))).toEqual({
      programs: [{ id: 'p1', name: 'Sword', type: 'attacker', active: false, rez: null, slots: 1, status: 'ready' }],
      hardware: [],
      unknown: 1,
    });
  });
  it("empty lookup, ['Sword','Ghost','Zetatech']", () => {
    expect(deriveActivePrograms(['Sword', 'Ghost', 'Zetatech'], () => undefined)).toEqual({ programs: [], hardware: [], unknown: 3 });
  });
  it('black_ice catalog entry maps to type attacker', () => {
    const ice: NetrunnerProgram = { name: 'Asp', type: 'black_ice', cost: 100, slot_cost: 2, stats: { per: 4, spd: 6, atk: 2, def: 2, rez: 15 } };
    expect(deriveActivePrograms(['Asp'], () => ice).programs[0].type).toBe('attacker');
  });
  it('hardware is no program (#571)', () => {
    const box = { name: 'Box', type: 'hardware', cost: 100, slot_cost: 2 } as NetrunnerProgram;
    expect(deriveActivePrograms([{ name: 'Box', item_id: 'r1' }], () => box)).toEqual({ programs: [], hardware: [{ name: 'Box', slots: 2, item_id: 'r1' }], unknown: 0 });
  });
  it('[]', () => {
    expect(deriveActivePrograms([], n => catalog.get(n))).toEqual({ programs: [], hardware: [], unknown: 0 });
  });
  it('a #258 example (template) program is not loaded: it counts as unknown', () => {
    const example: NetrunnerProgram = { name: '[EXAMPLE] Program', type: 'attacker', cost: 50, slot_cost: 1, stats: { atk: 2, def: 0, rez: 0 }, source: 'template' };
    expect(deriveActivePrograms(['[EXAMPLE] Program', 'Sword'], n => (n === 'Sword' ? sword : example))).toEqual({
      programs: [{ id: 'p1', name: 'Sword', type: 'attacker', active: false, rez: null, slots: 1, status: 'ready' }],
      hardware: [],
      unknown: 1,
    });
  });
});
