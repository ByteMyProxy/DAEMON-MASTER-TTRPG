// #464 Phase 4 (item 2, A11): extractStaged (import, stale path, enable, swap, every afterRebuild) skips the catalog
// reload when extract() returned `wrote: false` (an outage wrote nothing). A stub resolving `undefined` still reloads.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../rag/gameDataSync.js', () => ({ reloadAndSync: vi.fn().mockResolvedValue(undefined) }));

import { extractStaged } from './importPipeline.js';
import { reloadAndSync } from '../rag/gameDataSync.js';

const ID = '12345678-1234-4234-8234-123456789012';

function services(outcome: unknown) {
  const extract = vi.fn().mockResolvedValue(outcome);
  const svc = {
    ragSearch: { detectExpectedCategories: vi.fn().mockResolvedValue(new Set<string>()) },
    db: { getDatabase: () => ({ prepare: () => ({ get: () => undefined }) }) },
    gameDataExtractor: { extract },
  };
  return { svc, extract };
}

describe('extractStaged reload after extract() (#464)', () => {
  beforeEach(() => { vi.mocked(reloadAndSync).mockClear(); });

  it.each([
    ['an outage that wrote nothing', { wrote: false, outage: true }, 0],
    ['a written file', { wrote: true, outage: false }, 1],
    ['a stub resolving undefined', undefined, 1],
  ] as const)('%s -> reloadAndSync calls as expected', async (_l, outcome, calls) => {
    const { svc, extract } = services(outcome);
    await extractStaged(svc as any, ID, 'synthetic-book', '/staging/synthetic-book.md');
    expect(extract).toHaveBeenCalledOnce();
    expect(reloadAndSync).toHaveBeenCalledTimes(calls);
  });
});
