// #468 Phase 3 (plan .omc/02_plans/resolved/issue-468.md): server modifier provider registry and resolveSkillRoll.
// Labels are invented [EXAMPLE] data (RTG policy); rolls come from a strict `seq` rng.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  MODIFIER_PROVIDERS,
  aimedShotProvider,
  attackGearProvider,
  chipProvider,
  fearProvider,
  grappleProvider,
  woundProvider,
  cyberwareSkillProvider,
  drugProvider,
  roleProvider,
  speedwareProvider,
  qualityProvider,
  buildAppliedModifiers,
  resolveSkillRoll,
} from './modifierPipeline.js';
import type { ModifierRegistry } from './modifierPipeline.js';
import type { RngFn } from '../../../shared/dice/index.js';
import type { RollModifier } from '../../../shared/dice/modifiers.js';

function seq(values: number[]): RngFn {
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error(`rng exhausted after ${values.length} rolls`);
    return values[i++];
  };
}

const DIM: RollModifier = { source: 'situational', label: '[EXAMPLE] Dim light', value: -2 };
const FOOTING: RollModifier = { source: 'manual', label: '[EXAMPLE] Bad footing', value: -1 };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('modifier pipeline (#468)', () => {
  it('the aimed-shot provider adds one named term for an aimed attack only', () => {
    expect(aimedShotProvider({ aimed: true })).toEqual([{ source: 'aimed', label: 'Aimed Shot', value: -8 }]);
    expect(aimedShotProvider({ aimed: false })).toEqual([]);
    expect(aimedShotProvider({})).toEqual([]);
    expect(buildAppliedModifiers('attack', { aimed: true }, [])).toEqual([{ source: 'aimed', label: 'Aimed Shot', value: -8 }]);
    expect(buildAppliedModifiers('defense', { aimed: true }, [])).toEqual([]);
  });

  it('#470: the wound provider gives serious -2 and mortal -4, nothing otherwise', () => {
    expect(woundProvider({ wound: 'serious' })).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    expect(woundProvider({ wound: 'mortal' })).toEqual([{ source: 'wound', label: 'Mortally Wounded', value: -4 }]);
    expect(woundProvider({ wound: 'light' })).toEqual([]);
    expect(woundProvider({ wound: 'full' })).toEqual([]);
    expect(woundProvider({ wound: null })).toEqual([]);
    expect(woundProvider({})).toEqual([]);
  });

  it('#470: the quality provider adds +1 for an excellent weapon only', () => {
    expect(qualityProvider({ weaponQuality: 'excellent' })).toEqual([{ source: 'quality', label: 'Excellent Quality', value: 1 }]);
    expect(qualityProvider({ weaponQuality: 'standard' })).toEqual([]);
    expect(qualityProvider({ weaponQuality: 'poor' })).toEqual([]);
    expect(qualityProvider({})).toEqual([]);
  });

  it('#470: attack terms in registry order (aimed, wound, quality), then request terms; never on initiative', () => {
    const ctx = { aimed: true, wound: 'serious' as const, weaponQuality: 'excellent' as const };
    expect(buildAppliedModifiers('attack', ctx, [FOOTING])).toEqual([
      { source: 'aimed', label: 'Aimed Shot', value: -8 },
      { source: 'wound', label: 'Seriously Wounded', value: -2 },
      { source: 'quality', label: 'Excellent Quality', value: 1 },
      FOOTING,
    ]);
    expect(buildAppliedModifiers('defense', ctx, [])).toEqual([{ source: 'wound', label: 'Seriously Wounded', value: -2 }]);
    expect(buildAppliedModifiers('skill_check', { wound: 'mortal' }, [])).toEqual([
      { source: 'wound', label: 'Mortally Wounded', value: -4 },
    ]);
    expect(buildAppliedModifiers('initiative', { wound: 'mortal' }, [])).toEqual([]);
  });

  it('#550: a chip on attacks, defenses and Skill Checks; a Pain Editor takes away the Seriously Wounded penalty only', () => {
    const chip = { source: 'cyberware' as const, label: 'Skill Chip', value: 3 };
    for (const kind of ['attack', 'defense', 'skill_check'] as const) {
      expect(buildAppliedModifiers(kind, { wound: 'serious', painless: true, chip }, [])).toEqual([
        { source: 'wound', label: 'Seriously Wounded (ignored)', value: 0 }, chip,
      ]);
      expect(buildAppliedModifiers(kind, { wound: 'mortal', painless: true }, [])).toEqual([{ source: 'wound', label: 'Mortally Wounded', value: -4 }]);
      expect(buildAppliedModifiers(kind, { wound: 'light', painless: true, chip: null }, [])).toEqual([]);
    }
    expect(buildAppliedModifiers('initiative', { chip }, [])).toEqual([]);
  });

  it('request terms are appended after provider terms', () => {
    expect(buildAppliedModifiers('attack', { aimed: true }, [FOOTING])).toEqual([
      { source: 'aimed', label: 'Aimed Shot', value: -8 }, FOOTING,
    ]);
    expect(buildAppliedModifiers('skill_check', {}, [DIM, FOOTING])).toEqual([DIM, FOOTING]);
  });

  it('providers are keyed by roll kind (attack, defense, skill_check, initiative) and the registry is frozen', () => {
    expect(Object.keys(MODIFIER_PROVIDERS).sort()).toEqual(['attack', 'defense', 'initiative', 'skill_check']);
    expect(MODIFIER_PROVIDERS.attack).toEqual([aimedShotProvider, woundProvider, qualityProvider, chipProvider, attackGearProvider, roleProvider, grappleProvider, fearProvider, expect.any(Function)]); // the last: injuries (#532)
    expect(MODIFIER_PROVIDERS.defense).toEqual([woundProvider, chipProvider, grappleProvider, expect.any(Function)]);
    expect(MODIFIER_PROVIDERS.skill_check).toEqual([woundProvider, cyberwareSkillProvider, drugProvider, chipProvider, roleProvider, grappleProvider, fearProvider, expect.any(Function)]);
    expect(MODIFIER_PROVIDERS.initiative).toEqual([speedwareProvider, roleProvider]);
    expect(Object.isFrozen(MODIFIER_PROVIDERS)).toBe(true);
    expect(Object.isFrozen(MODIFIER_PROVIDERS.attack)).toBe(true);
  });

  it('A: resolveSkillRoll sums the terms into the pool and echoes them in order', () => {
    // 6 + 4 + 3 - 3 = 10 > 9
    const ok = resolveSkillRoll(6, 4, [DIM, FOOTING], 9, seq([3]));
    expect(ok).toMatchObject({ total: 10, success: true, modifier: -3, stat: 6, skill: 4, d10Roll: 3 });
    expect(ok.applied_modifiers).toEqual([DIM, FOOTING]);

    // fumble: 6 + 4 + 1 - 3 - 5 = 3
    const fumble = resolveSkillRoll(6, 4, [DIM, FOOTING], 9, seq([1, 5]));
    expect(fumble).toMatchObject({ total: 3, success: false, fumble: true, penaltyD10: 5, modifier: -3 });
  });

  it('E: a provider on a cloned registry reaches applied_modifiers with no route change', () => {
    const extra = (): RollModifier[] => [{ source: 'manual', label: '[EXAMPLE] Provider term', value: -3 }];
    const registry: ModifierRegistry = { ...MODIFIER_PROVIDERS, skill_check: [extra] };
    const applied = buildAppliedModifiers('skill_check', {}, [FOOTING], registry);
    expect(applied).toEqual([{ source: 'manual', label: '[EXAMPLE] Provider term', value: -3 }, FOOTING]);
    expect(resolveSkillRoll(5, 5, applied, 20, seq([5])).total).toBe(5 + 5 + 5 - 4);
  });

  it('E: an out-of-bounds provider term throws under tests', () => {
    const bad = (): RollModifier[] => [{ source: 'manual', label: '[EXAMPLE] Too much', value: 11 }];
    const registry: ModifierRegistry = { ...MODIFIER_PROVIDERS, skill_check: [bad] };
    expect(() => buildAppliedModifiers('skill_check', {}, [], registry)).toThrow('provider term out of bounds');
  });

  it('an out-of-bounds provider term is dropped in production with one fixed log line (no term data)', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = (): RollModifier[] => [
      { source: 'manual', label: '[EXAMPLE] Secret label', value: 11 },
      { source: 'manual', label: '[EXAMPLE] Fine', value: -1 },
    ];
    const registry: ModifierRegistry = { ...MODIFIER_PROVIDERS, skill_check: [bad] };
    expect(buildAppliedModifiers('skill_check', {}, [], registry)).toEqual([{ source: 'manual', label: '[EXAMPLE] Fine', value: -1 }]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain('Secret');
  });

  it('grouped terms go through combineTerms (lowest value per stack_group)', () => {
    const grouped = (): RollModifier[] => [
      { source: 'manual', label: '[EXAMPLE] Wound A', value: -2, stack_group: 'g' },
      { source: 'manual', label: '[EXAMPLE] Wound B', value: -4, stack_group: 'g' },
    ];
    const registry: ModifierRegistry = { ...MODIFIER_PROVIDERS, defense: [grouped] };
    expect(buildAppliedModifiers('defense', {}, [], registry)).toEqual([
      { source: 'manual', label: '[EXAMPLE] Wound B', value: -4, stack_group: 'g' },
    ]);
  });
});
