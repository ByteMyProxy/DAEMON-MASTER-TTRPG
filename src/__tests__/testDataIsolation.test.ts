import fs from 'fs';
import path from 'path';
import { getDataDir } from '../main/utils/dataDir.js';

// #262: each test file gets its own DATA_DIR (and so its own SQLite file), created by vitest.setup.ts
// inside the run-wide temp dir from vitest.global-setup.ts.
describe('per-file test data dir', () => {
  it('uses a per-file directory that exists', () => {
    const dir = getDataDir();
    expect(path.basename(dir).startsWith('daemon-master-test-file-')).toBe(true);
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('lives inside the run-wide temp dir', () => {
    const parent = path.basename(path.dirname(getDataDir()));
    expect(parent.startsWith('daemon-master-test-data-')).toBe(true);
  });
});
