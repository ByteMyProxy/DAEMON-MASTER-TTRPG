import type { UploadedSourcebook } from '@/state/sourcebookStore';

export type StageState = 'pending' | 'in_progress' | 'complete' | 'error';

export interface StageRow {
  label: string;
  state: StageState;
  errorMessage?: string;
}

export function getStages(sourcebook: UploadedSourcebook): StageRow[] {
  const { status, game_data_status, error_message } = sourcebook;

  // Only a real 'error' status is a failure. An unrecognised status (for example a legacy
  // 'processing' placeholder) is treated like 'uploaded' (conversion pending), never as a failure (#107).
  const pastUpload =
    status === 'extracting' || status === 'chunking' || status === 'vectorizing' || status === 'ready';

  // PDF Conversion: done as soon as we're past 'uploaded'
  const pdfState: StageState =
    status === 'error' ? 'error'
    : pastUpload ? 'complete'
    : 'in_progress';

  // RAG Vectorization
  const ragState: StageState =
    status === 'error' ? 'error'
    : status === 'ready' ? 'complete'
    : pastUpload ? 'in_progress'
    : 'pending';

  // Catalog Extraction
  const gameDataState: StageState =
    game_data_status === 'pending' || game_data_status === 'staged' ? 'pending'
    : game_data_status === 'extracting' ? 'in_progress'
    // no_game_data is a clean, neutral outcome (a text-only book): the stage is done, not failed (#285)
    : game_data_status === 'extraction_complete' || game_data_status === 'no_game_data' ? 'complete'
    : 'error';  // covers extraction_failed and error

  return [
    { label: 'PDF Conversion', state: pdfState, errorMessage: pdfState === 'error' ? (error_message ?? 'Conversion failed') : undefined },
    { label: 'RAG Vectorization', state: ragState, errorMessage: ragState === 'error' ? (error_message ?? 'Vectorization failed') : undefined },
    { label: 'Catalog Extraction', state: gameDataState, errorMessage: gameDataState === 'error' ? (error_message ?? (game_data_status === 'extraction_failed' ? 'Catalog Extraction Failed (0 items — check timeout)' : 'Extraction failed')) : undefined },
  ];
}
