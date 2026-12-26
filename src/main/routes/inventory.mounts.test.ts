// #554: a third arm and eye on a mount, and an array's extra slots, through the routes (Core PDF p.117, p.368). Real app and
// SQLite; invented [EXAMPLE] rows under the structural names.
import { SYN_MEDICAL } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { postInstall } from '../services/inventory/__fixtures__/installAverage.js';
import { describe, it, expect, beforeAll, beforeEach, vi, afterAll } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app, db, gameDataService, campaignManager, inventoryService, sessionManager } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { MOUNT_ERRORS } from '../../shared/data/cyberwareMounts.js';

const cw = (name: string, more: object = {}) => ({ name, humanity_loss: '1d6', cost: 100, install: 'clinic', type: 'neuralware', description: '[EXAMPLE] Invented.', ...more });
const limb = (name: string, more: object = {}) => cw(name, { type: 'cyberlimbs', requires: 'Cyberarm', slot_cost: 1, ...more });
const CYBERWARE = [
  cw('Cyberarm', { type: 'cyberlimbs', foundational: true, slots_provided: 6, limb_type: 'arm' }),
  limb('Quick Change Mount'),
  limb('Cyberdeck', { slot_cost: 3 }),
  cw('Cybereye', { type: 'cyberoptics', foundational: true, slots_provided: 3 }),
  cw('Cyberaudio Suite', { type: 'cyberaudio', foundational: true, slots_provided: 1 }),
  cw('[EXAMPLE] Tuner', { type: 'cyberaudio', requires: 'Cyberaudio Suite' }),
  cw('[EXAMPLE] Radio', { type: 'cyberaudio', requires: 'Cyberaudio Suite' }),
  cw('[EXAMPLE] Arm Mount', { type: 'borgware', description: '[EXAMPLE] The wearer can mount 2 Cyberarms below the others.' }),
  cw('[EXAMPLE] Array', { type: 'borgware', requires: 'Cyberaudio Suite', description: '[EXAMPLE] Whoever wears it can install 5 additional Cyberaudio Options, and it does not take up a Cyberaudio Option Slot.' }),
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
const refused = async (res: request.Test, text: string) => { const r = await res; expect(r.status).toBe(400); expect(r.body.error).toBe(text); };

async function mountAndArm(): Promise<{ mount: string; arm: string }> {
  const mount = buy('[EXAMPLE] Arm Mount');
  await put(mount);
  const arm = buy('Cyberarm');
  await put(arm, { side: 'lower-left' });
  return { mount, arm };
}

describe('extra arms', () => {
  it('a third arm needs the mount, on the roll and on the install', async () => {
    const arm = buy('Cyberarm');
    await refused(post(arm, 'hl-roll', { side: 'lower-left' }), MOUNT_ERRORS.MISSING);
    await refused(post(arm, 'install', { side: 'lower-left' }), MOUNT_ERRORS.MISSING);
    expect((await post(arm, 'hl-roll', { side: 'upper-left' })).status).toBe(400); // not a place
    expect(row(arm)?.equipped).toBe(0);
  });

  it('goes on the mount, and the mount stays in while it is there', async () => {
    const { mount, arm } = await mountAndArm();
    expect(row(arm)).toMatchObject({ equipped: 1, slot: 'lower-left' });
    await refused(post(mount, 'uninstall'), MOUNT_ERRORS.IN_USE);
    expect(row(mount)?.equipped).toBe(1);
    await out(arm);
    await out(mount);
  });

  it('a snapshot brings it back to its place', async () => {
    const { mount, arm } = await mountAndArm();
    const snap = await sessionManager.saveSnapshot(campaignId, '[EXAMPLE] arms');
    await out(arm);
    await out(mount);
    await sessionManager.restoreSnapshot(snap.id, campaignId);
    expect(row(arm)).toMatchObject({ equipped: 1, slot: 'lower-left' });
    expect(row(mount)?.equipped).toBe(1);
  });

  it('takes in a deck, and comes off whole on a Quick Change Mount; without the mount it cannot go back', async () => {
    const { mount, arm } = await mountAndArm();
    const quick = buy('Quick Change Mount');
    await put(quick, { side: 'lower-left' });
    const deck = buy('Small Deck', 'programs');
    const option = buy('Cyberdeck');
    await put(option, { side: 'lower-left' });
    expect(JSON.parse(row(deck)!.item_data).in_cyberarm).toBe('lower-left');
    await out(arm);
    expect(row(quick)?.equipped).toBe(0);
    await out(mount);
    await refused(post(arm, 'install', { side: 'lower-left' }), MOUNT_ERRORS.MISSING);
    await put(mount);
    await put(arm, { side: 'lower-left' });
    expect([arm, quick, option].map((id) => row(id)?.slot)).toEqual(['lower-left', 'lower-left', 'lower-left']);
    expect(JSON.parse(row(deck)!.item_data).in_cyberarm).toBe('lower-left');
  });
});

it('an array goes into a full suite, makes room, and stays while the room is used', async () => {
  await put(buy('Cyberaudio Suite'));
  await put(buy('[EXAMPLE] Tuner'));
  const array = buy('[EXAMPLE] Array');
  await put(array);
  await refused(post(buy('[EXAMPLE] Array'), 'hl-roll'), 'Already installed in this foundation');
  const extra = buy('[EXAMPLE] Radio');
  await put(extra);
  await refused(post(array, 'uninstall'), MOUNT_ERRORS.SLOTS_IN_USE);
  await out(extra);
  await out(array);
});
