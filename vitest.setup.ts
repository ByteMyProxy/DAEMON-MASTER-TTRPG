import fs from 'fs';
import os from 'os';
import path from 'path';

// Runs inside each test file's worker before the file's imports are evaluated, so module-level
// getDataDir() captures (server.ts DatabaseService, campaigns/expansions dirs, ...) see this
// per-file directory. Every file therefore gets its own SQLite database (#262).
const ROOT_PREFIX = 'daemon-master-test-data-';
const FILE_PREFIX = 'daemon-master-test-file-';
const CLI_PREFIX = 'daemon-master-test-cli-';

const root = process.env.DAEMON_TEST_ROOT;
if (!root) {
  throw new Error('DAEMON_TEST_ROOT is unset: vitest.global-setup.ts did not run');
}
const tmp = fs.realpathSync(os.tmpdir());
const realRoot = fs.realpathSync(root);
if (!realRoot.startsWith(tmp + path.sep) || !path.basename(realRoot).startsWith(ROOT_PREFIX)) {
  throw new Error(`Refusing to use unexpected test root: ${realRoot}`);
}

const dir = fs.mkdtempSync(path.join(realRoot, FILE_PREFIX));
process.env.DATA_DIR = dir;
// #273: the kept-PDF store (`<PDF_DIR>/<sha>.pdf`) is per file too, so tests never touch ./pdfs.
process.env.PDF_DIR = path.join(dir, 'pdfs');
// #257: multer and the converters default to ./temp-uploads (relative to the cwd). Files that mock
// fs/promises.mkdir then depend on that directory already existing, which a fresh clone lacks, and
// every run left files in the checkout. Default it per file and create it; files may still override.
process.env.UPLOAD_TEMP_DIR = path.join(dir, 'temp-uploads');
fs.mkdirSync(process.env.UPLOAD_TEMP_DIR, { recursive: true });

// #449: the default suite makes no LLM calls. Every spawn of the CLI looks `claude` up on PATH, so a stand-in comes first
// there: it notes the call and fails at once, and the test file fails below, also when the code under test swallowed the
// error (the session title, HyDE). A call nobody awaits may be noted after this file has ended: vitest.global-setup.ts looks
// again at the end of the run. A test that replaces PATH leaves the guard. RUN_LIVE_LLM_TESTS=1 lifts it for the whole run.
const cliDir = process.env.RUN_LIVE_LLM_TESTS === '1' ? null : fs.mkdtempSync(path.join(realRoot, CLI_PREFIX));
if (cliDir !== null) {
  fs.writeFileSync(path.join(cliDir, 'file'), expect.getState().testPath ?? 'unknown test file');
  // "401": LLMClient does not retry it, so the test does not wait for the retries either.
  const standIn = path.join(cliDir, 'claude');
  fs.writeFileSync(
    standIn,
    '#!/bin/sh\necho call >> "${0%/*}/calls"\necho "401 the test suite must not call the Claude CLI (#449)" >&2\nexit 1\n',
    { mode: 0o700 },
  );
  fs.accessSync(standIn, fs.constants.X_OK); // PATH lookup skips what it may not run and would find the real CLI
  process.env.PATH = `${cliDir}${path.delimiter}${process.env.PATH ?? ''}`;
}

afterAll(() => {
  // Only ever remove the directory created above, after re-checking where it resolves.
  const real = fs.realpathSync(dir);
  if (!real.startsWith(realRoot + path.sep) || !path.basename(real).startsWith(FILE_PREFIX)) {
    throw new Error(`Refusing to remove unexpected directory: ${real}`);
  }
  fs.rmSync(real, { recursive: true, force: true });
  if (cliDir !== null && fs.existsSync(path.join(cliDir, 'calls'))) {
    throw new Error('This test file called the Claude CLI (#449): mock `complete` and `completeStream` of the LLM client, or the search that asks it');
  }
});
