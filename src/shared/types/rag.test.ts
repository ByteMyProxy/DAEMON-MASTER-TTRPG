// #285: the shared "game data extraction reached a terminal outcome" rule used by the routes and the renderer.
import { describe, it, expect } from 'vitest';
import { isGameDataFinished } from './rag.js';

describe('isGameDataFinished', () => {
  it('is true for the three terminal outcomes', () => {
    for (const status of ['extraction_complete', 'extraction_failed', 'no_game_data']) {
      expect(isGameDataFinished(status), status).toBe(true);
    }
  });

  it('is false for in-progress states, error, unknown strings and missing values', () => {
    for (const status of ['pending', 'staged', 'extracting', 'error', 'bogus', '']) {
      expect(isGameDataFinished(status), status).toBe(false);
    }
    expect(isGameDataFinished(null)).toBe(false);
    expect(isGameDataFinished(undefined)).toBe(false);
  });
});
