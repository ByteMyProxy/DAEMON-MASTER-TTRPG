// Where a test's book lies: the markdown the extractor reads and the catalog file it writes, both inside the test's own data directory.
import path from 'path';
import { confinedPath } from '../sourcebooks/dirs.js';
import { getDataDir } from '../../utils/dataDir.js';

export function bookFiles(slug: string): { staging: string; output: string } {
  const expansions = path.resolve(getDataDir(), 'expansions');
  return { staging: confinedPath(expansions, `staging/${slug}.md`), output: confinedPath(expansions, `${slug}.json`) };
}
