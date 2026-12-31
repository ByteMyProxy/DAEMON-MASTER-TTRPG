import request from 'supertest';
import { app, db } from '../server.js';
import { NpcService } from '../services/npc/NpcService.js';
import { NPC_ROLE_ERRORS } from '../../shared/data/npcRole.js';
import type { LLMClient } from '../services/llm/LLMClient.js';

/** #615: an NPC record holds a Role and the rank of its Role Ability. */
const service = (answer?: object) => new NpcService(db, answer && { complete: async () => ({ text: JSON.stringify(answer) }) } as unknown as LLMClient);

async function campaign(): Promise<string> {
  return (await request(app).post('/api/campaigns').send({ name: '[EXAMPLE] Roles', tone: 'neon-noir' })).body.id as string;
}
const create = (id: string, body: object) => request(app).post(`/api/campaigns/${id}/npcs`).send({ name: '[EXAMPLE] Wire', relationship: 'neutral', first_met: 'here', ...body });
const patch = (id: string, npc: string, body: object) => request(app).patch(`/api/campaigns/${id}/npcs/${npc}`).send(body);

describe('NPC Role and rank', () => {
  it('stores both, and a job title is no Role', async () => {
    const id = await campaign();
    expect((await create(id, { role: 'Fixer', role_ability_rank: 5 })).body).toMatchObject({ role: 'Fixer', role_ability_rank: 5 });
    expect((await create(id, { position: 'Fixer' })).body).toMatchObject({ position: 'Fixer', role: null, role_ability_rank: null });
  });

  it('refuses a rank without a Role, an unknown Role and a rank off the scale', async () => {
    const id = await campaign();
    const alone = await create(id, { role_ability_rank: 5 });
    expect(alone.status).toBe(400);
    expect(alone.body.error).toBe(NPC_ROLE_ERRORS.NO_ROLE);
    for (const bad of [{ role: 'Ripperdoc' }, { role: 'Fixer', role_ability_rank: 0 }, { role: 'Fixer', role_ability_rank: 11 }, { role: 'Fixer', role_ability_rank: 2.5 }]) {
      expect((await create(id, bad)).status).toBe(400);
    }
    const npc = (await create(id, {})).body.id as string;
    expect((await patch(id, npc, { role_ability_rank: 3 })).status).toBe(400);
    expect((await patch(id, npc, { role: null, role_ability_rank: 3 })).status).toBe(400);
  });

  it('keeps the rank with its Role and drops it with another one', async () => {
    const id = await campaign();
    const npc = (await create(id, { role: 'Fixer', role_ability_rank: 5 })).body.id as string;
    expect((await patch(id, npc, { role_ability_rank: 6 })).body).toMatchObject({ role: 'Fixer', role_ability_rank: 6 });
    expect((await patch(id, npc, { role: 'Fixer', notes: 'x' })).body).toMatchObject({ role_ability_rank: 6 });
    expect((await patch(id, npc, { role: 'Solo' })).body).toMatchObject({ role: 'Solo', role_ability_rank: null });
    expect((await patch(id, npc, { role: 'Nomad', role_ability_rank: 2 })).body).toMatchObject({ role: 'Nomad', role_ability_rank: 2 });
    expect((await patch(id, npc, { role: null })).body).toMatchObject({ role: null, role_ability_rank: null });
  });

  it('tells the GM the Role Ability next to the job', async () => {
    const id = await campaign();
    await create(id, { position: 'Broker', role: 'Fixer', role_ability_rank: 5 });
    await create(id, { name: '[EXAMPLE] Plain', position: 'Barkeep' });
    const [a, b] = service().listForGMContext(id).sort((x, y) => (x.role ?? '').localeCompare(y.role ?? ''));
    expect(b).toMatchObject({ role: 'Broker', role_ability: { role: 'Fixer', name: 'Operator', rank: 5 } });
    expect(a.role).toBe('Barkeep');
    expect(a).not.toHaveProperty('role_ability');
  });

  it('takes a Role from the model only when it is one', async () => {
    const id = await campaign();
    const base = { name: '[EXAMPLE] Made', backstory: 'x', tags: ['a', 1] };
    expect(await service({ ...base, role: 'fixer', role_ability_rank: 7 }).aiCreate(id, 'p')).toMatchObject({ role: 'Fixer', role_ability_rank: 7, created_by: 'ai', tags: ['a'] });
    expect(await service({ ...base, role: 'Ripperdoc', role_ability_rank: 7 }).aiCreate(id, 'p')).toMatchObject({ role: null, role_ability_rank: null });
    expect(await service({ ...base, role: 'Tech', role_ability_rank: 40 }).aiPreview(id, 'p')).toMatchObject({ role: 'Tech', role_ability_rank: null });
  });

  it('reads an answer in a fence, and one with a fence that is never closed does not hold up the server (#24)', async () => {
    const id = await campaign();
    const answering = (text: string) => new NpcService(db, { complete: async () => ({ text }) } as never);
    const start = Date.now();
    await expect(answering('```' + ' '.repeat(50_000) + 'x').aiPreview(id, 'p')).rejects.toThrow('AI returned invalid JSON');
    expect(Date.now() - start).toBeLessThan(2000);
    expect(await answering('Here:\n```json\n{"name": "[EXAMPLE] Fenced"}\n```').aiPreview(id, 'p')).toMatchObject({ name: '[EXAMPLE] Fenced' });
  });
});
