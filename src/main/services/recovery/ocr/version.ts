// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 1, A3, A6, A8): the OCR engine key. Bump `OCR_VERSION` when the
// render (DPI, max side), the pre-filter, the self-check thresholds or the page segmentation mode change: the key
// changes, so startup Phase O re-runs OCR for every book. It is never a recovery rebuild (`RECOVERY_VERSION`).
// A bump of a pinned package (`tesseract.js`, `tesseract.js-core`, `@tesseract.js-data/eng`) changes the key too
// (#437: the core holds the WASM engine); `sweepOrphanOcr` deletes the rows of any other key.

/** Render, pre-filter and self-check algorithm version. */
export const OCR_VERSION = 1;
/** `tesseract.js` package version (exact pin in package.json; a test compares them). */
export const OCR_ENGINE_VERSION = '7.0.0';
/** `tesseract.js-core` (the WASM engine) package version (exact pin in package.json; a test compares them, #437). */
export const OCR_CORE_VERSION = '7.0.0';
/** `@tesseract.js-data/eng` package version (exact pin in package.json; a test compares them). */
export const OCR_DATA_VERSION = '1.0.0';
/** The traineddata directory inside the data package (LSTM-only, integer "best" model). */
export const OCR_MODEL_DIR = '4.0.0_best_int';
/** OCR engine mode: LSTM only. */
export const OCR_OEM = 1;
/** Page segmentation mode: one uniform block of text. */
export const OCR_PSM = 6;

export interface OcrEngineKeyParts {
  engine: string;
  core: string;
  data: string;
  model: string;
  oem: number;
  psm: number;
  ocrVersion: number;
}

/** `tesseract.js@<engine>;core@<core>;eng@<data>/<model>;oem<oem>;psm<psm>;ocr<ocrVersion>`. */
export function ocrEngineKey(p: OcrEngineKeyParts): string {
  return `tesseract.js@${p.engine};core@${p.core};eng@${p.data}/${p.model};oem${p.oem};psm${p.psm};ocr${p.ocrVersion}`;
}

/** The current engine key: every cached result and region mapping is keyed by it. */
export const OCR_ENGINE_KEY = ocrEngineKey({
  engine: OCR_ENGINE_VERSION,
  core: OCR_CORE_VERSION,
  data: OCR_DATA_VERSION,
  model: OCR_MODEL_DIR,
  oem: OCR_OEM,
  psm: OCR_PSM,
  ocrVersion: OCR_VERSION,
});
