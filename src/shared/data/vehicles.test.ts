// #476, #587: vehicles that are priced per room. Invented [EXAMPLE] rows.
import { assertPurchasable, craftPrice, isPerRoomVehicle, minRooms, roomsName, roomsOf, withRooms, VEHICLE_ERRORS } from './vehicles.js';
import { ValidationError } from '../errors.js';

const vehicle = (item: Record<string, unknown>) => ({ item: { name: '[EXAMPLE] Hover Barge', cost: 300, availability: 'premium', ...item }, catalogCategory: 'vehicles' });
const BARGE = { per_room: true, min_rooms: 3, seats: 2 };

describe('assertPurchasable', () => {
  it('refuses a per-room vehicle nobody said the rooms of, also when its own row claims some', () => {
    for (const item of [{ per_room: true }, { ...BARGE, rooms: 50 }]) {
      expect(() => assertPurchasable(vehicle(item))).toThrow(ValidationError);
      expect(() => assertPurchasable(vehicle(item))).toThrow(VEHICLE_ERRORS.PER_ROOM);
    }
    expect(() => assertPurchasable({ ...vehicle(BARGE), rooms: 3 })).not.toThrow();
  });
  it('passes an ordinary vehicle and any non-vehicle row', () => {
    expect(() => assertPurchasable(vehicle({ description: 'Flies low.', seats: 2 }))).not.toThrow();
    expect(() => assertPurchasable({ item: { name: '[EXAMPLE] Widget', per_room: true, description: 'priced per room' }, catalogCategory: 'gear' })).not.toThrow();
  });
  it('fails closed: an unflagged vehicle whose own text says "per room" is refused', () => {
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

it('isPerRoomVehicle: by its flag or its text, vehicles only', () => {
  expect([vehicle({ per_room: true }), vehicle({ notes: 'Cost is per room.' }), vehicle({}), { item: { per_room: true }, catalogCategory: 'gear' }].map(isPerRoomVehicle)).toEqual([true, true, false, false]);
});

describe('withRooms', () => {
  it('is the row at the price of all rooms, in the category of that price; the catalog row stays', () => {
    const hit = vehicle(BARGE);
    expect(withRooms(hit, 4)).toEqual({ catalogCategory: 'vehicles', rooms: 4, item: { ...hit.item, cost: 1200, availability: 'very_expensive' } });
    expect(hit.item).toMatchObject({ cost: 300, availability: 'premium' });
    // a category the catalog names above the price is never lowered
    expect(withRooms(vehicle({ ...BARGE, availability: 'super_luxury' }), 3)).toMatchObject({ item: { cost: 900, availability: 'super_luxury' } });
  });
  it.each([[undefined, 'PER_ROOM'], [2, 'ROOMS'], [0, 'ROOMS'], [-3, 'ROOMS'], [51, 'ROOMS'], [3.5, 'ROOMS'], [NaN, 'ROOMS'], ['3' as never, 'ROOMS']] as const)('%s rooms: %s', (rooms, error) => {
    expect(withRooms(vehicle(BARGE), rooms)).toBe(VEHICLE_ERRORS[error]);
  });
  it('without a readable minimum there is no sale, and a bike has no rooms', () => {
    for (const item of [{ per_room: true }, { per_room: true, min_rooms: 0 }, { per_room: true, min_rooms: '2' }, { description: 'Priced per room.', min_rooms: 2 }]) expect(withRooms(vehicle(item), 5)).toBe(VEHICLE_ERRORS.NO_MINIMUM);
    expect(withRooms(vehicle({}), 2)).toBe(VEHICLE_ERRORS.NOT_BY_ROOM);
    expect(withRooms({ item: BARGE, catalogCategory: 'gear' }, 3)).toBe(VEHICLE_ERRORS.NOT_BY_ROOM);
    expect(typeof withRooms(vehicle({ ...BARGE, cost: 1e308 }), 50)).toBe('string');
  });
  it('minRooms reads own fields only', () => {
    expect([minRooms(BARGE), minRooms({ min_rooms: 2 }), minRooms(Object.create(BARGE))]).toEqual([3, null, null]);
  });
});

describe('an owned craft', () => {
  it('is worth its rooms at today\'s price, else what it is stored with', () => {
    const own = { per_room: true, rooms: 4, cost: 1000 };
    expect(craftPrice(own, { ...BARGE, cost: 300 })).toBe(1200);
    expect(craftPrice(own, { ...BARGE, min_rooms: 9, cost: 300 })).toBe(1200); // a later minimum changes nothing
    expect(craftPrice(own, null)).toBe(1000);
  });
  it('has no price while its rooms are unknown; any other vehicle is not asked', () => {
    for (const own of [{ per_room: true, cost: 300 }, { per_room: true, rooms: 51, cost: 300 }, { cost: 300 }]) expect(craftPrice(own, { ...BARGE, cost: 300 })).toBeNull();
    expect(craftPrice({ cost: 300 }, { cost: 400 })).toBeUndefined();
    expect(craftPrice(null, null)).toBeUndefined();
  });
  it('says its rooms', () => {
    expect([roomsOf('{"per_room":true,"rooms":2}'), roomsOf({ rooms: 2 }), roomsOf('x')]).toEqual([2, null, null]);
    expect([roomsName('Barge', 1), roomsName('Barge', 3), roomsName('Bike', null)]).toEqual(['Barge (1 room)', 'Barge (3 rooms)', 'Bike']);
  });
});
