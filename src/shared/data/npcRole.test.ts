import { npcAbilityRank, npcRoleForGM, npcRoleText, readNpcRole } from './npcRole.js';

describe('npcRole (#615)', () => {
  it('reads what a model wrote and leaves out what is no Role or no rank', () => {
    expect(readNpcRole('fixer', 5)).toEqual({ role: 'Fixer', role_ability_rank: 5 });
    expect(readNpcRole('Ripperdoc', 5)).toEqual({ role: null, role_ability_rank: null });
    expect(readNpcRole(undefined, 5)).toEqual({ role: null, role_ability_rank: null });
    for (const rank of [0, 11, 2.5, '5', null, NaN]) expect(readNpcRole('Fixer', rank)).toEqual({ role: 'Fixer', role_ability_rank: null });
  });

  it('gives 0 without the Role, the rank with it, and null when nobody entered it', () => {
    expect(npcAbilityRank({ role: 'Fixer', role_ability_rank: 5 }, 'Operator')).toBe(5);
    expect(npcAbilityRank({ role: 'Solo', role_ability_rank: 9 }, 'Operator')).toBe(0);
    expect(npcAbilityRank({ role: null, role_ability_rank: null }, 'Operator')).toBe(0);
    expect(npcAbilityRank({ role: 'Fixer', role_ability_rank: null }, 'Operator')).toBeNull();
  });

  it('says it to the GM and in the window', () => {
    expect(npcRoleForGM({ role: 'Fixer', role_ability_rank: 5 })).toEqual({ role: 'Fixer', name: 'Operator', rank: 5 });
    expect(npcRoleForGM({ role: 'Fixer', role_ability_rank: null })).toMatchObject({ rank: 'not entered' });
    expect(npcRoleForGM({ role: null, role_ability_rank: null })).toBeUndefined();
    expect(npcRoleText({ role: 'Fixer', role_ability_rank: 5 })).toBe('Fixer (Operator 5)');
  });
});
