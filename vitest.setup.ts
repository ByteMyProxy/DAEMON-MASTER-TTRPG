import fs from 'fs';
import os from 'os';
import path from 'path';

// Runs inside each test file's worker before the file's imports are evaluated, so module-level
// getDataDir() captures (server.ts DatabaseService, campaigns/expansions dirs, ...) see this
// per-file directory. Every file therefore gets its own SQLite database (#262).
const ROOT_PREFIX = 'daemon-master-test-data-';
const FILE_PREFIX = 'daemon-master-test-file-';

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

afterAll(() => {
  // Only ever remove the directory created above, after re-checking where it resolves.
  const real = fs.realpathSync(dir);
  if (!real.startsWith(realRoot + path.sep) || !path.basename(real).startsWith(FILE_PREFIX)) {
    throw new Error(`Refusing to remove unexpected directory: ${real}`);
  }
  fs.rmSync(real, { recursive: true, force: true });
});
