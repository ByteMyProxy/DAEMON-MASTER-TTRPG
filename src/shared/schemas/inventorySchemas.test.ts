// #474 Phase 1: the item key grammar (hyphenated categories), its length cap and the checkout ammoType enum.
import { describe, it, expect } from 'vitest';
import {
  ITEM_KEY_PATTERN, ITEM_KEY_CATEGORY_PATTERN, validateCheckout, validateWishlist,
} from './inventory.js';

const checkout = (item: Record<string, unknown>) => validateCheckout({ items: [item], source: 'street' });

describe('item key grammar', () => {
  it('accepts hyphenated categories', () => {
    for (const k of ['weapon-attachments:rail clip', 'ammunition:practice rounds', 'weapons:knife']) {
      expect(validateWishlist({ itemKey: k })).toBe(true);
      expect(checkout({ itemKey: k, quantity: 1 })).toBe(true);
    }
  });

  it('rejects malformed keys', () => {
    for (const k of ['weapon--attachments:x', '-ammo:x', 'ammo-:x', 'Ammunition:x', 'weapons:knife\n', ':x', 'weapons:']) {
      expect(validateWishlist({ itemKey: k })).toBe(false);
      expect(checkout({ itemKey: k, quantity: 1 })).toBe(false);
    }
  });

  it('rejects a key over 256 characters', () => {
    const k = `gear:${'a'.repeat(252)}`;
    expect(k.length).toBe(257);
    expect(validateWishlist({ itemKey: k })).toBe(false);
    expect(checkout({ itemKey: k, quantity: 1 })).toBe(false);
    expect(validateWishlist({ itemKey: k.slice(0, 256) })).toBe(true);
  });

  it.each(['armor:example®', 'cyberware:example™ covering', 'gear:example frame ß (beta)', 'weapons:maker "example" launcher', 'gear:café'])('a printed sign or quote is no reason to refuse %s (#549)', (key) => {
    expect(checkout({ itemKey: key, quantity: 1 })).toBe(true);
    expect(validateWishlist({ itemKey: key })).toBe(true);
  });

  it.each(['gear:<b>', 'gear:a\nb', 'gear:a\u200bb', 'gear:Example®'])('still refuses %j', (key) => {
    expect(checkout({ itemKey: key, quantity: 1 })).toBe(false);
  });

  it('the category part has no overlapping nested quantifier (structural, no time bound)', () => {
    expect(ITEM_KEY_CATEGORY_PATTERN).toBe('[a-z]+(?:-[a-z]+)*');
    expect(ITEM_KEY_PATTERN.startsWith(`^${ITEM_KEY_CATEGORY_PATTERN}:`)).toBe(true);
    const re = new RegExp(ITEM_KEY_PATTERN);
    expect(re.test(`${'a-'.repeat(100)}a:x`)).toBe(true);
    expect(re.test(`${'a-'.repeat(100)}:x`)).toBe(false);
    expect(re.test(`${'a'.repeat(200)}-:x`)).toBe(false);
  });
});

describe('checkout ammoType', () => {
  it('is an optional enum', () => {
    expect(checkout({ itemKey: 'ammunition:practice rounds', quantity: 1, ammoType: 'rifle' })).toBe(true);
    expect(checkout({ itemKey: 'ammunition:practice rounds', quantity: 1, ammoType: 'bullet' })).toBe(false); // #597
    expect(checkout({ itemKey: 'ammunition:practice rounds', quantity: 1, ammoType: 'laser' })).toBe(false);
    expect(checkout({ itemKey: 'ammunition:practice rounds', quantity: 1, ammoType: 1 })).toBe(false);
  });

  it('rejects extra keys', () => {
    expect(checkout({ itemKey: 'weapons:knife', quantity: 1, cost: 0 })).toBe(false);
    expect(validateWishlist({ itemKey: 'weapons:knife', ammoType: 'rifle' })).toBe(false);
  });
});
