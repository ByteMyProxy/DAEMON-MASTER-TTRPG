import { describe, it, expect, vi } from 'vitest';

// The terminal-state rule (isTerminal) is covered through the real store in catalogStore.test.ts
// ('sourcebookStore -> catalogStore refresh triggers') and through the shared isGameDataFinished helper
// (src/shared/types/rag.test.ts). A mirrored copy of the rule used to live here; it could not catch drift (#285).

// deleteSourcebookLogic mirrors the critical ordering in deleteSourcebook() in sourcebookStore.ts:
// stopPolling MUST be called before apiClient.delete to prevent the polling interval from
// firing against a resource that no longer exists. Tested as a pure function.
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
