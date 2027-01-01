// #613 (Core PDF p.350): a Bodyweight Suit has SP of its own at head and body, is repaired as one piece, and holds hardware of a cyberdeck
// only while it is worn. Through the routes (supertest, per-file DATA_DIR); invented [EXAMPLE] rows.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import { app, db, campaignManager, gameDataService, inventoryService, netrunningService } from '../server.js';
import { getDataDir } from '../utils/dataDir.js';
import { installKit } from '../services/netrunning/__fixtures__/dive.js';
import { SYNTHETIC_CORE, SYN_BODY_ARMOR, SYN_HARDWARE, SYN_PROGRAM_CYBERDECK, SYN_SHIELD, writeSyntheticCore } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { legalBuild } from '../../shared/data/__fixtures__/legalCharacter.js';
import { DECK_ERRORS } from '../../shared/netrunning/deck.js';
import { NETRUN_ERRORS } from '../../shared/netrunning/rules.js';
import type { CombatStatus } from '../../shared/types/combat.js';

// The deck rules know a suit by this name; the numbers are invented
const SUIT = { name: 'Bodyweight Suit', sp: 9, penalty: 0, covers: ['head', 'body'], is_set: true, cost: 90, availability: 'premium', description: '[EXAMPLE] invented armor worn as a set.' };
const OTHER = { ...SUIT, name: 'Bodyweight Suit (Spare)' };

beforeAll(() => {
  writeSyntheticCore(path.join(getDataDir(), 'expansions'), {
    armor: [...SYNTHETIC_CORE.armor, SUIT, OTHER], programs: [...SYNTHETIC_CORE.programs, ...Object.values(SYN_HARDWARE)],
  } as never);
  gameDataService.reloadGameData();
});

const post = (url: string, body: object) => request(app).post(url).send(body);
const ok = <T extends { status: number; body: unknown }>(res: T): T => { expect(res.status, JSON.stringify(res.body)).toBeLessThan(300); return res; };
const SURE = { modifiers: [1, 2].map((i) => ({ source: 'manual', label: `[EXAMPLE] ${i}`, value: 10 })) };

async function scene() {
  const lib = ok(await post('/api/characters', { data: { name: '[EXAMPLE] Vex', role: 'Netrunner', ...legalBuild(), cyberware: [], gear: [], weapons: [] } }));
  const id = (await campaignManager.create({ name: '[EXAMPLE] Suit', tone: 'gritty' })).id;
  await campaignManager.assignCharacter(id, lib.body.data, lib.body.id);
  const c = campaignManager.getCampaignCharacterId(id)!;
  inventoryService.adjustBalance(c, 9000, 'test funds');
  const buy = (name: string, category = 'armor') => inventoryService.checkout(c, [{ itemKey: `${category}:${name.toLowerCase()}`, quantity: 1 }] as never, 'street').items[0].id;
  const wear = (item: string, equipped = true) => request(app).patch(`/api/inventory/${c}/items/${item}`).send({ equipped });
  const row = (item: string) => inventoryService.getInventory(c).find((r) => r.id === item);
  return {
    id, c, buy, wear, row,
    data: (item: string) => JSON.parse(row(item)!.item_data) as Record<string, unknown>,
    status: async () => ok(await request(app).get(`/api/game/combat-status/${id}`)).body as CombatStatus,
    hit: (amount: number, location: string) => post('/api/game/damage', { campaign_id: id, amount, location }),
    drop: (item: string) => post(`/api/inventory/${c}/sell`, { route: 'discard', inventoryId: item }),
    /** Jacked in, with one piece of hardware on the deck. */
    jackIn: async (piece?: { name: string }) => {
      installKit(db, c);
      const deck = buy(SYN_PROGRAM_CYBERDECK.name, 'programs');
      if (piece) {
        const item = buy(piece.name, 'programs');
        ok(await post(`/api/inventory/${c}/programs/${item}/install`, { deckId: deck }));
        ok(await post('/api/game/pass-time', { campaign_id: id, hours: 1 }));
      }
      await netrunningService.saveArchitecture(id, 'net', [{ level: '1', floor_type: 'empty', ice: [] }]);
      return netrunningService.jackIn(id, 'net', deck);
    },
  };
}
const refusal = (res: { status: number; body: { error?: string } }) => [res.status, res.body.error];

describe('SP of head and body', () => {
  it('a suit put on after creation counts at both, and a hit wears down only where it lands', async () => {
    const s = await scene();
    const suit = s.buy(SUIT.name);
    expect((await s.status()).armor).toMatchObject({ head_sp: { max: 0 }, body_sp: { max: 0 } });
    ok(await s.wear(suit));
    expect((await s.status()).armor).toMatchObject({ head_sp: { current: 9, max: 9 }, body_sp: { current: 9, max: 9 } });
    const res = ok(await s.hit(10, 'head'));
    expect(res.body.damage.ablated).toEqual([{ inventory_id: suit, name: SUIT.name, location: 'head', sp_before: 9, sp_after: 8 }]);
    const { armor } = await s.status();
    expect(armor).toMatchObject({ head_sp: { current: 8, max: 9 }, body_sp: { current: 9, max: 9 }, head_source: { name: SUIT.name }, body_source: { name: SUIT.name } });
    expect(armor.sources!.map((x) => [x.inventory_id, x.covers, x.current])).toEqual([[suit, ['head'], 8], [suit, ['body'], 9]]);
  });

  it('one repair makes both whole at once; other armor is a repair of its own', async () => {
    const s = await scene();
    const suit = s.buy(SUIT.name);
    const vest = s.buy(SYN_BODY_ARMOR.name);
    ok(await s.wear(vest));
    ok(await s.hit(8, 'body'));
    ok(await s.wear(suit));
    for (const where of ['head', 'head', 'body']) ok(await s.hit(10, where));
    const list = async () => (await s.status()).repairs!.map((r) => [r.inventory_id, r.state]);
    expect((await list()).sort()).toEqual([[suit, 'SP head 7/9, body 8/9'], [vest, 'SP 6/7']].sort());
    const res = ok(await post('/api/game/repair', { campaign_id: s.id, inventory_id: suit, ...SURE }));
    expect(res.body.success).toBe(true);
    ok(await post('/api/game/pass-time', { campaign_id: s.id, hours: res.body.job.hours }));
    expect((await s.status()).armor).toMatchObject({ head_sp: { current: 9, max: 9 }, body_sp: { current: 9, max: 9 } });
    expect(await list()).toEqual([[vest, 'SP 6/7']]);
  });

  it('a snapshot brings both back', async () => {
    const s = await scene();
    const suit = s.buy(SUIT.name);
    ok(await s.wear(suit));
    ok(await s.hit(10, 'head'));
    const saved = ok(await post('/api/sessions/snapshots', { campaign_id: s.id, name: 'Suit' })).body;
    ok(await s.hit(10, 'body'));
    expect(s.data(suit).current_sp).toBe(8);
    ok(await post(`/api/sessions/snapshots/${s.id}/${saved.id}/restore`, {}));
    expect(s.data(suit).current_sp).toEqual({ head: 8, body: 9 });
  });
});

describe('hardware in the suit during a run', () => {
  it('the suit stays on, nothing takes its place, and it is not thrown away; after Jack Out it is free', async () => {
    const s = await scene();
    const suit = s.buy(SUIT.name);
    const [spare, vest, shield] = [s.buy(OTHER.name), s.buy(SYN_BODY_ARMOR.name), s.buy(SYN_SHIELD.name)];
    ok(await s.wear(suit));
    expect((await s.jackIn(SYN_HARDWARE.range)).hardware).toEqual([expect.objectContaining({ in_suit: true })]);
    for (const res of [await s.wear(suit, false), await s.wear(vest), await s.wear(spare)]) expect(refusal(res)).toEqual([409, DECK_ERRORS.SUIT_IN_RUN]);
    expect([suit, spare, vest].map((x) => s.row(x)!.equipped)).toEqual([1, 0, 0]);
    expect(refusal(await s.drop(suit))).toEqual([409, DECK_ERRORS.SALE_IN_RUN]);
    ok(await s.drop(spare)); // not the one that is worn
    expect(refusal(await s.wear(shield))).toEqual([409, NETRUN_ERRORS.NET_TAKEN]); // its own rule (an Action), not the suit's
    await netrunningService.jackOutUnsafe(s.id);
    ok(await s.wear(vest));
    expect(s.row(suit)!.equipped).toBe(0);
    ok(await s.drop(suit));
    expect(s.row(suit)).toBeUndefined();
  });

  it('a suit that holds nothing comes off in a run, without an Action', async () => {
    const s = await scene();
    const suit = s.buy(SUIT.name);
    ok(await s.wear(suit));
    const before = await s.jackIn();
    expect(before.hardware ?? []).toEqual([]);
    ok(await s.wear(suit, false));
    const now = (await netrunningService.getNetrunStatus(s.id))!;
    expect([now.net_actions_remaining, now.turn_action]).toEqual([before.net_actions_remaining, before.turn_action]);
  });

  it('a run whose suit is off already holds up nothing else', async () => {
    const s = await scene();
    const suit = s.buy(SUIT.name);
    const vest = s.buy(SYN_BODY_ARMOR.name);
    ok(await s.wear(suit));
    await s.jackIn(SYN_HARDWARE.range);
    db.getDatabase().prepare('UPDATE character_inventory SET equipped = 0, slot = NULL WHERE id = ?').run(suit); // as a run from before #613
    ok(await s.wear(vest));
    ok(await s.drop(suit));
  });

  it('without the suit the piece takes a slot of the deck', async () => {
    const s = await scene();
    const s2 = await s.jackIn(SYN_HARDWARE.range);
    expect(s2.hardware).toEqual([expect.not.objectContaining({ in_suit: true })]);
  });
});
