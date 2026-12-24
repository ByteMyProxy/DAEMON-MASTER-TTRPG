// #571: the two hardware routes take no roll and no name from the client.
import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const DECK = '22222222-2222-4222-8222-222222222222';
const post = (path: string, body: object, id = CAMPAIGN) => request(app).post(`/api/netrunning/${path}/${id}`).send(body);
afterEach(() => { vi.restoreAllMocks(); });

describe('hardware routes', () => {
  it('restore-programs answers with the run and what came back', async () => {
    const restore = vi.spyOn(netrunningService, 'restorePrograms').mockResolvedValue({ state: null, restored: ['[EXAMPLE] Wall'] });
    const res = await post('restore-programs', { programs: ['x'] });
    expect([res.status, res.body]).toEqual([200, { state: null, restored: ['[EXAMPLE] Wall'] }]);
    expect(restore.mock.calls).toEqual([[CAMPAIGN]]);
    expect((await post('restore-programs', {}, 'nope')).status).toBe(400);
  });

  it('unlock-deck passes the deck on, never a roll; anything but an id is a 400', async () => {
    const unlock = vi.spyOn(netrunningService, 'unlockDeck').mockResolvedValue({ unlocked: true, dv: 3, roll: { total: 9 } } as never);
    expect((await post('unlock-deck', { deck: DECK, roll: 99 })).status).toBe(200);
    expect(unlock.mock.calls).toEqual([[CAMPAIGN, DECK]]);
    for (const deck of [undefined, 7, 'x', [DECK], null]) expect((await post('unlock-deck', { deck })).status).toBe(400);
    expect(unlock).toHaveBeenCalledTimes(1);
  });
});
