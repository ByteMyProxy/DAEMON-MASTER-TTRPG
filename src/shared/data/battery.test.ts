// #603: battery packs of exotic weapons (Core Rulebook PDF p.349-350). Invented [EXAMPLE] data.
import { describe, expect, it } from 'vitest';
import { BATTERY_KEY, batteryPackRows, batteryStatus, isPackFor, packBattery, packName, shotsLeft, usedAfterHours, usedAfterShots } from './battery';

const weapon = (name: string, battery: object, more: object = {}) => ({ name, type: 'exotic', exotic_rules: { battery }, source: 'book', ...more });
const used = (n: unknown) => JSON.stringify({ [BATTERY_KEY]: n });

describe('charge', () => {
  it('is full unless a pack says what was shot out of it, and never beyond its shots', () => {
    const pack = { shots: 5 };
    expect(['{}', 'x', null, used(2), used(9), used(-3), used('2'), used(null)].map((d) => shotsLeft(d, pack))).toEqual([5, 5, 5, 3, 0, 5, 5, 5]);
    expect(usedAfterShots(used(4), pack, 3)).toBe(5);
  });

  it('comes back evenly, so that single hours add up to the whole pack for every size and time', () => {
    for (let shots = 1; shots <= 60; shots += 1) {
      for (let hours = 1; hours <= 24; hours += 1) {
        let data = used(shots);
        for (let h = 0; h < hours; h += 1) {
          expect(shotsLeft(data, { shots, hours })).toBeLessThanOrEqual(Math.floor((shots * h) / hours + 1e-6));
          data = used(usedAfterHours(data, { shots, hours }, 1));
        }
        expect(shotsLeft(data, { shots, hours })).toBe(shots);
      }
    }
    expect(usedAfterHours(used(3), { shots: 5 }, 100)).toBe(3); // no time printed
  });
});

describe('spare packs', () => {
  it('one gear row for each weapon with a price, from the first row of its name', () => {
    const rows = batteryPackRows([
      weapon('Zapper', { shots: 5, hours: 2, cost: 60 }), weapon('zapper', { shots: 9, cost: 5 }), weapon('Free', { shots: 5 }),
      weapon('Made Up', { shots: 5, cost: 60 }, { source: 'template' }), weapon('Known', { shots: 5, cost: 60 }), weapon('Bad', { shots: 0, cost: 60 }),
      weapon('x'.repeat(200), { shots: 5, cost: 60 }), { name: 'Rifle', type: 'ranged' }, null, 7,
    ], [{ name: 'Battery Pack (KNOWN)' }]);
    expect(rows).toEqual([{ name: 'Battery Pack (Zapper)', category: 'Electronics', cost: 60, availability: 'costly', source: 'book', description: 'A spare battery pack for the Zapper: 5 shots, recharged in 2 hours.' }]);
  });

  it('offers the fullest one that works and holds more than the pack in the weapon', () => {
    const row = (id: string, data = '{}', key = 'gear:battery pack (zapper)') => ({ id, item_name: packName('Zapper'), item_key: key, item_category: 'gear', item_data: data });
    const pack = { shots: 5 };
    const rows = [row('low', used(4)), row('mid', used(2)), row('out', '{"shorted":{}}'), row('other', '{}', 'gear:battery pack (tickler)')];
    expect(batteryStatus(used(5), 'Zapper', pack, rows)).toEqual({ battery: true, rounds: { count: 0, size: 5 }, loads: [{ item_id: 'mid', name: 'Battery Pack (Zapper)', rounds: 3 }] });
    expect(batteryStatus(used(2), 'Zapper', pack, rows).loads).toEqual([]);
    expect(isPackFor({ item_category: 'gear', item_key: 'gear:Battery Pack (ZAPPER)' }, 'Zapper')).toBe(true); // as creation stores it
    expect(isPackFor({ item_category: 'weapons', item_key: 'gear:battery pack (zapper)' }, 'Zapper')).toBe(false);
  });

  it('a pack knows its weapon, also by a name with a trademark sign, a ligature or a hard space', () => {
    for (const name of ['Zap Gun™', 'Zap Gun ®', 'Zap\u00a0Gun', '\ufb01zz Gun']) {
      const row = { item_category: 'gear', item_key: `gear:${packName(name).toLowerCase()}` };
      expect(isPackFor(row, name)).toBe(true);
      expect(packBattery(row, [{ name: 'Other' }, weapon(name, { shots: 5 })])).toEqual({ shots: 5 });
    }
    expect(packBattery({ item_category: 'gear', item_key: 'gear:radio' }, [weapon('Zapper', { shots: 5 })])).toBeUndefined();
  });
});
