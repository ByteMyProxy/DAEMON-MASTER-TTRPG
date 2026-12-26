// #546: chips and a Cyberarm on a Quick Change Mount go in and out with an Action and pay Humanity Loss once (Core PDF p.113,
// p.116, p.360, p.366, FAQ p.6). Real app and SQLite; invented [EXAMPLE] rows under the structural names.
import { SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { postInstall, SURGEON } from '../services/inventory/__fixtures__/installAverage.js';
import { describe, it, expect, beforeAll, beforeEach, vi, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { LOOSE_ARM_ERRORS } from '../../shared/data/quickChange.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { projectInventoryForGM } from '../services/chat/inventoryProjection.js';
import { cachedCyberwareLookup } from '../../shared/data/cyberwareInstall.js';

const cw = (name: string, more: object = {}) => ({ name, humanity_loss: '1d6', cost: 100, install: 'clinic', type: 'neuralware', description: '[EXAMPLE] Invented.', ...more });
const limb = (name: string, more: object = {}) => cw(name, { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, ...more });
const CYBERWARE = [
  cw('Neural Link', { foundational: true, slots_provided: 5 }),
  cw('[EXAMPLE] Bus', { requires: 'Neural Link', slot_cost: 1, chipware_socket: true }),
  cw('[EXAMPLE] Chip', { requires: '[EXAMPLE] Bus' }),
  cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 6, limb_type: 'arm' }),
  limb('Quick Change Mount'),
  limb('[EXAMPLE] Gadget'),
  limb('Cyberdeck', { slot_cost: 3 }),
  cw('[EXAMPLE] Spurs', { type: 'cyberlimbs', meat_limb: true, limb_type: 'arm', slot_cost: 2 }),
  cw('Cybereye', { type: 'cyberoptics', foundational: true, slots_provided: 3 }),
];
const PROGRAMS = [
  { name: 'Small Deck', type: 'cyberdeck', class: 'Cyberdeck', cost: 100, slots: 3, availability: 'premium', effect: '[EXAMPLE]' },
  { name: 'Lamp', type: 'booster', class: 'Booster', cost: 20, slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 }, availability: 'premium', effect: '[EXAMPLE]' },
];

beforeAll(() => {
  const dir = path.join(getDataDir(), 'expansions');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cyberpunk-red.json'), JSON.stringify({ cyberware: CYBERWARE, programs: PROGRAMS, 'medical-services': SYN_MEDICAL }));
  gameDataService.reloadGameData();
});
afterAll(() => { vi.restoreAllMocks(); });

const raw = () => db.getDatabase();
let campaignId: string;
let c: string;

async function made() {
  const res = await request(app).post('/api/characters')
    .send({ data: { name: '[EXAMPLE] Quick', role: 'Solo', ...legalBuild({ EMP: 8 }), cyberware: [], gear: [], weapons: [] } });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; data: never };
}
beforeEach(async () => {
  const campaign = await campaignManager.create({ name: '[EXAMPLE] Quick', tone: 'gritty' });
  campaignId = campaign.id;
  const lib = await made();
  await campaignManager.assignCharacter(campaignId, lib.data, lib.id);
  c = (raw().prepare('SELECT id FROM characters WHERE campaign_id = ?').get(campaignId) as { id: string }).id;
  inventoryService.adjustBalance(c, 20000, 'test funds');
});

const buy = (name: string, category = 'cyberware', who = c): string => inventoryService.checkout(who, [{ itemKey: `${category}:${name}`, quantity: 1 }], 'street').items[0].id;
const url = (id: string, what: string, who = c) => `/api/inventory/${who}/cyberware/${id}/${what}`;
const post = (id: string, what: string, body: object = {}) => request(app).post(url(id, what)).send(body);
/** Rolls and installs; the Humanity Loss it took. */
async function put(id: string, body: object = {}): Promise<number> {
  const roll = await post(id, 'hl-roll', body);
  expect(roll.status, JSON.stringify(roll.body)).toBe(200);
  const res = await postInstall(app, url(id, 'install'), body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.humanity.total as number;
}
async function out(id: string): Promise<void> {
  const res = await post(id, 'uninstall');
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}
const row = (id: string) => raw().prepare('SELECT equipped, slot, item_data FROM character_inventory WHERE id = ?').get(id) as { equipped: number; slot: string | null; item_data: string } | undefined;
const data = (id: string) => JSON.parse(row(id)!.item_data) as Record<string, unknown>;
const humanity = (): number => (JSON.parse((raw().prepare('SELECT data FROM characters WHERE id = ?').get(c) as { data: string }).data) as { humanity: number }).humanity;
const setHumanity = (n: number) => raw().prepare("UPDATE characters SET data = json_set(data, '$.humanity', ?) WHERE id = ?").run(n, c);
const refused = async (id: string, what: string, error: string, body: object = {}) => {
  const res = await post(id, what, body);
  expect([res.status, res.body.error]).toEqual([400, error]);
};

async function socketed(): Promise<string> {
  await put(buy('Neural Link'));
  await put(buy('[EXAMPLE] Bus'));
  const chip = buy('[EXAMPLE] Chip');
  return chip;
}
/** A left Cyberarm with a Quick Change Mount, a gadget and a deck that holds a program. */
async function wholeArm() {
  const [arm, mount, gadget, option, deck, lamp] = [buy('Cyberarm'), buy('Quick Change Mount'), buy('[EXAMPLE] Gadget'), buy('Cyberdeck'), buy('Small Deck', 'programs'), buy('Lamp', 'programs')];
  await put(arm, { side: 'left' });
  for (const id of [mount, gadget, option]) await put(id, { side: 'left' });
  inventoryService.installProgram(c, lamp, deck);
  inventoryService.passDeckHours(c, Infinity);
  return { arm, mount, gadget, option, deck, lamp };
}

describe('Humanity Loss is taken once for a chip, every time for other cyberware', () => {
  it('a chip pays when it first goes in; the second time nothing is rolled', async () => {
    const chip = await socketed();
    expect(await put(chip)).toBeGreaterThan(0);
    const after = humanity();
    const first = data(chip).hl_install;
    await out(chip);
    expect((await post(chip, 'hl-roll')).body).toEqual({ needs_choice: false, average: 0 });
    expect(await put(chip)).toBe(0);
    expect(humanity()).toBe(after);
    expect(data(chip).hl_install).toEqual(first); // what it took then stays on record
    expect(await put(buy('[EXAMPLE] Bus'))).toBeGreaterThan(0);
    expect(await put(buy('[EXAMPLE] Chip'))).toBeGreaterThan(0); // another chip is a new one
  });

  it('chips from before: an old install record or the mark of creation counts as paid', async () => {
    const chip = await socketed();
    for (const paid of [{ active: true }, { hl_install: { expr: '1d6', choice: 'average', dice: [], rolled: null, total: 3, at: 'x' } }]) {
      raw().prepare('UPDATE character_inventory SET item_data = ? WHERE id = ?').run(JSON.stringify({ name: '[EXAMPLE] Chip', ...paid }), chip);
      expect(await put(chip)).toBe(0);
      await out(chip);
    }
  });

  it('putting a paid chip back never leaves Humanity over the maximum', async () => {
    const chip = await socketed();
    await put(chip);
    await out(chip);
    setHumanity(100);
    const res = await post(chip, 'install');
    expect(res.body.humanity.humanity_after).toBe(res.body.humanity.max_after);
    expect(res.body.humanity.max_after).toBeLessThan(80); // EMP 8 minus what is installed
    expect(humanity()).toBe(res.body.humanity.max_after);
  });

  it('ordinary cyberware pays again', async () => {
    const eye = buy('Cybereye');
    await put(eye, { side: 'left' });
    await out(eye);
    await refused(eye, 'install', 'Roll Humanity Loss first', { side: 'left', ...SURGEON });
    expect(await put(eye, { side: 'right' })).toBeGreaterThan(0);
  });

  it('a client cannot mark a bought piece as paid', async () => {
    const chip = await socketed();
    for (const key of ['hl_paid', 'active', 'loose_arm']) expect(data(chip)).not.toHaveProperty(key);
    await refused(chip, 'install', 'Roll Humanity Loss first');
  });
});

describe('a Cyberarm on a Quick Change Mount', () => {
  it('comes off whole and goes back whole: nothing breaks, nothing is paid', async () => {
    const a = await wholeArm();
    const before = humanity();
    await out(a.arm);
    for (const id of [a.arm, a.mount, a.gadget, a.option]) {
      expect(row(id)).toMatchObject({ equipped: 0, slot: null });
      expect(data(id).loose_arm).toEqual({ arm: a.arm, side: 'left' });
    }
    expect(data(a.deck)).toMatchObject({ loose_arm: { arm: a.arm, side: 'left' } });
    expect(data(a.deck)).not.toHaveProperty('in_cyberarm');
    expect(data(a.lamp).installed_on).toBe(a.deck);

    expect((await post(a.arm, 'hl-roll')).body).toEqual({ needs_choice: false, average: 0 });
    expect(await put(a.arm)).toBe(0);
    expect(humanity()).toBe(before);
    for (const id of [a.arm, a.mount, a.gadget, a.option]) {
      expect(row(id)).toMatchObject({ equipped: 1, slot: 'left' });
      expect(data(id)).not.toHaveProperty('loose_arm');
    }
    expect(data(a.deck).in_cyberarm).toBe('left');
    expect(data(a.deck)).not.toHaveProperty('loose_arm');
    expect(data(a.lamp).installed_on).toBe(a.deck);
  });

  it('its pieces are neither installed nor sold out of it; the deck in it is not a loose deck', async () => {
    const a = await wholeArm();
    await out(a.arm);
    await refused(a.gadget, 'install', LOOSE_ARM_ERRORS.PIECE, { side: 'left' });
    await refused(a.gadget, 'hl-roll', LOOSE_ARM_ERRORS.PIECE, { side: 'left' });
    expect(() => inventoryService.sellItem(c, a.gadget)).toThrow(LOOSE_ARM_ERRORS.PIECE);
    expect(() => inventoryService.sellItem(c, a.deck)).toThrow(DECK_ERRORS.ARM_SALE);
    expect(() => inventoryService.sellItem(c, a.arm)).toThrow(LOOSE_ARM_ERRORS.HOLDS_DECK);
    const other = buy('Cyberarm');
    await put(other, { side: 'right' });
    await refused(buy('Cyberdeck'), 'hl-roll', DECK_ERRORS.ARM_NEEDS_DECK, { side: 'right' });
  });

  it('goes back only on its own side, only when that is free and the Mount works', async () => {
    const a = await wholeArm();
    await out(a.arm);
    await refused(a.arm, 'install', LOOSE_ARM_ERRORS.SIDE, { side: 'right' });
    const other = buy('Cyberarm');
    await put(other, { side: 'left' });
    await refused(a.arm, 'install', 'That side is already taken');
    await out(other);
    raw().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.destroyed', json('true')) WHERE id = ?").run(a.mount);
    await refused(a.arm, 'install', LOOSE_ARM_ERRORS.MOUNT);
    expect(row(a.gadget)!.equipped).toBe(0);
  });

  it('an untreated injury of the arm keeps it off', async () => {
    const a = await wholeArm();
    await out(a.arm);
    const file = path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json');
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.character.critical_injuries = [{ name: 'Dismembered Arm', location: 'body', effect: '[EXAMPLE]' }];
    fs.writeFileSync(file, JSON.stringify(state));
    await refused(a.arm, 'install', 'Treat the Critical Injury first');
    expect(row(a.arm)!.equipped).toBe(0);
  });

  it('other cyberware put into the natural arm meanwhile is in the way; nothing is written', async () => {
    const a = await wholeArm();
    await out(a.arm);
    const spurs = buy('[EXAMPLE] Spurs');
    await put(spurs, { side: 'left' });
    const all = () => [spurs, a.arm, a.mount, a.gadget, a.option, a.deck].map((id) => row(id));
    const before = all();
    await refused(a.arm, 'install', LOOSE_ARM_ERRORS.IN_THE_WAY);
    expect(all()).toEqual(before);
    await out(spurs);
    expect(await put(a.arm)).toBe(0);
  });

  it('taking it apart frees the pieces, breaks the deck and frees its program', async () => {
    const a = await wholeArm();
    await out(a.arm);
    await out(a.arm); // off already: taken apart
    for (const id of [a.arm, a.mount, a.gadget, a.option]) {
      expect(row(id)!.equipped).toBe(0);
      expect(data(id)).not.toHaveProperty('loose_arm');
    }
    expect(row(a.deck)).toBeUndefined();
    expect(data(a.lamp)).not.toHaveProperty('installed_on');
    await refused(a.arm, 'install', 'Roll Humanity Loss first', { side: 'left', ...SURGEON }); // surgery again
  });

  it('without a working Mount the arm is an ordinary uninstall', async () => {
    const a = await wholeArm();
    raw().prepare("UPDATE character_inventory SET item_data = json_set(item_data, '$.destroyed', json('true')) WHERE id = ?").run(a.mount);
    await out(a.arm);
    expect(data(a.arm)).not.toHaveProperty('loose_arm');
    expect(row(a.deck)).toBeUndefined();
  });

  it('sold without a deck, its pieces stay; a copy of the inventory keeps the arm together', async () => {
    const [arm, mount, gadget] = [buy('Cyberarm'), buy('Quick Change Mount'), buy('[EXAMPLE] Gadget')];
    for (const id of [arm, mount, gadget]) await put(id, { side: 'left' });
    await out(arm);
    const copy = (await made()).id;
    inventoryService.cloneInventory(c, copy);
    const rows = inventoryService.getInventory(copy);
    const its = rows.find((r) => r.item_name === 'Cyberarm')!.id;
    expect(its).not.toBe(arm);
    for (const name of ['Cyberarm', 'Quick Change Mount', '[EXAMPLE] Gadget']) {
      expect(JSON.parse(rows.find((r) => r.item_name === name)!.item_data).loose_arm).toEqual({ arm: its, side: 'left' });
    }
    inventoryService.sellItem(c, arm);
    for (const id of [mount, gadget]) expect(data(id)).not.toHaveProperty('loose_arm');
  });

  it('the GM sees what is in the loose arm', async () => {
    const a = await wholeArm();
    await out(a.arm);
    const seen = projectInventoryForGM(inventoryService.getInventory(c), cachedCyberwareLookup(gameDataService.getCyberware()));
    expect(seen.filter((i) => i.in_loose_arm).map((i) => i.item_name).sort())
      .toEqual(['Cyberarm', 'Cyberdeck', 'Quick Change Mount', 'Small Deck', '[EXAMPLE] Gadget'].sort());
  });
});

describe('the Action', () => {
  const world = () => JSON.parse(fs.readFileSync(path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json'), 'utf8')) as { meat_turn_key?: string };
  async function fight(): Promise<void> {
    expect((await request(app).post('/api/game/encounter').send({ campaign_id: campaignId })).status).toBeLessThan(300);
    const res = await request(app).post(`/api/game/encounter/${campaignId}/initiative`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }

  it('in combat a chip takes the Turn\'s Action, once; a refused change takes none', async () => {
    const chip = await socketed();
    await put(chip);
    await fight();
    const spare = buy('[EXAMPLE] Chip');
    expect((await post(spare, 'install')).status).toBe(400); // no free socket
    expect(world().meat_turn_key).toBeUndefined();
    await out(chip);
    expect(world().meat_turn_key).toBeDefined();
    const again = await post(chip, 'install');
    expect(again.status).toBe(409);
    expect(row(chip)!.equipped).toBe(0);
  });

  it('uninstalling a chip that is not in, and ordinary cyberware, take no Action', async () => {
    const chip = await socketed();
    const eye = buy('Cybereye');
    await put(eye, { side: 'left' });
    await fight();
    await out(chip);
    await out(eye);
    expect(world().meat_turn_key).toBeUndefined();
  });

  it('taking the arm off is the Turn\'s Action, putting it back another; taking it apart is none', async () => {
    const a = await wholeArm();
    await fight();
    await out(a.arm);
    expect(world().meat_turn_key).toBeDefined();
    expect((await post(a.arm, 'install')).status).toBe(409);
    expect(row(a.arm)!.equipped).toBe(0);
    expect(data(a.gadget).loose_arm).toEqual({ arm: a.arm, side: 'left' }); // the refusal left it as it was
    await out(a.arm); // apart, though the Action is used
    expect(data(a.gadget)).not.toHaveProperty('loose_arm');
  });

  it('putting the arm back takes the Action', async () => {
    const a = await wholeArm();
    await out(a.arm);
    await fight();
    expect(world().meat_turn_key).toBeUndefined();
    expect(await put(a.arm)).toBe(0);
    expect(world().meat_turn_key).toBeDefined();
  });

  it('is refused during a run, also when the run starts after the route looked', async () => {
    const chip = await socketed();
    await put(chip);
    const file = path.join(getDataDir(), 'campaigns', campaignId, 'world-state.json');
    fs.writeFileSync(file, JSON.stringify({ ...world(), netrun_state: { active: true, runner_id: c } }));
    const act = vi.fn();
    await expect(netrunningService.changeCyberware(campaignId, c, () => true, act)).rejects.toThrow(DECK_ERRORS.SURGERY_IN_RUN);
    expect(act).not.toHaveBeenCalled();
    expect((await post(chip, 'uninstall')).status).toBe(409);
    expect(row(chip)!.equipped).toBe(1);
  });

  it('outside combat nobody counts Actions', async () => {
    const act = vi.spyOn(netrunningService, 'changeCyberware');
    const chip = await socketed();
    await put(chip);
    expect(act).toHaveBeenCalledTimes(1);
    expect(world().meat_turn_key).toBeUndefined();
    await out(chip);
    await put(chip);
    act.mockRestore();
  });
});
