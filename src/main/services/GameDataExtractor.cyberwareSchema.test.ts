// #544 (Core PDF p.111-112): the eight cyberware types and the columns every row has, in the schema and the catalog guard.
import { describe, it, expect } from 'vitest';
import { GameDataExtractor } from './GameDataExtractor.js';
import { CATALOG_VALIDATORS } from '../../shared/data/catalogGuards.js';

const extractor = new GameDataExtractor(null as never, null as never);
const TYPES = ['fashionware', 'neuralware', 'cyberoptics', 'cyberaudio', 'internal', 'external', 'cyberlimbs', 'borgware'];
const WARE = { name: '[EXAMPLE] Ware', type: 'internal', humanity_loss: '1d6', cost: 100, description: 'Invented.', install: 'clinic' };
const both = (item: Record<string, unknown>) => [extractor.validateItem('cyberware', item).valid, CATALOG_VALIDATORS.cyberware(item)];

describe('cyberware rows', () => {
  it.each(TYPES)('%s is a type', (type) => { expect(both({ ...WARE, type })).toEqual([true, true]); });
  it('no other type is', () => { expect(both({ ...WARE, type: 'exotic' })).toEqual([false, false]); });
  it.each(['mall', 'clinic', 'hospital'])('installed at a %s', (install) => { expect(both({ ...WARE, install })).toEqual([true, true]); });
  it.each(['type', 'humanity_loss', 'cost', 'install'])('without %s it is no row', (column) => {
    expect(both(Object.fromEntries(Object.entries(WARE).filter(([k]) => k !== column)))).toEqual([false, false]);
  });
});
