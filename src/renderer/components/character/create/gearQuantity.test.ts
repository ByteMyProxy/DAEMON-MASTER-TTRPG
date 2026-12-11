import { describe, it, expect } from 'vitest';
import type { GearItem } from '@shared/types/character';
import { mergeGearEntry, setGearQuantity } from './gearQuantity';

const ammo = (name: string, ammo_type: 'bullet' | 'grenade'): GearItem => ({ name, cost: 10, category: 'Ammunition', ammo_type, quantity: 1 });
const attach = (name: string): GearItem => ({ name, cost: 100, category: 'Weapon Attachment', quantity: 1 });
const tool = (name: string): GearItem => ({ name, cost: 20, category: 'Tools' });

const addAll = (items: GearItem[]) => items.reduce<Array<string | GearItem>>((g, i) => mergeGearEntry(g, i), []);

describe('mergeGearEntry (#474 A3)', () => {
  it('the same ammo name and type twice is one entry of 2', () => {
    const g = addAll([ammo('Practice Rounds', 'bullet'), ammo('practice rounds ', 'bullet')]);
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ name: 'Practice Rounds', quantity: 2 });
  });

  it('different types of one row stay two entries', () => {
    const g = addAll([ammo('[EXAMPLE] Flash Canister', 'bullet'), ammo('[EXAMPLE] Flash Canister', 'grenade')]);
    expect(g).toHaveLength(2);
  });

  it('11 adds stay at 10', () => {
    const g = addAll(Array.from({ length: 11 }, () => ammo('Practice Rounds', 'bullet')));
    expect(g).toEqual([expect.objectContaining({ quantity: 10 })]);
  });

  it('the same attachment twice is one entry of 2', () => {
    const g = addAll([attach('Rail Clip'), attach('Rail Clip')]);
    expect(g).toEqual([expect.objectContaining({ name: 'Rail Clip', quantity: 2 })]);
  });

  it('the same ordinary gear name twice is two entries', () => {
    const g = addAll([tool('Pocket Lamp'), tool('Pocket Lamp')]);
    expect(g).toHaveLength(2);
    expect(g[0]).not.toHaveProperty('quantity');
  });

  it('an ammo entry never merges with a same-name attachment or gear entry', () => {
    const g = addAll([tool('Rail Clip'), attach('Rail Clip'), ammo('Rail Clip', 'bullet')]);
    expect(g).toHaveLength(3);
  });

  it('does not change the input list', () => {
    const start: GearItem[] = [ammo('Practice Rounds', 'bullet')];
    mergeGearEntry(start, ammo('Practice Rounds', 'bullet'));
    expect(start[0].quantity).toBe(1);
  });
});

describe('setGearQuantity', () => {
  it('clamps to 1-10 and changes only counted entries', () => {
    const g: Array<string | GearItem> = ['[EXAMPLE] Rope', tool('Pocket Lamp'), ammo('Practice Rounds', 'bullet')];
    expect(setGearQuantity(g, 2, 50)[2]).toMatchObject({ quantity: 10 });
    expect(setGearQuantity(g, 2, 0)[2]).toMatchObject({ quantity: 1 });
    expect(setGearQuantity(g, 2, Number.NaN)[2]).toMatchObject({ quantity: 1 });
    expect(setGearQuantity(g, 1, 5)[1]).not.toHaveProperty('quantity');
    expect(setGearQuantity(g, 0, 5)[0]).toBe('[EXAMPLE] Rope');
    expect(setGearQuantity(g, 9, 5)).toEqual(g);
  });
});
