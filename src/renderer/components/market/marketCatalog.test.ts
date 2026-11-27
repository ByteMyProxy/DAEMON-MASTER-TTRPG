// #254 Phase 4. Pure mapping from the shared snapshot (real GameDataLoader, hydrated with setCatalogSnapshot).
// Expected values are hand-derived from the plan: purchasable rows with finite cost > 0, one entry per category+name.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const W = { name: 'Test Pistol', type: 'ranged', damage: '2d6', rof: 2, magazine: 12, cost: 50, skill: 'Handgun', concealable: true, availability: 'costly' };
const TPL_ARMOR = { name: '[EXAMPLE] Sample Jacket', covers: ['body'], sp: 7, penalty: 0, cost: 100, availability: 'cheap', source: 'template' };

async function load(categories: Record<string, unknown>) {
  vi.resetModules();
  const loader = await import('@shared/data/GameDataLoader');
  const market = await import('./marketCatalog');
  const { catalogAvailability } = await import('@/components/catalog/catalogAvailability');
  loader.setCatalogSnapshot(categories);
  const entries = market.buildCatalogEntries(market.snapshotCategories());
  return { entries, availability: catalogAvailability('ready', 'v1', entries) };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('market catalog from the shared snapshot (#254)', () => {
  it('only 1 template armor (cost 100) -> 1 entry, availability examples', async () => {
    const { entries, availability } = await load({ armor: [TPL_ARMOR] });
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe('[EXAMPLE] Sample Jacket');
    expect(availability).toBe('examples');
  });
  it('empty snapshot -> 0 entries, availability empty', async () => {
    const { entries, availability } = await load({});
    expect(entries).toHaveLength(0);
    expect(availability).toBe('empty');
  });
  it('weapon with cost 0 is excluded', async () => {
    const { entries, availability } = await load({ weapons: [{ ...W, cost: 0 }] });
    expect(entries).toHaveLength(0);
    expect(availability).toBe('empty');
  });
  it('same name in two sources -> one entry', async () => {
    const { entries, availability } = await load({ weapons: [{ ...W, source: 'cyberpunk-red' }, { ...W, source: 'hot-pursuit' }] });
    expect(entries).toHaveLength(1);
    expect(availability).toBe('ready');
  });
});
