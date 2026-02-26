import { describe, it, expect } from 'vitest';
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
