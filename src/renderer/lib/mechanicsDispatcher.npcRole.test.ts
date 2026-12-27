import { parseAllNpcMentionFences, parseAllNpcUpdateFences } from './mechanicsDispatcher';

const mention = (body: object) => parseAllNpcMentionFences(`Hi.\n<!--NPC_MENTION\n${JSON.stringify(body)}\nNPC_MENTION-->`);
const update = (body: object) => parseAllNpcUpdateFences(`Hi.\n<!--NPC_UPDATE\n${JSON.stringify(body)}\nNPC_UPDATE-->`);

describe('the Role in NPC fences (#615)', () => {
  it('reads it next to the job in words', () => {
    expect(mention({ name: 'Wire', role: 'Broker', cpr_role: 'Fixer', role_ability_rank: 5 })).toEqual([{ name: 'Wire', role: 'Broker', cpr_role: 'Fixer', role_ability_rank: 5 }]);
    expect(update({ name: 'Wire', cpr_role: 'fixer', role_ability_rank: 5 })).toEqual([{ name: 'Wire', cpr_role: 'Fixer', role_ability_rank: 5 }]);
  });

  it('leaves a wrong one out and keeps the rest', () => {
    expect(mention({ name: 'Wire', cpr_role: 'Ripperdoc', role_ability_rank: 5 })).toEqual([{ name: 'Wire' }]);
    expect(mention({ name: 'Wire', cpr_role: 'Fixer', role_ability_rank: 50 })).toEqual([{ name: 'Wire', cpr_role: 'Fixer' }]);
    expect(update({ name: 'Wire', notes: 'x', role_ability_rank: 5 })).toEqual([{ name: 'Wire', notes: 'x' }]);
    expect(update({ name: 'Wire', role_ability_rank: 5 })).toEqual([]);
  });
});
