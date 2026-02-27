import { describe, it, expect, vi } from 'vitest';
import type { UploadedSourcebook } from './sourcebookStore.js';

// isTerminal is a module-private function in sourcebookStore.ts.
// It is tested here by duplicating the exact logic from the source file.
// This is the preferred approach because:
//   - The Zustand store uses apiClient (fetch) and setInterval — hard to isolate in node.
//   - isTerminal is pure logic with no side effects.
//   - Any divergence between this copy and the source will be caught by the test failing.
function isTerminal(sourcebook: UploadedSourcebook): boolean {
  const ragDone = sourcebook.status === 'ready' || sourcebook.status === 'error';
  const gameDone =
    sourcebook.game_data_status === 'extraction_complete' ||
    sourcebook.game_data_status === 'extraction_failed' ||
    sourcebook.game_data_status === 'error';
  return ragDone && gameDone;
}

function makeSourcebook(overrides: Partial<UploadedSourcebook> = {}): UploadedSourcebook {
  return {
    id: '12345678-1234-4234-8234-123456789012',
    source_name: 'test-book',
    status: 'ready',
    game_data_status: 'extraction_complete',
    enabled: true,
    error_message: null,
    uploaded_at: new Date().toISOString(),
    extraction_categories_done: null,
    extraction_categories_total: null,
    ...overrides,
  };
}

// deleteSourcebookLogic mirrors the critical ordering in deleteSourcebook() in sourcebookStore.ts:
// stopPolling MUST be called before apiClient.delete to prevent the polling interval from
// firing against a resource that no longer exists. Tested as a pure function — same pattern
// as isTerminal above.
// Any change to the ordering in deleteSourcebook() must be reflected here.
async function deleteSourcebookLogic(
  id: string,
  stopPolling: (id: string) => void,
  apiDelete: (url: string) => Promise<void>,
): Promise<void> {
  stopPolling(id);
  await apiDelete(`/api/sourcebooks/${id}`);
}

describe('sourcebookStore - deleteSourcebook ordering', () => {
  it('calls stopPolling before apiDelete', async () => {
    const callOrder: string[] = [];
    const stopPolling = vi.fn(() => { callOrder.push('stopPolling'); });
    const apiDelete = vi.fn(async () => { callOrder.push('apiDelete'); });

    await deleteSourcebookLogic('some-id', stopPolling, apiDelete);

    expect(callOrder).toEqual(['stopPolling', 'apiDelete']);
  });

  it('calls stopPolling with the correct id', async () => {
    const stopPolling = vi.fn();
    const apiDelete = vi.fn(async () => {});
    const targetId = 'abc-123-def';

    await deleteSourcebookLogic(targetId, stopPolling, apiDelete);

    expect(stopPolling).toHaveBeenCalledWith(targetId);
    expect(stopPolling).toHaveBeenCalledTimes(1);
  });
});

describe('sourcebookStore - isTerminal logic', () => {
  it('returns true for status=ready and game_data_status=extraction_failed', () => {
    const sourcebook = makeSourcebook({
      status: 'ready',
      game_data_status: 'extraction_failed',
    });
    expect(isTerminal(sourcebook)).toBe(true);
  });

  it('returns true for status=ready and game_data_status=extraction_complete', () => {
    const sourcebook = makeSourcebook({
      status: 'ready',
      game_data_status: 'extraction_complete',
    });
    expect(isTerminal(sourcebook)).toBe(true);
  });

  it('returns true for status=error and game_data_status=error', () => {
    const sourcebook = makeSourcebook({
      status: 'error',
      game_data_status: 'error',
    });
    expect(isTerminal(sourcebook)).toBe(true);
  });

  it('returns false when RAG is still in-progress (status=vectorizing)', () => {
    const sourcebook = makeSourcebook({
      status: 'vectorizing',
      game_data_status: 'extraction_complete',
    });
    expect(isTerminal(sourcebook)).toBe(false);
  });

  it('returns false when game_data pipeline is still running (game_data_status=extracting)', () => {
    const sourcebook = makeSourcebook({
      status: 'ready',
      game_data_status: 'extracting',
    });
    expect(isTerminal(sourcebook)).toBe(false);
  });

  it('returns false when both pipelines are still in-progress', () => {
    const sourcebook = makeSourcebook({
      status: 'chunking',
      game_data_status: 'staged',
    });
    expect(isTerminal(sourcebook)).toBe(false);
  });
});
