// #585: the purchase route passes the design on as it came and trusts no price without the server's own.
import { describe, it, expect, vi, afterEach } from 'vitest';
import request from 'supertest';
import { app, netrunningService } from '../server.js';
import { SHOP_ERRORS } from '../../shared/netrunning/architecturePrice.js';
import { ConflictError } from '../../shared/errors.js';

const CAMPAIGN = '11111111-1111-4111-8111-111111111111';
const post = (body: object, id = CAMPAIGN) => request(app).post(`/api/netrunning/buy-architecture/${id}`).send(body);
afterEach(() => { vi.restoreAllMocks(); });

describe('POST /api/netrunning/buy-architecture/:campaignId', () => {
  it('answers 201 with the balance left', async () => {
    const buy = vi.spyOn(netrunningService, 'buyArchitecture').mockResolvedValue({ balance: 5 });
    const res = await post({ name: 'home', floors: [{ type: 'empty' }], total: 70, character_id: 'x' });
    expect([res.status, res.body]).toEqual([201, { balance: 5 }]);
    expect(buy.mock.calls).toEqual([[CAMPAIGN, 'home', [{ type: 'empty' }], 70]]);
  });

  it('a bad id, name or total is a 400; a refusal keeps its text', async () => {
    const buy = vi.spyOn(netrunningService, 'buyArchitecture').mockRejectedValue(new ConflictError(SHOP_ERRORS.PRICE_CHANGED));
    const good = { name: 'home', floors: [], total: 70 };
    expect((await post(good, 'nope')).status).toBe(400);
    for (const bad of [{ name: 5 }, { name: 'x'.repeat(101) }, { total: undefined }, { total: '70' }, { total: 0.5 }]) expect((await post({ ...good, ...bad })).status).toBe(400);
    expect(buy).not.toHaveBeenCalled();
    const res = await post(good);
    expect([res.status, res.body.error]).toEqual([409, SHOP_ERRORS.PRICE_CHANGED]);
  });
});
