// #254 Phase 1 (plan .omc/02_plans/resolved/issue-254.md): isImportActive =
//   gds === 'extracting' || (stage present && enabled !== false && gds !== 'error' && !(status === 'ready' && isGameDataFinished(gds)))
// Expected values are hand-derived from the plan's Testing Strategy.
import { describe, it, expect } from 'vitest';
import { isImportActive } from './rag.js';

describe('isImportActive (#254)', () => {
  it('ready + pending, no stage (dev core-rulebook RAG-only row) is not active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'pending' })).toBe(false);
  });
  it('ready + pending with stage queued is active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'pending', stage: 'queued' })).toBe(true);
  });
  it('chunking + pending with no stage (crash-stranded) is not active', () => {
    expect(isImportActive({ status: 'chunking', game_data_status: 'pending' })).toBe(false);
  });
  it('chunking + pending with stage active is active', () => {
    expect(isImportActive({ status: 'chunking', game_data_status: 'pending', stage: 'active' })).toBe(true);
  });
  it('ready + extracting with no stage (startup Phase B/C or Re-extract, no ingest claim) is active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'extracting' })).toBe(true);
  });
  it('ready + extraction_complete and error + error are not active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'extraction_complete' })).toBe(false);
    expect(isImportActive({ status: 'error', game_data_status: 'error' })).toBe(false);
  });
  it('B4: ready + extraction_complete with stage active (re-index / LLM-assist claim) is not active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'extraction_complete', stage: 'active' })).toBe(false);
  });
  it('B4: ready + no_game_data with stage active and ready + error with stage active are not active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'no_game_data', stage: 'active' })).toBe(false);
    expect(isImportActive({ status: 'ready', game_data_status: 'error', stage: 'active' })).toBe(false);
  });
  it('disabled-book rebuild: ready + pending, stage active, enabled false is not active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'pending', stage: 'active', enabled: false })).toBe(false);
  });
  it('new import between vectorize and staging: ready + pending, stage active, enabled true is active', () => {
    expect(isImportActive({ status: 'ready', game_data_status: 'pending', stage: 'active', enabled: true })).toBe(true);
  });
});
