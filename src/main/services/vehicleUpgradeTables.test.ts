// #592: the Family Motorpool and the vehicle upgrades (Core PDF p.163-166). Invented names and texts only.
import { describe, it, expect } from 'vitest';
import { parseEconomyTables } from './economyTables.js';
import { NOMAD, POOL, PRICE_LINE, UPGRADES } from './__fixtures__/nomadTables.js';
import { MOTORPOOL_COUNT, VEHICLE_UPGRADE_COUNT } from './vehicleUpgradeTables.js';
import { upgradeCategories } from '../utils/extractionUpgrade.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';
import { SYN_ECONOMY } from '../../shared/data/__fixtures__/syntheticCatalog.js';
import { precedenceKey, type VehicleUpgradeRow } from '../../shared/types/gamedata.js';

const read = (lines: readonly string[]) => parseEconomyTables(lines.join('\n'));
const swap = (from: string, to: string) => read(NOMAD.map((l) => l.replace(from, to)));
const upgrades = (rows: ReturnType<typeof read>) => rows.filter((r): r is VehicleUpgradeRow => r.kind === 'vehicle-upgrade');
const pool = (rows: ReturnType<typeof read>) => rows.filter((r) => r.kind === 'motorpool');

describe('the Nomad tables', () => {
  const rows = read(NOMAD);
  const one = (name: string) => upgrades(rows).find((r) => r.name === name)!;

  it('reads the bands and every upgrade with its class, needs, repeats and price', () => {
    expect([pool(rows).length, upgrades(rows).length]).toEqual([MOTORPOOL_COUNT, VEHICLE_UPGRADE_COUNT]);
    expect(rows.every(CATALOG_VALIDATORS.economy)).toBe(true);
    expect(pool(rows)[2]).toEqual({ name: 'Family Motorpool, Moto Rank 6-9', kind: 'motorpool', from: 6, to: 9, vehicles: ['Kite', 'Big Raft'] });
    expect(one('Brass Plate')).toEqual({ name: 'Brass Plate', kind: 'vehicle-upgrade', rank: 3, fits: ['all'], cost: 500, availability: 'expensive', description: '[EXAMPLE] Shiny.' });
    expect([one('Kettle').cost, one('Kettle').repeat, one('Curtains').repeat, one('Bell').repeat, one('Water Cannon').repeat, one('Oil Can').repeat]).toEqual([100, undefined, { max: 2 }, {}, {}, {}]);
    expect([one('Bench').repeat, one('Drawer').repeat]).toEqual([{ except: ['bike', 'jetski'] }, { except: ['gyrocopter'] }]);
    expect([one('Beam').requires, one('Crane').requires, one('Crane').except]).toEqual([undefined, { upgrade: 'Beam' }, ['bike', 'jetski']]);
    expect(one('Carousel')).toMatchObject({ requires: { upgrade: 'Beam' }, repeat: { only: [{ class: 'cabin_cruiser' }, { class: 'groundcar', with: 'Bunk Beds' }] } });
    expect(one('Bunk Beds')).toMatchObject({ fits: ['aerozep', 'av4', 'cabin_cruiser', 'groundcar', 'yacht'], requires: { upgrade: 'Beam', on: ['Barrow', 'Tin Car'] } });
    expect(['Broom', 'Floats', 'Snow Shovel', 'Side Mirror', 'Oil Can'].map((n) => [one(n).fits, one(n).except])).toEqual([[['land', 'sea'], undefined], [['land'], undefined], [['land', 'sea'], ['bike', 'jetski']], [['bike'], undefined], [['groundcar'], undefined]]);
  });

  it.each([
    ['a heading nobody knows', '## ▶ All bikes', '## ▶ All unicycles'],
    ['an except without a list', 'vehiCles Except bikes, Jetskis', 'vehiCles Except'],
    ['a need in other words', 'Requires Beam .', 'Requires: a Beam'],
    ['a need that is no upgrade', 'installed. Requires Beam .', 'installed. Requires Girder .'],
    ['several in other words', 'Multiple upgrades increase the oil', 'There can be multiple upgrades'],
    ['a rank nobody can have', '| 7 | Balloon', '| 11 | Balloon'],
    ['a name twice', 'Balloon', 'Floats'],
    ['no price sentence', 'on the open market', 'on a market'],
    ['a price category nobody knows', 'at Premium for', 'at Dear for'],
  ])('%s: no upgrade at all, the bands stay', (_what, from, to) => {
    const now = swap(from, to);
    expect([upgrades(now).length, pool(now).length]).toEqual([0, MOTORPOOL_COUNT]);
  });

  it.each([['a gap between the bands', '| 4 to 5 |', '| 5 to 5 |'], ['an end below 10', '| 10 to 10 |', '| 10 to 9 |'], ['a band without vehicles', 'Raft |', ', |']])('%s: no band at all', (_what, from, to) => {
    expect([pool(read(POOL.map((l) => l.replace(from, to)))).length, pool(read(POOL)).length]).toEqual([0, MOTORPOOL_COUNT]);
  });

  it('stays quick over hostile text', () => {
    const long = 'Requires a '.repeat(150) + 'Multiple upgrades can only be installed on '.repeat(3);
    const start = Date.now();
    read([PRICE_LINE, UPGRADES[0][0], ...UPGRADES[0][1].slice(0, 2), ...Array.from({ length: 29 }, (_, i) => `| 1 | N${i} : ${long.slice(0, 1900)} |`)]);
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('many upgrades of one rank keep their own precedence key', () => {
    expect(new Set(rows.map((r) => precedenceKey('economy', r))).size).toBe(rows.length);
  });

  it('the guard refuses what no upgrade has', () => {
    const ok = one('Beam');
    for (const wrong of [{ fits: [] }, { fits: ['submarine'] }, { rank: 0 }, { repeat: { max: 1 } }, { repeat: { max: 2, except: ['bike'] } }, { requires: { upgrade: '' } }, { requires: { upgrade: 'x', why: 1 } }, { availability: 'free' }, { cost: 0 }, { description: 'x'.repeat(1101) }, { on_vehicle: 'x' }]) {
      expect(CATALOG_VALIDATORS.economy({ ...ok, ...wrong }), JSON.stringify(wrong)).toBe(false);
    }
  });

  it('UPGRADE_VERSION 41 reads the economy tables of the Core Rulebook again', () => {
    const meta = { lifepath: {}, 'situational-modifiers': {}, 'role-templates': {}, 'net-architecture': {}, 'item-repair': {}, 'medical-services': {}, 'range-table': {}, 'special-moves': {}, economy: {}, hazards: {}, 'npc-stat-blocks': {}, encounters: {}, 'role-abilities': {}, upgrade_version: 40 };
    for (const kind of ['motorpool', 'vehicle-upgrade']) {
      const economy = SYN_ECONOMY.filter((r) => r.kind !== kind);
      expect([upgradeCategories({ economy, extraction_metadata: meta }, 41, 'cyberpunk-red'), upgradeCategories({ economy, extraction_metadata: meta }, 41, 'example-supplement')]).toEqual([['economy'], []]);
    }
    expect(upgradeCategories({ economy: SYN_ECONOMY, extraction_metadata: meta }, 41, 'cyberpunk-red')).toEqual([]);
  });
});
