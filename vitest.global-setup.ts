import fs from 'fs';
import os from 'os';
import path from 'path';

// Point every runtime data path (DB, campaigns, expansions, caches; see src/main/utils/dataDir.ts)
// at a throwaway temp dir so the suite never reads or writes the developer's real ./data.
// globalSetup runs in the main process before the fork workers spawn, and the workers inherit
// this env var.
export default function setup(): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-master-test-data-'));
  process.env.DATA_DIR = dir;
  return () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
}
