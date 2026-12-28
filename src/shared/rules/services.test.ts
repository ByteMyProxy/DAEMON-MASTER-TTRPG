// #623: the services list and the hospital bill. Invented [EXAMPLE] rows.
import { describe, it, expect } from 'vitest';
import { SYN_ECONOMY } from '../data/__fixtures__/syntheticCatalog.js';
import { afterCare, HOSPITAL_ERRORS, HOSPITAL_LIMITS, hospitalBill, hospitalView, priceService, readServiceOffer, servicePast, services, SERVICE_ERRORS } from './services.js';

const none = SYN_ECONOMY.filter((r) => r.kind !== 'service');

describe('services', () => {
  it('prices an order from its row, times the quantity', () => {
    expect(priceService(SYN_ECONOMY, { name: '[example]  Guide, Per Hour', quantity: 3 })).toMatchObject({ eb: 390, row: { per: 'hour' } });
    expect(priceService(SYN_ECONOMY, { name: '[EXAMPLE] Rickshaw', quantity: 1 })).toMatchObject({ eb: 25 });
  });
  it.each([
    [{ name: '[EXAMPLE] Rickshaw', quantity: 0 }, SERVICE_ERRORS.QUANTITY], [{ name: '[EXAMPLE] Rickshaw', quantity: 1.5 }, SERVICE_ERRORS.QUANTITY],
    [{ name: '[EXAMPLE] Rickshaw', quantity: 100 }, SERVICE_ERRORS.QUANTITY], [{ name: 'constructor', quantity: 1 }, SERVICE_ERRORS.UNKNOWN],
    [{ name: '[EXAMPLE] Ward DV12', quantity: 1 }, SERVICE_ERRORS.ELSEWHERE], [{ name: '[EXAMPLE] Cot, Per Night', quantity: 1 }, SERVICE_ERRORS.ELSEWHERE],
    [{ name: 'Therapy ([EXAMPLE])', quantity: 1 }, SERVICE_ERRORS.ELSEWHERE],
  ])('%o: %s', (order, text) => { expect(priceService(SYN_ECONOMY, order)).toBe(text); });
  it('without the list nothing has a price (#252)', () => { expect(priceService(none, { name: 'Taxi', quantity: 1 })).toBe(SERVICE_ERRORS.NO_TABLE); });
  it('offers only what the app does nowhere else', () => { expect(services(SYN_ECONOMY).map((r) => r.name)).toEqual(['[EXAMPLE] Rickshaw', '[EXAMPLE] Guide, Per Hour']); });

  it('reads the offer of a message and nothing that is none', () => {
    const fence = (o: unknown) => `Text\n<!--SERVICE\n${JSON.stringify(o)}\nSERVICE-->`;
    expect(readServiceOffer(fence({ name: ' Taxi ', quantity: 2, price: 0 }))).toEqual({ name: 'Taxi', quantity: 2 });
    expect(readServiceOffer(fence({ name: 'Taxi' }))).toEqual({ name: 'Taxi', quantity: 1 });
    for (const bad of [{ name: '' }, { name: 'a<b' }, { name: 'Taxi', quantity: '2' }, { name: 'Taxi', quantity: null }, { name: 'Taxi', quantity: -1 }, {}]) expect(readServiceOffer(fence(bad))).toBeNull();
    expect(readServiceOffer('no fence')).toBeNull();
  });
  it('a paid message and everything before it stay paid', () => {
    const done = { message_id: 'b', at: '2026-01-02T00:00:00.000Z' };
    expect([servicePast(undefined, { id: 'b', created_at: done.at }), servicePast(done, { id: 'b', created_at: '2027-01-01T00:00:00.000Z' }),
      servicePast(done, { id: 'a', created_at: '2026-01-01T00:00:00.000Z' }), servicePast(done, { id: 'c', created_at: '2026-01-03T00:00:00.000Z' })]).toEqual([false, true, true, false]);
  });
});

describe('the hospital bill', () => {
  it.each([[8, 0, 60], [12, 0, 60], [13, 0, 240], [16, 2, 240 + 180], [30, 1, 240 + 90]])('DV%i and %i nights: %i eb', (dv, nights, eb) => {
    expect(hospitalBill(SYN_ECONOMY, { dv, nights })).toMatchObject({ eb });
  });
  it('is refused without the bed or the treatment rows', () => {
    expect(hospitalBill(none, { dv: 13, nights: 0 })).toBe(HOSPITAL_ERRORS.NO_TABLE);
    expect(hospitalBill(SYN_ECONOMY.filter((r) => r.kind !== 'service' || !r.bed), { dv: 13, nights: 0 })).toBe(HOSPITAL_ERRORS.NO_TABLE);
    expect(hospitalView({ dv: 13, treated: ['x'], nights: 0 }, none)).toEqual({ dv: 13, treated: ['x'], nights: 0, bill: null });
  });
  it('keeps the highest DV of the visit', () => {
    const one = afterCare(undefined, 'Stabilization', 15);
    if (typeof one === 'string') throw new Error(one);
    expect(afterCare({ ...one, nights: 2 }, '[EXAMPLE] Cut', 13)).toEqual({ dv: 15, treated: ['Stabilization', '[EXAMPLE] Cut'], nights: 2 });
    expect(afterCare({ dv: 10, treated: Array.from({ length: HOSPITAL_LIMITS.treated }, () => 'x'), nights: 0 }, 'y', 10)).toBe(HOSPITAL_ERRORS.FULL);
  });
});
