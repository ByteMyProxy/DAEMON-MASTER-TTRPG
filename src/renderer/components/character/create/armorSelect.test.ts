// #473 Phase 5: deselecting armor clears both slots only for a set (Core Rulebook PDF p.350); any other same-name pair
// is two purchases (p.97, p.185).
import { describe, it, expect } from 'vitest';
import { armorSlotsToClear } from './armorSelect';

const VEST = { name: '[EXAMPLE] Weave Vest', is_set: false };
const SUIT = { name: '[EXAMPLE] Weave Suit', is_set: true };
const catalog = [VEST, SUIT];

describe('armorSlotsToClear', () => {
  it('a non-set pair clears only the clicked slot', () => {
    expect(armorSlotsToClear('head', VEST.name, VEST.name, catalog)).toEqual(['head']);
    expect(armorSlotsToClear('body', VEST.name, VEST.name, catalog)).toEqual(['body']);
  });
  it('an is_set pair clears both', () => {
    expect(armorSlotsToClear('body', SUIT.name, SUIT.name, catalog)).toEqual(['head', 'body']);
  });
  it('a same-name pair missing from the catalog clears both', () => {
    expect(armorSlotsToClear('head', '[EXAMPLE] Gone', '[EXAMPLE] Gone', catalog)).toEqual(['head', 'body']);
  });
  it('different names clear only the clicked slot', () => {
    expect(armorSlotsToClear('head', '[EXAMPLE] Gone', VEST.name, catalog)).toEqual(['head']);
  });
});
