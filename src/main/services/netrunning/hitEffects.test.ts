// #387 (plan .omc/02_plans/resolved/issue-387.md): one status effect per (type, source). Expected values are from the
// owner ruling (max value, later expiry, no expiry wins), hand-written.
import { describe, it, expect } from 'vitest';
import { mergeHitEffects } from './hitEffects.js';
import type { NetStatusEffect } from '../../../shared/types/netrun.js';

const SLIDE = (value: number): NetStatusEffect => ({ type: 'slide_penalty', value, source: 'ice-1-0' });

describe('mergeHitEffects (#387)', () => {
  it('one source: 3 + 2 -> 3 (never weaker); then + 5 -> 5', () => {
    const once = mergeHitEffects([SLIDE(3)], [SLIDE(2)]);
    expect(once).toEqual([SLIDE(3)]);
    expect(mergeHitEffects(once, [SLIDE(5)])).toEqual([SLIDE(5)]);
  });

  it('two Skunk sources are both kept; a repeat from one leaves 2 entries of value 2', () => {
    const a: NetStatusEffect = { type: 'slide_penalty', value: 2, source: 'ice-0-0' };
    const b: NetStatusEffect = { type: 'slide_penalty', value: 2, source: 'ice-0-1' };
    expect(mergeHitEffects([a, b], [{ ...a }])).toEqual([a, b]);
  });

  it('Wisp and Kraken: the later expiry wins; an entry without expiry on either side stays without', () => {
    const wisp = (expires_turn: number): NetStatusEffect => ({ type: 'net_actions_penalty', value: 1, expires_turn, source: 'ice-2-0' });
    expect(mergeHitEffects([wisp(4)], [wisp(6)])).toEqual([wisp(6)]);
    expect(mergeHitEffects([wisp(6)], [wisp(4)])).toEqual([wisp(6)]);
    const kraken = (expires_turn: number): NetStatusEffect => ({ type: 'movement_locked', value: 1, expires_turn, source: 'ice-3-0' });
    expect(mergeHitEffects([kraken(3)], [kraken(5)])).toEqual([kraken(5)]);
    const open: NetStatusEffect = { type: 'movement_locked', value: 1, source: 'ice-3-0' };
    expect(mergeHitEffects([kraken(3)], [open])).toEqual([open]);
    expect(mergeHitEffects([open], [kraken(9)])).toEqual([open]);
  });

  it('duplicates inside incoming and inside existing collapse to one entry each', () => {
    expect(mergeHitEffects([], [SLIDE(2), SLIDE(4)])).toEqual([SLIDE(4)]);
    expect(mergeHitEffects([SLIDE(4), SLIDE(1)], [])).toEqual([SLIDE(4)]);
  });

  it('first-occurrence order is kept; different types with the same source stay separate; inputs are not mutated', () => {
    const fire: NetStatusEffect = { type: 'cyberdeck_fire', value: 2, source: 'ice-0-0' };
    const slide: NetStatusEffect = { type: 'slide_penalty', value: 2, source: 'ice-0-0' };
    const existing = [slide, SLIDE(2)];
    const incoming = [fire, SLIDE(6)];
    const before = structuredClone({ existing, incoming });
    expect(mergeHitEffects(existing, incoming)).toEqual([slide, SLIDE(6), fire]);
    expect({ existing, incoming }).toEqual(before);
  });
});
