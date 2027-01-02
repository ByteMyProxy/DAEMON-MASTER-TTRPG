// #503: a second and a third Role for Improvement Points (Core PDF p.144; supertest, per-file DATA_DIR). Invented rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, db, gameDataService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { ROLE_RANK_ERRORS } from '../../shared/rules/roleRanks.js';
import { roleIpCost } from '../../shared/rules/improvement.js';
import { makeOlder } from '../services/campaign/__fixtures__/olderSnapshot.js';
import type { SnapshotEnvelope } from '../../shared/types/session.js';

/** SYN_ECONOMY: an Exec lives in the Company Flat from rank 3 on, in the Company House from rank 6 on. */
const coreFile = path.join(getDataDir(), 'expansions', 'cyberpunk-red.json');
const blank = (n: number) => Array.from({ length: n }, () => ({}));

beforeAll(() => {
  fs.mkdirSync(path.dirname(coreFile), { recursive: true });
  fs.writeFileSync(coreFile, JSON.stringify({ economy: SYN_ECONOMY }));
  gameDataService.reloadGameData();
});
afterAll(() => {
  fs.rmSync(coreFile, { force: true });
  gameDataService.reloadGameData();
});

type Sheet = Record<string, unknown> & { ip: number; role: string; role_ranks: { role: string; gains: unknown[] }[] };
async function scene(role = 'Solo', ip = 5000) {
  const lib = await request(app).post('/api/characters').send({ data: { name: '[EXAMPLE] Vex', role, ...legalBuild(), cyberware: [], gear: [], weapons: [] } });
  expect(lib.status, JSON.stringify(lib.body)).toBe(201);
  const { id: campaignId } = await campaignManager.create({ name: 'Roles', tone: 'gritty' });
  await campaignManager.assignCharacter(campaignId, lib.body.data, lib.body.id);
  const row = () => db.getDatabase().prepare('SELECT id, role, data FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string; role: string; data: string };
  const { id } = row();
  const sheet = () => JSON.parse(row().data) as Sheet;
  const edit = (change: (data: Sheet) => void) => {
    const data = sheet();
    change(data);
    db.getDatabase().prepare('UPDATE characters SET data = ? WHERE id = ?').run(JSON.stringify(data), id);
  };
  edit((d) => { d.ip = ip; });
  const spend = (body: object) => request(app).post(`/api/campaigns/${campaignId}/ip/spend`).send(body);
  const said = async (body: object) => { const r = await spend(body); return [r.status, r.body.error]; };
  return {
    campaignId, id, row, sheet, edit, spend, said,
    become: (new_role: string, cost = roleIpCost(1)) => said({ new_role, cost }),
    raise: (own: string | undefined, to: number) => said({ role: own, role_ability_rank_to: to, cost: roleIpCost(to) }),
    world: () => JSON.parse(fs.readFileSync(`${getDataDir()}/campaigns/${campaignId}/world-state.json`, 'utf8')).character as Sheet,
    ranks: () => sheet().role_ranks.map((r) => [r.role, r.gains.length]),
  };
}
const OK = [204, undefined];

describe('a new Role', () => {
  it('is refused below rank 4 of the newest one, and bought at it: row, column and world state follow, the old Role stays', async () => {
    const s = await scene();
    s.edit((d) => { d.role_ability_rank = 3; d.role_ranks = [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}] }]; });
    const before = s.sheet();
    expect(await s.become('Nomad')).toEqual([400, ROLE_RANK_ERRORS.NEXT_ROLE]);
    expect(s.sheet()).toEqual(before);
    expect(await s.raise(undefined, 4)).toEqual(OK);
    expect(await s.become('Nomad')).toEqual(OK);
    const want = { ip: 5000 - roleIpCost(4) - roleIpCost(1), role: 'Nomad', role_ability_rank: 1, role_ranks: [{ role: 'Solo', gains: [{ picks: ['own'] }, {}, {}, {}] }, { role: 'Nomad', gains: [{}] }] };
    expect(s.sheet()).toMatchObject(want);
    expect(s.world()).toMatchObject(want);
    expect(s.row().role).toBe('Nomad');
    const res = await request(app).get(`/api/game/character/${s.campaignId}`);
    expect(res.body.character).toMatchObject({ role: 'Nomad', role_ability_rank: 1 });
  });
  it('a third one waits until the second is at 4; every Role can be raised meanwhile, and the newest stays the current one', async () => {
    const s = await scene();
    expect(await s.become('Nomad')).toEqual(OK);
    expect(await s.raise('Solo', 5)).toEqual(OK);
    expect(await s.become('Fixer')).toEqual([400, ROLE_RANK_ERRORS.NEXT_ROLE]);
    for (const to of [2, 3]) expect(await s.raise('Nomad', to)).toEqual(OK);
    expect(await s.raise(undefined, 4)).toEqual(OK);
    expect(s.sheet()).toMatchObject({ role: 'Nomad', role_ability_rank: 4 });
    expect(await s.become('Fixer')).toEqual(OK);
    expect(s.ranks()).toEqual([['Solo', 5], ['Nomad', 4], ['Fixer', 1]]);
  });
  it('refuses what is no purchase, and changes nothing', async () => {
    const s = await scene('Solo', 59);
    const before = s.row();
    expect(await s.become('Solo')).toEqual([400, ROLE_RANK_ERRORS.HAS_ROLE]);
    expect(await s.become('Nomad', 1)).toEqual([400, 'cost does not match the rule cost']);
    expect(await s.become('Nomad')).toEqual([400, 'Insufficient IP balance']);
    for (const role of ['nomad', '__proto__', 7, null]) expect(await s.said({ new_role: role, cost: 60 })).toEqual([400, 'new_role must be one of the ten Roles']);
    for (const two of [{ role_ability_rank_to: 5 }, { skill_name: 'Brawling', skill_level_from: 2, skill_level_to: 3 }]) expect((await s.said({ new_role: 'Nomad', cost: 60, ...two }))[0]).toBe(400);
    expect(await s.raise('Nomad', 5)).toEqual([400, ROLE_RANK_ERRORS.NOT_OWNED]);
    expect((await s.said({ role: 'Solo', new_role: 'Nomad', cost: 60 }))[0]).toBe(400);
    expect(s.row()).toEqual(before);
    s.edit((d) => { delete d.role_ability_rank; delete (d as Partial<Sheet>).role_ranks; });
    expect(await s.become('Nomad')).toEqual([409, ROLE_RANK_ERRORS.NOT_SET]);
  });
  it('two requests at once buy one Role', async () => {
    const s = await scene();
    const both = await Promise.all([s.become('Nomad'), s.become('Tech')]);
    expect(both.map(([status]) => status).sort()).toEqual([204, 400]);
    expect(s.sheet().ip).toBe(5000 - 60);
  });
  it('its rank cannot be set by hand, and a copy for the Library keeps every Role and cannot swap them', async () => {
    const s = await scene();
    await s.become('Nomad');
    const res = await request(app).post(`/api/characters/${s.id}/role-rank`).send({ rank: 10 });
    expect([res.status, res.body.error]).toEqual([409, ROLE_RANK_ERRORS.ALREADY_SET]);
    const copy = await request(app).post(`/api/campaigns/${s.campaignId}/export-character`).send({});
    expect(copy.status).toBe(201);
    const put = (over: object) => request(app).put(`/api/characters/${copy.body.id}`).send({ data: { ...copy.body.data, ...over } });
    expect((await put({ role: 'Solo' })).body.error).toBe(ROLE_RANK_ERRORS.SEVERAL);
    expect((await put({ role_ability_rank: 2 })).body.data.role_ranks).toEqual([{ role: 'Solo', gains: blank(4) }, { role: 'Nomad', gains: blank(2) }]);
  });
  it('an Exec who turns to something else keeps the corporate home, and it still follows the Teamwork rank', async () => {
    const s = await scene('Exec');
    await s.become('Media');
    expect(s.sheet().living).toMatchObject({ home: { name: '[EXAMPLE] Company Flat', tenure: 'corporate' } });
    for (const to of [5, 6]) expect(await s.raise('Exec', to)).toEqual(OK);
    expect(s.world()).toMatchObject({ role: 'Media', living: { home: { name: '[EXAMPLE] Company House' } } });
    expect((await request(app).put(`/api/inventory/${s.id}/corporation`).send({ member: false })).status).toBe(200);
  });
});

describe('snapshots', () => {
  async function saved(s: Awaited<ReturnType<typeof scene>>, name: string, older?: (env: SnapshotEnvelope) => void): Promise<string> {
    expect((await request(app).post('/api/sessions/snapshots').send({ campaign_id: s.campaignId, name })).status).toBeLessThan(300);
    const snap = db.getDatabase().prepare('SELECT id, data_path FROM snapshots WHERE campaign_id = ? AND name = ?').get(s.campaignId, name) as { id: string; data_path: string };
    if (older) makeOlder(getDataDir(), snap.data_path, older);
    return snap.id;
  }
  const restore = async (s: Awaited<ReturnType<typeof scene>>, id: string) => {
    const res = await request(app).post(`/api/sessions/snapshots/${s.campaignId}/${id}/restore`).send({});
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  };
  const ws = (env: SnapshotEnvelope) => env.world_state.character as unknown as Partial<Sheet>;

  it.each(['whole', 'older'])('from before and after the purchase, back and forth (%s)', async (kind) => {
    const s = await scene();
    const older = kind === 'older' ? () => {} : undefined;
    const [then, was] = [await saved(s, 'then', older), s.sheet()];
    await s.become('Nomad');
    await s.raise('Nomad', 2);
    const [later, is] = [await saved(s, 'later', older), s.sheet()];
    const same = (want: Sheet) => {
      const { role, role_ability_rank, role_ranks, ip } = want;
      expect(s.sheet()).toMatchObject({ role, role_ability_rank, role_ranks, ip });
      expect(s.world()).toMatchObject({ role, role_ability_rank, role_ranks });
      expect(s.row().role).toBe(role);
    };
    await restore(s, then);
    same(was);
    await restore(s, later);
    same(is);
  });
  it('one that only knows the Role and its rank cuts the later Roles off', async () => {
    const s = await scene();
    const then = await saved(s, 'then', (env) => { delete ws(env).role_ranks; });
    await s.raise('Solo', 5);
    await s.become('Nomad');
    await restore(s, then);
    expect([s.sheet().role, s.row().role, s.ranks()]).toEqual(['Solo', 'Solo', [['Solo', 4]]]);
  });
  it('one without a rank brings the Role back without one: nothing higher than that can be set for the later Role', async () => {
    const s = await scene();
    const then = await saved(s, 'then', (env) => { delete ws(env).role_ranks; delete ws(env).role_ability_rank; });
    await s.become('Tech');
    await restore(s, then);
    expect([s.sheet().role, s.row().role]).toEqual(['Solo', 'Solo']);
    expect(s.sheet()).not.toHaveProperty('role_ranks');
  });
  it('a damaged one whose Role the character never had leaves the Roles alone', async () => {
    const s = await scene();
    const then = await saved(s, 'then', (env) => { Object.assign(ws(env), { role: 'Media', role_ability_rank: 10, role_ranks: undefined }); });
    await s.become('Tech');
    await restore(s, then);
    expect([s.sheet().role, s.row().role, s.ranks()]).toEqual(['Tech', 'Tech', [['Solo', 4], ['Tech', 1]]]);
    expect(s.world()).toMatchObject({ role: 'Tech', role_ability_rank: 1, role_ranks: s.sheet().role_ranks }); // what a fight reads is not the damaged file's
  });
  it('a whole one takes the column from the sheet', async () => {
    const s = await scene();
    const then = await saved(s, 'then');
    const { data_path } = db.getDatabase().prepare('SELECT data_path FROM snapshots WHERE id = ?').get(then) as { data_path: string };
    const file = `${getDataDir()}/${data_path}`;
    const env = JSON.parse(fs.readFileSync(file, 'utf8'));
    env.whole.character.role = 'Tech';
    fs.writeFileSync(file, JSON.stringify(env));
    await restore(s, then);
    expect([s.sheet().role, s.row().role]).toEqual(['Solo', 'Solo']);
  });
});
