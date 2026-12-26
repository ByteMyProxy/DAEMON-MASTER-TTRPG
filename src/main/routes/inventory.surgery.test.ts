// #558: installation surgery and harvesting through the real app and SQLite (Core PDF p.111, p.227). Invented [EXAMPLE] rows; the
// synthetic fees and DVs are 70eb/DV9 (Mall), 370eb/DV12 (Clinic), 670eb/DV15 (Hospital).
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, campaignManager, chatService, combatService, db, gameDataService, inventoryService, sessionManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { isValidUUID } from '../../shared/utils/uuid.js';
import { SYNTHETIC_CORE, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { SURGERY_ERRORS } from '../../shared/rules/surgery.js';
import { HARVEST_ERRORS } from '../../shared/rules/harvest.js';
import { CONTROL_ERRORS } from '../../shared/rules/cyberpsychosis.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { WorldState } from '../../shared/types/session.js';

type Data = Record<string, any>;
const cw = (name: string, install: string, more: object = {}) => ({ name, type: 'fashionware', humanity_loss: '0', cost: 100, install, description: '[EXAMPLE] Invented.', ...more });
const arm = (name: string, more: object = {}) => cw(name, 'clinic', { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, ...more });
const expansions = () => path.join(getDataDir(), 'expansions');
const CYBERWARE = [
  ...SYNTHETIC_CORE.cyberware.filter((c: { name: string }) => c.name !== 'Cyberarm'),
  cw('Glow Nails', 'mall'), cw('Skin Lamp', 'clinic'), cw('Deep Lamp', 'hospital'), cw('Sour Lamp', 'clinic', { humanity_loss: '2d6' }),
  cw('Cyberarm', 'hospital', { type: 'cyberlimbs', foundational: true, slots_provided: 4, limb_type: 'arm', humanity_loss: '1d6' }), arm('Quick Change Mount'), arm('Arm Lamp'),
  arm('Cyberdeck', { slot_cost: 3 }),
  cw('Neural Link', 'clinic', { type: 'neuralware', foundational: true, slots_provided: 5 }),
  cw('Chipware Socket', 'clinic', { type: 'neuralware', requires: 'Neural Link', slot_cost: 1 }),
  cw('Tale Chip', 'mall', { type: 'neuralware', description: 'Chipware. [EXAMPLE] It tells a tale.' }),
];
const catalog = (over: object = {}) => { fs.rmSync(path.join(expansions(), 'cyberpunk-red.json'), { force: true }); writeSyntheticCore(expansions(), { cyberware: CYBERWARE, ...over }); gameDataService.reloadGameData(); };
beforeAll(() => catalog());

const seam = inventoryService as unknown as { rng: (min: number, max: number) => number };
const realRng = seam.rng;
/** The dice in order; one die more than the list is an error. */
const dice = (...values: number[]) => { seam.rng = () => { if (values.length === 0) throw new Error('unexpected die'); return values.shift()!; }; };
afterEach(() => { seam.rng = realRng; vi.restoreAllMocks(); });

const raw = () => db.getDatabase();
const post = (url: string, body: object = {}) => request(app).post(url).send(body);
const file = (id: string) => {
  if (!isValidUUID(id)) throw new Error('campaign id must be a UUID');
  return path.join(getDataDir(), 'campaigns', id, 'world-state.json'); // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- id checked by isValidUUID above
};
const MEDTECH = { method: 'medtech', tech: 5, skill_level: 4 } as const; // 9 + the die
let clock = Date.now() - 3_600_000;

/** A row view of one character's inventory. */
const inventoryOf = (c: string) => {
  const rows = () => inventoryService.getInventory(c);
  return {
    c, rows,
    row: (id: string) => rows().find((r) => r.id === id)!,
    data: (id: string) => JSON.parse(rows().find((r) => r.id === id)!.item_data) as Data,
    money: () => inventoryService.getBalance(c),
    buy: (name: string, category = 'cyberware') => inventoryService.checkout(c, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity: 1 }], 'street').items[0].id,
    /** As the GM hands it over: nobody paid for its installation. */
    loot: (name: string) => { inventoryService.grantItems(c, [{ value: name, category: 'cyberware' }]); return rows().filter((r) => r.item_name === name).at(-1)!.id; },
    of: (id: string, what: string, body: object = {}) => post(`/api/inventory/${c}/cyberware/${id}/${what}`, body),
    set: (id: string, json: string, value: unknown) => raw().prepare(`UPDATE character_inventory SET item_data = json_set(item_data, '$.${json}', json(?)) WHERE id = ?`).run(JSON.stringify(value), id),
  };
};

async function scene(more: Data = {}) {
  const id = (await campaignManager.create({ name: '[EXAMPLE] Ward', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, {
    name: '[EXAMPLE] V', role: 'Solo', role_ability_rank: 4,
    stats: { INT: 5, REF: 8, DEX: 6, TECH: 6, COOL: 5, WILL: 5, LUCK: 5, MOVE: 5, BODY: 6, EMP: 6 },
    hp: { current: 40, max: 40 }, armor: { head_sp: { current: 0, max: 0 }, body_sp: { current: 0, max: 0 } },
    skills: [], death_save: 6, critical_injuries: [], humanity: 60, ...more,
  } as never);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 3000 - inventoryService.getBalance(c), 'test funds');
  const world = () => JSON.parse(fs.readFileSync(file(id), 'utf8')) as WorldState & Data;
  const session = (await post('/api/sessions/start', { campaign_id: id })).body.id as string;
  return {
    id, session, world, ...inventoryOf(c),
    humanity: () => (JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data) as Data).humanity as number,
    write: (change: (w: Data) => void) => { const w = world(); change(w); fs.writeFileSync(file(id), JSON.stringify(w)); },
    say: (content: string, role: 'assistant' | 'player' = 'assistant') => {
      const m = chatService.persistMessage(id, session, role, content).id;
      raw().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(new Date(clock += 1000).toISOString(), m);
      return m;
    },
    harvest: (message_id: unknown, index: unknown, by: object = {}) => post('/api/game/harvest', { campaign_id: id, message_id, index, ...by }),
    /** A fight; `rolled`: with Initiative, so that Turns count. */
    fight: async (rolled = false) => {
      await post('/api/game/encounter', { campaign_id: id });
      if (rolled) await post(`/api/game/encounter/${id}/initiative`, {});
    },
    status: async () => (await request(app).get(`/api/game/combat-status/${id}`)).body as Data,
  };
}
const refused = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];
const body = (...cyberware: (string | object)[]) => `He is dead.\n<!--HARVEST\n${JSON.stringify({ cyberware: cyberware.map((n) => (typeof n === 'string' ? { name: n } : n)) })}\nHARVEST-->`;

describe('installing cyberware', () => {
  it('is in the price of what was bought: no fee, no check, four hours', async () => {
    const s = await scene();
    const lamp = s.buy('Skin Lamp');
    const before = s.money();
    dice();
    expect(refused(await s.of(lamp, 'install', { method: 'hospital' }))).toEqual([400, SURGERY_ERRORS.NOT_NEEDED]);
    const res = await s.of(lamp, 'install');
    expect(res.body).toMatchObject({ surgery: null, hours: 4, installed: { equipped: 1 } });
    expect(s.money()).toBe(before);
  });

  it.each([['Glow Nails', 70], ['Skin Lamp', 370], ['Deep Lamp', 670]])('a hospital charges the fee of the venue for a found %s', async (name, fee) => {
    const s = await scene();
    const item = s.loot(name);
    dice();
    expect(refused(await s.of(item, 'install'))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    inventoryService.adjustBalance(s.c, fee - 1 - s.money(), 'test');
    expect(refused(await s.of(item, 'install', { method: 'hospital' }))).toEqual([400, SURGERY_ERRORS.FUNDS]);
    inventoryService.adjustBalance(s.c, 1, 'test');
    const res = await s.of(item, 'install', { method: 'hospital' });
    expect(res.body).toMatchObject({ hours: 4, surgery: { method: 'hospital', price: fee, balance: 0, check: null, success: true } });
    expect([s.row(item).equipped, s.money()]).toEqual([1, 0]);
  });

  it('what was taken out needs a surgeon again, an option that came out with its foundation too', async () => {
    const s = await scene();
    const [link, socket] = [s.buy('Neural Link'), s.buy('Chipware Socket')];
    for (const id of [link, socket]) expect((await s.of(id, 'install')).status).toBe(200);
    expect((await s.of(link, 'uninstall')).status).toBe(200);
    expect(refused(await s.of(link, 'install'))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    expect((await s.of(link, 'install', { method: 'hospital' })).body.surgery.price).toBe(370);
    expect(refused(await s.of(socket, 'install'))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
  });

  it('another Medtech beats the DV of the venue: Humanity Loss as always, no fee', async () => {
    const s = await scene();
    const lamp = s.loot('Sour Lamp');
    dice(2, 3);
    expect((await s.of(lamp, 'hl-roll')).body.total).toBe(5);
    dice(4);
    const res = await s.of(lamp, 'install', MEDTECH);
    expect(res.body).toMatchObject({ hours: 4, humanity: { total: 5 }, surgery: { price: 0, success: true, check: { total: 13, dv: 12, stat_name: 'TECH' } } });
    expect([s.row(lamp).equipped, s.humanity(), s.money()]).toEqual([1, 55, 3000]);
  });

  it('a failure destroys the piece: not installed, no Humanity Loss, two hours; repaired, it needs a surgeon again', async () => {
    const s = await scene();
    const lamp = s.loot('Sour Lamp');
    s.set(lamp, 'repair_job', { hours: 1, by: 'other' }); // work on lesser damage would mend it in the wasted hours
    dice(2, 3);
    await s.of(lamp, 'hl-roll');
    dice(3); // 12 against DV12: a tie fails
    const res = await s.of(lamp, 'install', MEDTECH);
    expect([res.status, res.body]).toMatchObject([200, { installed: null, humanity: null, hours: 2, surgery: { success: false } }]);
    expect(s.row(lamp).equipped).toBe(0);
    expect(s.data(lamp)).toMatchObject({ destroyed: true });
    expect(s.data(lamp)).not.toHaveProperty('repair_job');
    expect(s.humanity()).toBe(60);
    raw().prepare("UPDATE character_inventory SET item_data = json_remove(item_data, '$.destroyed') WHERE id = ?").run(lamp);
    expect(refused(await s.of(lamp, 'install'))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    dice(10, 1);
    expect((await s.of(lamp, 'install', MEDTECH)).body.humanity.total).toBe(5); // the roll of before still counts
  });

  it('refuses before the die: no Humanity roll, a full row, no TECH', async () => {
    const s = await scene();
    const lamp = s.loot('Sour Lamp');
    dice();
    expect(refused(await s.of(lamp, 'install', MEDTECH))).toEqual([400, 'Roll Humanity Loss first']);
    const plain = s.loot('Skin Lamp');
    s.set(plain, 'padding', 'x'.repeat(4070 - s.row(plain).item_data.length));
    expect((await s.of(plain, 'install', MEDTECH)).status).toBe(400);
    expect(s.row(plain).equipped).toBe(0);
    expect(s.data(plain)).not.toHaveProperty('destroyed');
    expect((await s.of(plain, 'install', { method: 'medtech' })).status).toBe(400);
    expect((await s.of(plain, 'install', { tech: 5 })).status).toBe(400);
  });

  it('nobody operates on themselves except for Mall cyberware, and only a Medtech', async () => {
    const own = { method: 'self', skill_level: 6 };
    const solo = await scene();
    expect(refused(await solo.of(solo.loot('Glow Nails'), 'install', own))).toEqual([400, SURGERY_ERRORS.NOT_A_MEDTECH]);
    const s = await scene({ role: 'Medtech' });
    expect(refused(await s.of(s.loot('Skin Lamp'), 'install', own))).toEqual([400, SURGERY_ERRORS.SELF]);
    const nails = s.loot('Glow Nails');
    expect(refused(await s.of(nails, 'install', { ...own, skill_level: 9 }))).toEqual([400, SURGERY_ERRORS.LEVEL]);
    s.write((w) => { w.character.hp.current = 15; });
    dice(4);
    const res = await s.of(nails, 'install', { ...own, skill_level: 1 }); // TECH 6 + 1 - 2 (Seriously Wounded) + 4 against DV9: a tie fails
    expect(res.body.surgery).toMatchObject({ success: false, check: { total: 9, dv: 9 } });
  });

  it('chips and an arm on a Quick Change Mount need no surgeon and no hours, also in a fight; surgery waits', async () => {
    const s = await scene();
    for (const name of ['Neural Link', 'Chipware Socket']) expect((await s.of(s.buy(name), 'install')).status).toBe(200);
    const [chip, lamp] = [s.loot('Tale Chip'), s.buy('Skin Lamp')];
    expect(refused(await s.of(chip, 'install', MEDTECH))).toEqual([400, SURGERY_ERRORS.NOT_NEEDED]);
    await s.fight();
    expect((await s.of(chip, 'install')).body).toMatchObject({ surgery: null, hours: 0 });
    expect(refused(await s.of(lamp, 'install'))).toEqual([409, DECK_ERRORS.TIME_IN_COMBAT]);
  });

  it('says what is missing in the catalog instead of inventing it', async () => {
    const s = await scene();
    const [lamp, lost] = [s.loot('Skin Lamp'), s.loot('Deep Lamp')];
    raw().prepare("UPDATE character_inventory SET item_key = 'unpriced:cyberware:lost', item_data = json_remove(item_data, '$.install') WHERE id = ?").run(lost);
    expect(refused(await s.of(lost, 'install', { method: 'hospital' }))).toEqual([409, SURGERY_ERRORS.NO_VENUE]);
    catalog({ 'medical-services': SYNTHETIC_CORE['medical-services'].filter((r) => (r as { kind: string }).kind !== 'install') });
    try {
      expect(refused(await s.of(lamp, 'install', { method: 'hospital' }))).toEqual([409, SURGERY_ERRORS.NO_TABLE]);
    } finally { catalog(); }
  });

  it('the hours end a lowered STAT; an injury and the GM playing the character refuse it; two clicks pay once', async () => {
    const s = await scene();
    s.write((w) => { w.character.timed_penalties = [{ stat: 'INT', value: 1, source: 'a/ice-1', label: 'x' }]; });
    const lamp = s.loot('Skin Lamp');
    const both = await Promise.all([1, 2].map(() => s.of(lamp, 'install', { method: 'hospital' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(s.money()).toBe(3000 - 370);
    expect(s.world().character!.timed_penalties).toBeUndefined();
    s.write((w) => { w.character.critical_injuries = [{ name: 'Dismembered Arm', body_part: 'body' }]; });
    expect((await s.of(s.loot('Cyberarm'), 'install', { side: 'left', method: 'hospital' })).body.error).toBe('Treat the Critical Injury first');
    raw().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    expect(refused(await s.of(s.loot('Skin Lamp'), 'install', { method: 'hospital' }))).toEqual([409, CONTROL_ERRORS.GM]);
  });

  it('a failed Cyberdeck option leaves the deck alone', async () => {
    const s = await scene();
    dice(3);
    await s.of(s.buy('Cyberarm'), 'hl-roll', { side: 'left' });
    expect((await s.of(s.rows().at(-1)!.id, 'install', { side: 'left' })).status).toBe(200);
    const deck = s.buy((SYNTHETIC_CORE.programs as readonly { name: string; type: string }[]).find((p) => p.type === 'cyberdeck')!.name, 'programs');
    const option = s.loot('Cyberdeck');
    dice(1, 5);
    expect((await s.of(option, 'install', { side: 'left', ...MEDTECH })).body.surgery?.success).toBe(false);
    expect(s.data(deck)).not.toHaveProperty('in_cyberarm');
    expect(s.data(option).destroyed).toBe(true);
  });

  it('a medical-grade part goes back in with a surgeon and without Humanity Loss', async () => {
    const s = await scene();
    dice(3);
    const id = s.buy('Cyberarm');
    await s.of(id, 'hl-roll', { side: 'left' });
    await s.of(id, 'install', { side: 'left' });
    const lamp = s.buy('Arm Lamp');
    expect((await s.of(lamp, 'install', { side: 'left' })).status).toBe(200);
    expect((await s.of(id, 'destroy')).status).toBe(200);
    expect((await s.of(id, 'medical-grade')).status).toBe(200);
    expect(refused(await s.of(lamp, 'install', { side: 'left' }))[0]).toBe(400);
    const part = s.rows().find((r) => r.item_name === 'Cyberarm' && r.equipped === 1)!.id;
    expect((await s.of(part, 'uninstall')).status).toBe(200);
    const before = s.humanity();
    expect(refused(await s.of(part, 'install', { side: 'left' }))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    expect((await s.of(part, 'install', { side: 'left', method: 'hospital' })).body).toMatchObject({ humanity: { total: 0 }, surgery: { price: 670 } });
    expect(s.humanity()).toBe(before);
  });

  it("somebody else's repair goes on in those hours, the character's own does not; none in a run or on fire", async () => {
    const s = await scene();
    const [mine, theirs, lamp] = [s.loot('Deep Lamp'), s.loot('Glow Nails'), s.loot('Skin Lamp')];
    s.set(mine, 'repair_job', { hours: 30, by: 'self' });
    s.set(theirs, 'repair_job', { hours: 30, by: 'other' });
    for (const id of [mine, theirs]) s.set(id, 'destroyed', true);
    for (const run of [{ active: true }, { active: false, status_effects: [{ type: 'cyberdeck_fire' }] }]) {
      s.write((w) => { w.netrun_state = run; });
      expect((await s.of(lamp, 'install', { method: 'hospital' })).status).toBe(409);
    }
    s.write((w) => { delete w.netrun_state; });
    expect(s.money()).toBe(3000);
    expect((await s.of(lamp, 'install', { method: 'hospital' })).status).toBe(200);
    expect([s.data(mine).repair_job.hours, s.data(theirs).repair_job.hours]).toEqual([30, 26]);
  });

  it('an arm taken apart while its install waits is refused: a surgeon is never sent along with an Action', async () => {
    const s = await scene();
    dice(1);
    const [id, mount] = [s.buy('Cyberarm'), s.buy('Quick Change Mount')];
    await s.of(id, 'hl-roll', { side: 'left' });
    for (const x of [id, mount]) expect((await s.of(x, 'install', { side: 'left' })).status).toBe(200);
    expect((await s.of(id, 'uninstall')).status).toBe(200); // off, whole
    expect(refused(await s.of(id, 'install', { side: 'left', method: 'hospital' }))).toEqual([400, SURGERY_ERRORS.NOT_NEEDED]);
    const real = inventoryService.takesAnAction.bind(inventoryService);
    // The route asks twice before the write waits for its turn; the third time is inside it
    const asked: boolean[] = [];
    vi.spyOn(inventoryService, 'takesAnAction').mockImplementation((...a) => {
      asked.push(real(...a));
      if (asked.length === 2) inventoryService.uninstallCyberware(s.c, id);
      return asked.at(-1)!;
    });
    expect(refused(await s.of(id, 'install', { side: 'left' }))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    expect(asked).toEqual([true, true, false]);
    expect([s.row(id).equipped, s.money()]).toEqual([0, 3000 - 200]);
  });

  it('works for a library character, for whom no hours pass', async () => {
    const made = (await post('/api/characters', { data: { name: '[EXAMPLE] Library', role: 'Solo', ...legalBuild(), cyberware: [], gear: [], weapons: [] } })).body as { id: string };
    const s = inventoryOf(made.id);
    inventoryService.adjustBalance(s.c, 1000, 'test');
    const before = s.money();
    const lamp = s.loot('Skin Lamp');
    expect((await s.of(lamp, 'install', { method: 'hospital' })).body).toMatchObject({ hours: 0, surgery: { price: 370 } });
    expect(s.money()).toBe(before - 370);
  });
});

describe('harvesting cyberware', () => {
  const by = { by: 'medtech', tech: 5, skill_level: 4 };

  it('a Medtech takes the pieces of one body one by one; each is there once', async () => {
    const s = await scene();
    const m = s.say(body('Skin Lamp', 'Deep Lamp', 'Skin Lamp', 'Unheard Of'));
    dice(4);
    const first = await s.harvest(m, 0, by);
    expect(first.body).toMatchObject({ cyberware: 'Skin Lamp', success: true, hours: 4, check: { total: 13, dv: 12 } });
    const lamp = s.rows().find((r) => r.item_name === 'Skin Lamp')!;
    expect(lamp).toMatchObject({ purchase_price: 100, equipped: 0 });
    expect(refused(await s.of(lamp.id, 'install'))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    expect(refused(await s.harvest(m, 0, by))).toEqual([409, HARVEST_ERRORS.TAKEN]);
    dice(6); // 15 against DV15
    expect((await s.harvest(m, 1, by)).body).toMatchObject({ success: false, hours: 2 });
    const broken = s.rows().find((r) => r.item_name === 'Deep Lamp')!;
    expect(s.data(broken.id).destroyed).toBe(true);
    expect((await s.status()).repairs.map((r: Data) => r.name)).toContain('Deep Lamp');
    const before = s.money();
    await post(`/api/inventory/${s.c}/sell/${broken.id}`);
    expect(s.money()).toBe(before);
    dice();
    expect(refused(await s.harvest(m, 3, by))).toEqual([409, HARVEST_ERRORS.UNKNOWN]);
    expect((await s.status()).harvest).toEqual({ message_id: m, taken: [{ index: 0, success: true }, { index: 1, success: false }] });
    expect(s.world().harvest!.offered).toEqual(['Skin Lamp', 'Deep Lamp', 'Skin Lamp', 'Unheard Of']);
  });

  it('chips and an arm on a Quick Change Mount come off with an Action, and nothing else passes', async () => {
    const s = await scene();
    s.write((w) => { w.character.timed_penalties = [{ stat: 'INT', value: 1, source: 'a/ice-1', label: 'x' }]; });
    const m = s.say(body('Tale Chip', { name: 'Cyberarm', quick_change: true }, 'Skin Lamp', 'Tale Chip'));
    dice();
    expect(refused(await s.harvest(m, 2))).toEqual([400, HARVEST_ERRORS.SURGEON]);
    expect(refused(await s.harvest(m, 0, by))).toEqual([400, HARVEST_ERRORS.NOT_NEEDED]);
    expect((await s.harvest(m, 0)).body).toMatchObject({ success: true, hours: 0, check: null });
    expect((await s.harvest(m, 1)).body.success).toBe(true);
    expect(s.world().character!.timed_penalties).toHaveLength(1);
    expect(s.rows().map((r) => r.item_name).sort()).toEqual(['Cyberarm', 'Quick Change Mount', 'Tale Chip']);
    const quick = s.rows().find((r) => r.item_name === 'Cyberarm')!;
    expect(s.data(quick.id)).not.toHaveProperty('loose_arm');
    expect(refused(await s.of(quick.id, 'install', { side: 'left' }))).toEqual([400, SURGERY_ERRORS.CHOOSE]);
    expect((await post('/api/game/pass-time', { campaign_id: s.id, hours: 1 })).status).toBe(200); // the state is still a valid one
    await s.fight(true);
    expect(refused(await s.harvest(m, 2, by))).toEqual([409, DECK_ERRORS.TIME_IN_COMBAT]);
    expect((await s.harvest(m, 3)).status).toBe(200);
    expect(refused(await s.harvest(m, 0))[1]).toBe(NETRUN_ERRORS.MEAT_USED);
  });

  it('only from the newest message of the GM, and never from an older one again', async () => {
    const s = await scene();
    const old = s.say(body('Skin Lamp', 'Glow Nails'));
    const said = s.say(body('Skin Lamp'), 'player');
    dice(9, 9);
    expect((await s.harvest(old, 1, by)).status).toBe(200); // the player's own message changes nothing
    expect(refused(await s.harvest(said, 0, by))).toEqual([409, HARVEST_ERRORS.NOT_NEWEST]);
    clock = Date.now() + 60_000;
    const next = s.say(body('Skin Lamp'));
    expect(refused(await s.harvest(old, 0, by))).toEqual([409, HARVEST_ERRORS.NOT_NEWEST]);
    expect((await s.harvest(next, 0, by)).status).toBe(200);
    raw().prepare('DELETE FROM messages WHERE id = ?').run(next);
    expect(refused(await s.harvest(old, 0, by))).toEqual([409, HARVEST_ERRORS.NOT_NEWEST]);
    clock += 120_000;
    expect(refused(await s.harvest(s.say('Nothing here.'), 0, by))).toEqual([409, HARVEST_ERRORS.NOTHING]);
    clock = Date.now() - 3_600_000;
    for (const [m, i] of [['x', 0], [old, 6], [old, -1], [old, 0.5], [old, '0']] as const) expect((await s.harvest(m, i, by)).status).toBe(400);
  });

  it('the GM reads what was taken and left; a restored snapshot puts the piece back into the body', async () => {
    const s = await scene();
    const m = s.say(body('Skin Lamp', 'Tale Chip'));
    const snap = await sessionManager.saveSnapshot(s.id, '[EXAMPLE] before');
    expect((await s.harvest(m, 1)).status).toBe(200);
    expect((await combatService.treatmentsForGM(s.id, undefined)).harvest).toEqual({ taken: [{ cyberware: 'Tale Chip', intact: true }], left: ['Skin Lamp'] });
    await sessionManager.restoreSnapshot(snap.id, s.id);
    expect(s.rows()).toEqual([]);
    expect((await s.status()).harvest).toBeNull();
    expect((await s.harvest(m, 1)).status).toBe(200);
    expect((await post('/api/game/harvest', { campaign_id: s.id, message_id: m, index: 0, skill_level: 4 })).status).toBe(400);
  });

  it('two clicks take a piece once; another character of the campaign does not get it again', async () => {
    const s = await scene();
    const m = s.say(body('Skin Lamp', 'Tale Chip'));
    dice(5, 5, 5, 5);
    expect((await Promise.all([1, 2].map(() => s.harvest(m, 0, by)))).map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await Promise.all([1, 2].map(() => s.harvest(m, 1)))).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(s.rows()).toHaveLength(2);
    await campaignManager.assignCharacter(s.id, { name: '[EXAMPLE] W', role: 'Solo', stats: { TECH: 5, EMP: 5, BODY: 5 }, hp: { current: 30, max: 30 }, skills: [] } as never);
    expect(s.world().harvest).not.toHaveProperty('offered');
    expect(refused(await s.harvest(m, 1))).toEqual([409, HARVEST_ERRORS.TAKEN]);
  });

  it('a Medtech character operates with their own hands on any venue; the GM playing them refuses it', async () => {
    const s = await scene({ role: 'Medtech' });
    const m = s.say(body('Deep Lamp', 'Tale Chip'));
    dice(5);
    expect((await s.harvest(m, 0, { by: 'self', skill_level: 8 })).body).toMatchObject({ success: true, check: { total: 19, dv: 15 } });
    raw().prepare("UPDATE characters SET data = json_set(data, '$.humanity', -1, '$.gm_controlled', json('true')) WHERE id = ?").run(s.c);
    expect(refused(await s.harvest(m, 1))).toEqual([409, CONTROL_ERRORS.GM]);
    expect(refused(await s.harvest(m, 1, by))[0]).toBe(409);
    const empty = (await campaignManager.create({ name: '[EXAMPLE] Nobody', tone: 'gritty' })).id;
    expect(refused(await post('/api/game/harvest', { campaign_id: empty, message_id: m, index: 0, ...by }))).toEqual([409, HARVEST_ERRORS.NO_CHARACTER]);
    expect(refused(await post('/api/game/harvest', { campaign_id: empty, message_id: m, index: 0 }))).toEqual([409, HARVEST_ERRORS.NO_CHARACTER]);
  });
});
