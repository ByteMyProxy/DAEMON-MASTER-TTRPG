// #473 Phase 1: an unpriced key never resolves to a catalog row.
import fs from 'fs';
import path from 'path';
import { GameDataService } from '../../main/services/GameDataService.js';
import { getDataDir } from '../../main/utils/dataDir.js';
import { writeSyntheticCore, SYN_GEAR } from './__fixtures__/syntheticCatalog.js';
import { UNPRICED_PREFIX, unpricedKey, isUnpricedKey } from './unpricedKey.js';

describe('unpricedKey (#473)', () => {
  let dir: string;
  let gds: GameDataService;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(getDataDir(), 'unpriced-'));
    writeSyntheticCore(dir);
    gds = new GameDataService(undefined, { expansionsDir: dir });
    gds.init();
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('builds unpriced:<category>:<name>', () => {
    expect(unpricedKey('gear', 'x')).toBe('unpriced:gear:x');
    expect(UNPRICED_PREFIX).toBe('unpriced:');
  });

  it('getItemByKey never resolves an unpriced key, even for a catalog name', () => {
    expect(gds.getItemByKey(`gear:${SYN_GEAR.name}`)).toBeDefined();
    expect(gds.getItemByKey(unpricedKey('gear', 'x'))).toBeUndefined();
    expect(gds.getItemByKey(unpricedKey('gear', SYN_GEAR.name))).toBeUndefined();
  });

  it('isUnpricedKey', () => {
    expect(isUnpricedKey(unpricedKey('programs', 'p'))).toBe(true);
    expect(isUnpricedKey('gear:Pocket Lamp')).toBe(false);
    expect(isUnpricedKey(null)).toBe(false);
  });
});
