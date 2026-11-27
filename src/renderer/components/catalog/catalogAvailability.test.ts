// Issue #252 Phase 2.
import { afterEach, describe, it, expect } from 'vitest';
import { setCatalogSnapshot, getBlackICE } from '@shared/data/GameDataLoader';
import { catalogIceStatsComplete } from '@shared/data/iceStats';
import { catalogAvailability, withoutTemplates } from './catalogAvailability';
import { catalogAvailability as wizardCatalogAvailability } from '@/components/character/create/wizardCatalog';

// Pass CATALOG_VALIDATORS.programs (combat programs need stats + slot_cost)
const BOOSTER = { name: 'Speedy Gonzalvez', type: 'booster', cost: 100, availability: 'costly', slot_cost: 1, stats: { atk: 0, def: 0, rez: 7 } };
// Kraken (Core Rulebook PDF p.208): PER 6, SPD 2, ATK 8, DEF 4, REZ 30
const KRAKEN = { name: 'Kraken', type: 'black_ice', cost: 1000, availability: 'luxury', slot_cost: 2, stats: { per: 6, spd: 2, atk: 8, def: 4, rez: 30 } };
const KRAKEN_NO_PER_SPD = { ...KRAKEN, stats: { atk: 8, def: 4, rez: 30 } };

afterEach(() => {
  setCatalogSnapshot({});
});

describe('catalogAvailability over Black ICE (moved module)', () => {
  it("setCatalogSnapshot({programs:[one validator-passing booster]}) => catalogAvailability('ready','1-0', getBlackICE())", () => {
    setCatalogSnapshot({ programs: [BOOSTER] });
    expect(catalogAvailability('ready', '1-0', getBlackICE())).toBe('empty');
  });
  it("snapshot with one validator-passing black_ice row (source not 'template')", () => {
    setCatalogSnapshot({ programs: [KRAKEN] });
    expect(getBlackICE()).toHaveLength(1);
    expect(catalogAvailability('ready', '1-0', getBlackICE())).toBe('ready');
  });
  it('snapshotVersion null', () => {
    expect(catalogAvailability('error', null, [])).toBe('error');
    expect(catalogAvailability('loading', null, [])).toBe('loading');
  });
  it('wizardCatalog.catalogAvailability === catalog/catalogAvailability.catalogAvailability', () => {
    expect(wizardCatalogAvailability).toBe(catalogAvailability);
  });
});

describe('Black ICE notice availability (usable rows only)', () => {
  it("snapshot with one black_ice row whose stats lack per/spd => catalogAvailability('ready','1-0', getBlackICE().filter(r => catalogIceStatsComplete(r.stats)))", () => {
    setCatalogSnapshot({ programs: [KRAKEN_NO_PER_SPD] });
    expect(getBlackICE()).toHaveLength(1);
    expect(catalogAvailability('ready', '1-0', getBlackICE().filter(r => catalogIceStatsComplete(r.stats)))).toBe('empty');
  });
});

describe('withoutTemplates', () => {
  it("[{name:'A', source:'template'}, {name:'B'}]", () => {
    expect(withoutTemplates([{ name: 'A', source: 'template' }, { name: 'B' }])).toEqual([{ name: 'B' }]);
  });
  it('[] and non-template sources', () => {
    expect(withoutTemplates([])).toEqual([]);
    expect(withoutTemplates([{ name: 'C', source: 'core' }])).toEqual([{ name: 'C', source: 'core' }]);
  });
});
