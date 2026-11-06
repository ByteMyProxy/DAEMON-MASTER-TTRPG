import fs from 'fs';
import os from 'os';
import path from 'path';

// Point every runtime data path (DB, campaigns, expansions, caches; see src/main/utils/dataDir.ts)
// at a throwaway temp dir so the suite never reads or writes the developer's real ./data.
// globalSetup runs in the main process before the fork workers spawn, and the workers inherit
// these env vars. vitest.setup.ts then gives each test file its own sub-directory of this root
// (DAEMON_TEST_ROOT) so files never share a SQLite database (#262).
export default function setup(): () => void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-master-test-data-'));
  process.env.DATA_DIR = dir;
  process.env.DAEMON_TEST_ROOT = dir;
  return () => {
    fs.rmSync(dir, { recursive: true, force: true });
  };
}
