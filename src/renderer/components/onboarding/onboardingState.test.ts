// #254 Phase 3. Pure helper. Expected values are hand-derived from the plan's computeOnboarding rules (1-7) and fixed texts.
// computeOnboarding({ signal, sourcebooks, pollingIds, catalogStatus }); core row = source_name 'cyberpunk-red'.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  MAX_CATEGORIES, applyDismissal, computeOnboarding, onboardingText, readDismissed, writeDismissed,
  type OnboardingKind, type OnboardingState,
} from './onboardingState';
import type { UploadedSourcebook } from '@/state/sourcebookStore';
import type { CoreRulebookStatus } from '@shared/types/rag';
import { CATALOG_CATEGORIES } from '@shared/types/gamedata';

const sb = (over: Partial<UploadedSourcebook> = {}): UploadedSourcebook => ({
  id: 'core-1', source_name: 'cyberpunk-red', status: 'ready', game_data_status: 'extraction_complete', enabled: true,
  error_message: null, uploaded_at: '2026-11-27T00:00:00.000Z', extraction_categories_done: null,
  extraction_categories_total: null, ...over,
});
const supplement = (over: Partial<UploadedSourcebook> = {}) => sb({ id: 'sup-1', source_name: 'hot-pursuit', ...over });

function compute(core: CoreRulebookStatus | null, sourcebooks: UploadedSourcebook[] = [], polled: string[] = [], catalogStatus: 'ready' | 'error' = 'ready') {
  return computeOnboarding({ signal: core === null ? null : { core_rulebook: core }, sourcebooks, pollingIds: new Set(polled), catalogStatus });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('computeOnboarding (#254)', () => {
  it('signal null -> hidden', () => {
    expect(compute(null).kind).toBe('hidden');
  });
  it('loaded -> hidden even with an active supplement row', () => {
    expect(compute('loaded', [supplement({ game_data_status: 'extracting' })]).kind).toBe('hidden');
  });
  it('not_imported + core row stage queued -> importing_core, step queued', () => {
    expect(compute('not_imported', [sb({ status: 'uploaded', game_data_status: 'pending', stage: 'queued' })])).toEqual({ kind: 'importing_core', step: 'queued' });
  });
  it('core row ready/extracting 3 of 11 -> step extracting with counts', () => {
    expect(compute('not_imported', [sb({ game_data_status: 'extracting', extraction_categories_done: 3, extraction_categories_total: 11 })]))
      .toEqual({ kind: 'importing_core', step: 'extracting', done: 3, total: 11 });
  });
  it('core row extracting 13 of 12 -> no counts', () => {
    const s = compute('not_imported', [sb({ game_data_status: 'extracting', extraction_categories_done: 13, extraction_categories_total: 12 })]);
    expect(s.step).toBe('extracting');
    expect(s.done).toBeUndefined();
    expect(s.total).toBeUndefined();
  });
  it('no_items -> core_no_items', () => {
    expect(compute('no_items').kind).toBe('core_no_items');
  });
  it('not_imported + supplement active -> needs_core', () => {
    expect(compute('not_imported', [supplement({ game_data_status: 'extracting' })]).kind).toBe('needs_core');
  });
  it('catalog status error -> hidden', () => {
    expect(compute('not_imported', [], [], 'error').kind).toBe('hidden');
  });

  it('B3: optimistic core row {uploaded, pending, enabled:false} in pollingIds -> importing_core, step converting', () => {
    expect(compute('not_imported', [sb({ status: 'uploaded', game_data_status: 'pending', enabled: false })], ['core-1']))
      .toEqual({ kind: 'importing_core', step: 'converting' });
  });
  it('B3: same optimistic row NOT in pollingIds -> needs_core (core_disabled requires status ready)', () => {
    expect(compute('not_imported', [sb({ status: 'uploaded', game_data_status: 'pending', enabled: false })]).kind).toBe('needs_core');
  });
  it('B3: core row {ready, extraction_complete, enabled:false} + not_imported -> core_disabled', () => {
    expect(compute('not_imported', [sb({ enabled: false })]).kind).toBe('core_disabled');
  });
  it('B4: core row {ready, extraction_complete, stage active} + no_items -> core_no_items', () => {
    expect(compute('no_items', [sb({ stage: 'active' })]).kind).toBe('core_no_items');
  });
  it('B4: core row {ready, pending, stage active, enabled:false} + not_imported -> core_disabled', () => {
    expect(compute('not_imported', [sb({ game_data_status: 'pending', stage: 'active', enabled: false })]).kind).toBe('core_disabled');
  });
  it('B2: core row {ready, error, enabled:true} + not_imported -> core_error', () => {
    expect(compute('not_imported', [sb({ game_data_status: 'error' })]).kind).toBe('core_error');
  });
});

describe('onboardingText and dismissal (#254)', () => {
  const kinds: OnboardingState[] = [
    { kind: 'needs_core' }, { kind: 'core_disabled' }, { kind: 'core_error' }, { kind: 'core_no_items' },
    { kind: 'importing_core', step: 'queued' }, { kind: 'importing_core', step: 'extracting', done: 3, total: 11 },
    { kind: 'importing_core', step: 'staged' }, { kind: 'importing_core', step: 'converting' }, { kind: 'importing_core', step: 'indexing' },
  ];

  it('texts are fixed; needs_core mentions an hour or more, legally obtained, unlock when you import', () => {
    for (const k of kinds) {
      const t = onboardingText(k)!;
      const all = `${t.title} ${t.body} ${t.step ?? ''}`;
      expect(all).not.toContain('{');
      expect(all).not.toContain('$');
    }
    const body = onboardingText({ kind: 'needs_core' })!.body;
    expect(body).toContain('an hour or more');
    expect(body).toContain('legally obtained');
    expect(body).toContain('unlock when you import');
    expect(onboardingText({ kind: 'hidden' })).toBeNull();
  });
  it('importing_core steps use the fixed vocabulary', () => {
    expect(onboardingText({ kind: 'importing_core', step: 'extracting', done: 3, total: 11 })!.step).toBe('Extracting the catalog: 3 of 11 categories');
    expect(onboardingText({ kind: 'importing_core', step: 'extracting' })!.step).toBe('Extracting the catalog');
    expect(onboardingText({ kind: 'importing_core', step: 'staged' })!.step).toBe('Waiting for catalog extraction');
    expect(onboardingText({ kind: 'importing_core', step: 'queued' })!.step).toBe('Waiting for an import slot');
    expect(onboardingText({ kind: 'importing_core', step: 'converting' })!.step).toBe('Converting the PDF');
    expect(onboardingText({ kind: 'importing_core', step: 'indexing' })!.step).toBe('Indexing the text for the GM');
  });
  it('core_disabled names Enable; core_error and core_no_items name Re-extract', () => {
    expect(onboardingText({ kind: 'core_disabled' })!.body).toContain('Enable');
    expect(onboardingText({ kind: 'core_error' })!.body).toContain('Re-extract');
    expect(onboardingText({ kind: 'core_no_items' })!.body).toContain('Re-extract');
  });
  it('throwing localStorage -> read null (not dismissed), write does not throw', () => {
    const boom = () => { throw new Error('blocked'); };
    vi.stubGlobal('localStorage', { getItem: boom, setItem: boom });
    expect(readDismissed()).toBeNull();
    expect(applyDismissal({ kind: 'needs_core' }, readDismissed()).kind).toBe('needs_core');
    expect(() => writeDismissed('needs_core')).not.toThrow();
  });
  it('dismissed needs_core hides needs_core only', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } });
    writeDismissed('needs_core');
    const dismissed = readDismissed();
    expect(applyDismissal({ kind: 'needs_core' }, dismissed).kind).toBe('hidden');
    expect(applyDismissal({ kind: 'core_no_items' }, dismissed).kind).toBe('core_no_items');
  });
  it('importing_core ignores dismissal', () => {
    const s: OnboardingState = { kind: 'importing_core', step: 'queued' };
    expect(applyDismissal(s, 'importing_core' as OnboardingKind)).toEqual(s);
  });
});

describe('MAX_CATEGORIES (#260)', () => {
  it('equals the catalog category count, so a 12-category import keeps its step counts', () => {
    expect(MAX_CATEGORIES).toBe(CATALOG_CATEGORIES.length);
    expect(compute('not_imported', [sb({ game_data_status: 'extracting', extraction_categories_done: 12, extraction_categories_total: 12 })]))
      .toEqual({ kind: 'importing_core', step: 'extracting', done: 12, total: 12 });
  });
});

// #415: an LLM outage ends a Core import extraction_failed (no catalog file); the panel shows core_error with the CLI advice.
describe('computeOnboarding: extraction_failed Core (#415)', () => {
  it('extraction_failed Core + not_imported -> core_error', () => {
    expect(compute('not_imported', [sb({ game_data_status: 'extraction_failed' })]).kind).toBe('core_error');
  });
  it('extraction_failed Core + no_items -> core_error (core_error precedes core_no_items)', () => {
    expect(compute('no_items', [sb({ game_data_status: 'extraction_failed' })]).kind).toBe('core_error');
  });
  it('the core_error text names the CLI login and the retry at the next server start', () => {
    const body = onboardingText({ kind: 'core_error' })!.body;
    expect(body).toContain('Claude CLI is not logged in');
    expect(body).toContain('retried at the next server start');
  });
});
