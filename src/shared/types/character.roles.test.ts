// #479: each role's Role Ability carries the name the Core Rulebook gives it (Core PDF p.31-40).
import { describe, it, expect } from 'vitest';
import { CYBERPUNK_ROLES, ROLE_ABILITIES, roleAbilityName } from './character.js';

const BOOK_NAMES = {
  Rockerboy: 'Charismatic Impact',
  Solo: 'Combat Awareness',
  Netrunner: 'Interface',
  Tech: 'Maker',
  Medtech: 'Medicine',
  Media: 'Credibility',
  Exec: 'Teamwork',
  Lawman: 'Backup',
  Fixer: 'Operator',
  Nomad: 'Moto',
};

describe('Role Ability names (#479)', () => {
  it('maps each of the ten roles to the name in the book', () => {
    expect(Object.fromEntries(CYBERPUNK_ROLES.map((r) => [r, ROLE_ABILITIES[r].name]))).toEqual(BOOK_NAMES);
    expect(Object.keys(ROLE_ABILITIES).sort()).toEqual([...CYBERPUNK_ROLES].sort());
  });

  it('roleAbilityName: the name for a known role, undefined for anything else', () => {
    expect(roleAbilityName('Solo')).toBe('Combat Awareness');
    for (const bad of ['solo', '', '__proto__', 'constructor', null, undefined, 3, ['Solo']]) {
      expect(roleAbilityName(bad), String(bad)).toBeUndefined();
    }
  });
});
