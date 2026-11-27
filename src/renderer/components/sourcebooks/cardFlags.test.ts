// #254 Phase 3. Pure flags for SourcebookLibrary/ExtractionReviewCard (B1, B2, T1-A9). Expected values from the plan.
import { describe, it, expect } from 'vitest';
import { cardFlags, canReExtract } from './cardFlags';
import type { UploadedSourcebook } from '@/state/sourcebookStore';

const sb = (over: Partial<UploadedSourcebook> = {}): UploadedSourcebook => ({
  id: 'id-1', source_name: 'cyberpunk-red', status: 'ready', game_data_status: 'extraction_complete', enabled: true,
  error_message: null, uploaded_at: '2026-11-27T00:00:00.000Z', extraction_categories_done: null,
  extraction_categories_total: null, ...over,
});

describe('cardFlags / canReExtract (#254 B1, B2)', () => {
  it('baseline {ready, extraction_complete, enabled:false} -> showEnableDisable', () => {
    expect(cardFlags(true, sb({ enabled: false })).showEnableDisable).toBe(true);
  });
  it('baseline enabled -> no Enable/Disable', () => {
    expect(cardFlags(true, sb()).showEnableDisable).toBe(false);
  });
  it('baseline {uploaded, pending, enabled:false} -> no Enable/Disable', () => {
    expect(cardFlags(true, sb({ status: 'uploaded', game_data_status: 'pending', enabled: false })).showEnableDisable).toBe(false);
  });
  it('non-baseline {ready, error} -> review card shown, standalone delete hidden', () => {
    const f = cardFlags(false, sb({ source_name: 'hot-pursuit', game_data_status: 'error' }));
    expect(f.showReviewCard).toBe(true);
    expect(f.showDelete).toBe(false);
  });
  it('T1-A9: {ready, error} shows the review card and not the Import Error block; {error, error} shows Import Error', () => {
    const readyError = cardFlags(false, sb({ source_name: 'hot-pursuit', game_data_status: 'error', error_message: 'raw' }));
    expect(readyError.showReviewCard).toBe(true);
    expect(readyError.showImportError).toBe(false);
    const failed = cardFlags(false, sb({ source_name: 'hot-pursuit', status: 'error', game_data_status: 'error' }));
    expect(failed.showReviewCard).toBe(false);
    expect(failed.showImportError).toBe(true);
    expect(failed.showDelete).toBe(true);
  });
  it('canReExtract: error true, extracting false, pending false', () => {
    expect(canReExtract('error')).toBe(true);
    expect(canReExtract('extracting')).toBe(false);
    expect(canReExtract('pending')).toBe(false);
  });
});
