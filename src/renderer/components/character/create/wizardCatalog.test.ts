// #251 Phase 1. Expected values come from .omc/02_plans/resolved/issue-251.md (Testing Strategy).
import { afterEach } from 'vitest';
import { setCatalogSnapshot } from '@shared/data/GameDataLoader';
import { catalogAvailability, readWizardCatalog } from './wizardCatalog';

// Passes CATALOG_VALIDATORS.weapons (type/damage/rof/cost/availability required)
const GHOST = { name: 'Ghost Gun', type: 'ranged', damage: '2d6', rof: 2, cost: 100, availability: 'costly' };

afterEach(() => {
  setCatalogSnapshot({});
});

describe('catalogAvailability', () => {
  it('never-loaded store: idle and loading => loading, error => error', () => {
    expect(catalogAvailability('idle', null, [])).toBe('loading');
    expect(catalogAvailability('loading', null, [])).toBe('loading');
    expect(catalogAvailability('error', null, [])).toBe('error');
  });
  it('loaded store: no items => empty', () => {
    expect(catalogAvailability('ready', '1-0', [])).toBe('empty');
  });
  it('loaded store: only template items => examples', () => {
    expect(catalogAvailability('ready', '1-0', [{ source: 'template' }])).toBe('examples');
  });
  it('loaded store: any real item => ready', () => {
    expect(catalogAvailability('ready', '1-0', [{ source: 'template' }, {}])).toBe('ready');
  });
  it('a failed refresh after a good load keeps the last snapshot => ready', () => {
    expect(catalogAvailability('error', '1-0', [{}])).toBe('ready');
  });
});

describe('readWizardCatalog', () => {
  it('returns the hydrated snapshot categories', () => {
    setCatalogSnapshot({ weapons: [GHOST] });
    const catalog = readWizardCatalog();
    expect(catalog.weapons).toHaveLength(1);
    expect(catalog.weapons[0].name).toBe('Ghost Gun');
    expect(catalog.armor).toHaveLength(0);
  });

  it('carries the hydrated lifepath rows and an empty lifepath list before hydration (#260)', () => {
    expect(readWizardCatalog().lifepath).toEqual([]);
    const row = { table: 'personality', table_label: 'Personality', die: 10, roll_min: 1, roll_max: 1, result: 'Synthetic' };
    setCatalogSnapshot({ lifepath: [row, { ...row, roll_min: 0 }] });
    expect(readWizardCatalog().lifepath).toEqual([row]);
  });
});
