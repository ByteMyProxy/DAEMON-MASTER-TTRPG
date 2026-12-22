import { assertPurchasable, isPerRoomVehicle, VEHICLE_ERRORS } from './vehicles.js';
import { ValidationError } from '../errors.js';

const vehicle = (item: Record<string, unknown>) => ({ item: { name: '[EXAMPLE] Hover Barge', cost: 500, ...item }, catalogCategory: 'vehicles' });

describe('assertPurchasable (#476 R-S2)', () => {
  it('refuses a per_room vehicle with the fixed text', () => {
    expect(() => assertPurchasable(vehicle({ per_room: true }))).toThrow(ValidationError);
    expect(() => assertPurchasable(vehicle({ per_room: true }))).toThrow(VEHICLE_ERRORS.PER_ROOM);
  });

  it('passes an ordinary vehicle and any non-vehicle row', () => {
    expect(() => assertPurchasable(vehicle({ description: 'Flies low.', seats: 2 }))).not.toThrow();
    expect(() => assertPurchasable({ item: { name: '[EXAMPLE] Widget', per_room: true, description: 'priced per room' }, catalogCategory: 'gear' })).not.toThrow();
  });

  it('(security review) fails closed: an unflagged vehicle whose own description or notes say "per room" is refused', () => {
    expect(() => assertPurchasable(vehicle({ description: 'Rooms are sold Per  Room, minimum two.' }))).toThrow(VEHICLE_ERRORS.PER_ROOM);
    expect(() => assertPurchasable(vehicle({ notes: 'cost is per\nroom' }))).toThrow(VEHICLE_ERRORS.PER_ROOM);
  });

  it('reads only own string fields, and only the first 4000 characters', () => {
    const proto = Object.create({ description: 'per room' }) as Record<string, unknown>;
    expect(() => assertPurchasable({ item: proto, catalogCategory: 'vehicles' })).not.toThrow();
    expect(() => assertPurchasable(vehicle({ description: 7, notes: ['per room'] }))).not.toThrow();
    expect(() => assertPurchasable(vehicle({ description: `${'x'.repeat(4000)} per room` }))).not.toThrow();
  });
});

describe('isPerRoomVehicle (#669)', () => {
  it('is the condition assertPurchasable refuses on', () => {
    expect(isPerRoomVehicle(vehicle({ per_room: true }))).toBe(true);
    expect(isPerRoomVehicle(vehicle({ notes: 'Cost is per room.' }))).toBe(true);
    expect(isPerRoomVehicle(vehicle({}))).toBe(false);
    expect(isPerRoomVehicle({ item: { per_room: true }, catalogCategory: 'gear' })).toBe(false);
  });
});
