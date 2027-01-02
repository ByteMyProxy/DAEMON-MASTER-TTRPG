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
    // #449: a call of the Claude CLI that was noted only after its test file had ended. A throw here would only be logged.
    for (const name of fs.readdirSync(dir)) {
      const cliDir = path.join(dir, name);
      if (!name.startsWith('daemon-master-test-cli-') || !fs.existsSync(path.join(cliDir, 'calls'))) continue;
      process.exitCode = 1; // first: a file name that cannot be read must not hide the call (#889)
      console.error(`Called the Claude CLI (#449, see vitest.setup.ts): ${fs.readFileSync(path.join(cliDir, 'file'), 'utf8')}`);
    }
    // Vitest ends the workers only after this: until then an aborted run must still find the stand-in of the CLI.
    process.once('exit', () => { fs.rmSync(dir, { recursive: true, force: true }); });
  };
}
