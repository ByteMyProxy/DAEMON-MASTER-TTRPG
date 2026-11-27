import type { UploadedSourcebook } from '@/state/sourcebookStore';

export interface CardFlags {
  /** ExtractionReviewCard (finished, failed, or a catalog-extraction error on an indexed book). */
  showReviewCard: boolean;
  /** Enable/Disable: a finished non-baseline book, or a disabled indexed Core Rulebook (Enable only). */
  showEnableDisable: boolean;
  /** Standalone Delete (the review card has its own). */
  showDelete: boolean;
  /** "Import Error" block; never next to the review card (T1-A9). */
  showImportError: boolean;
}

/** #254 (B1, B2, T1-A9): which actions a Sourcebooks card shows. Pure. */
export function cardFlags(isBaseline: boolean, uploaded: UploadedSourcebook | undefined): CardFlags {
  if (!uploaded) return { showReviewCard: false, showEnableDisable: false, showDelete: false, showImportError: false };
  const gds = uploaded.game_data_status;
  const indexed = uploaded.status === 'ready';
  // A text-only book (no_game_data) is ready too: its rules text is searchable, it just has no catalog items (#285)
  const isReady = indexed && (gds === 'extraction_complete' || gds === 'no_game_data');
  const isExtractionFailed = indexed && gds === 'extraction_failed';
  const isGameDataError = indexed && gds === 'error';
  const showEnableDisable = (!isBaseline && isReady) || (isBaseline && !uploaded.enabled && indexed);
  return {
    showReviewCard: isReady || isExtractionFailed || isGameDataError,
    showEnableDisable,
    showDelete: !isBaseline && !showEnableDisable && !isExtractionFailed && !isGameDataError,
    showImportError: (uploaded.status === 'error' || gds === 'error') && !isReady && !isGameDataError,
  };
}

/** Re-extract is offered for any finished or errored extraction (the server CAS accepts any non-extracting row). */
export function canReExtract(gds: string | null | undefined): boolean {
  return gds === 'extraction_failed' || gds === 'no_game_data' || gds === 'extraction_complete' || gds === 'error';
}
