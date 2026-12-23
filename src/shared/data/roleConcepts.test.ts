// #479: every role has a concept line in the app's own words and the PDF page of its role description.
import { describe, it, expect } from 'vitest';
import { CYBERPUNK_ROLES } from '../types/character.js';
import { ROLE_CONCEPTS } from './roleConcepts.js';

const PAGES = {
  Rockerboy: 31, Solo: 32, Netrunner: 33, Tech: 34, Medtech: 35, Media: 36, Exec: 37, Lawman: 38, Fixer: 39, Nomad: 40,
};

describe('ROLE_CONCEPTS (#479)', () => {
  it('has one page reference per role (Core PDF p.31-40)', () => {
    expect(Object.fromEntries(CYBERPUNK_ROLES.map((r) => [r, ROLE_CONCEPTS[r].page]))).toEqual(PAGES);
    expect(Object.keys(ROLE_CONCEPTS)).toHaveLength(10);
  });

  it('has a short, distinct concept per role', () => {
    const concepts = CYBERPUNK_ROLES.map((r) => ROLE_CONCEPTS[r].concept);
    expect(new Set(concepts).size).toBe(10);
    for (const c of concepts) {
      expect(c.trim().length).toBeGreaterThan(20);
      expect(c.length).toBeLessThanOrEqual(100);
    }
  });
});
