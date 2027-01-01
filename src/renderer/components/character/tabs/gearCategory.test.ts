import { describe, it, expect } from 'vitest';
import { isEquippableCategory, normalizeCategory, toCatalogCategory } from './gearCategory';

describe('gearCategory', () => {
  it('maps catalog keys to display categories and back (#474)', () => {
    expect(normalizeCategory('weapon-attachments')).toBe('attachment');
    expect(toCatalogCategory('attachment')).toBe('weapon-attachments');
    expect(toCatalogCategory(normalizeCategory('weapon-attachments'))).toBe('weapon-attachments');
    expect(normalizeCategory('ammunition')).toBe('ammo');
    expect(toCatalogCategory('ammo')).toBe('ammunition');
    expect(toCatalogCategory(normalizeCategory('ammunition'))).toBe('ammunition');
    expect(toCatalogCategory('weapon')).toBe('weapons');
  });

  it('keeps other categories and defaults a missing one to gear', () => {
    expect(normalizeCategory('armor')).toBe('armor');
    expect(normalizeCategory(null)).toBe('gear');
    expect(normalizeCategory('')).toBe('gear');
    expect(toCatalogCategory('cyberware')).toBe('cyberware');
    expect(normalizeCategory('__proto__')).toBe('__proto__');
  });

  it('attachments and ammunition are not equippable', () => {
    expect(isEquippableCategory('attachment')).toBe(false);
    expect(isEquippableCategory('ammo')).toBe(false);
    expect(isEquippableCategory('vehicles')).toBe(false);
    expect(isEquippableCategory('weapon')).toBe(true);
    expect(isEquippableCategory('armor')).toBe(true);
  });
});
