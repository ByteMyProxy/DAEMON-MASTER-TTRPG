// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2, A4): the noise floor an OCR result must pass before it is
// stored as accepted. The parent always recomputes it (D2 c): the child sends no accept/reject. Pure.
import { OCR_MAX_LINES, OCR_TEXT_MAX_CHARS } from '../caps.js';

/** Mean engine confidence (0-100) below which a result is rejected. */
export const OCR_MIN_CONFIDENCE = 60;
/** Tokens of two or more ASCII letters/digits a result needs. */
export const OCR_MIN_WORDS = 3;

export type OcrRejectReason = 'ocr_empty' | 'ocr_low_confidence' | 'ocr_few_words';

export type OcrSelfCheck = { status: 'accepted'; lines: string[] } | { status: 'rejected'; reason: OcrRejectReason };

const HAS_ALNUM_RE = /[\p{L}\p{N}]/u;
const WORD_RE = /[A-Za-z0-9]{2,}/g;

/**
 * Lines trimmed with whitespace collapsed; lines without a letter or digit dropped. Empty -> `ocr_empty`; confidence
 * below 60 (or not finite) -> `ocr_low_confidence`; fewer than 3 tokens -> `ocr_few_words`; else accepted, cut at a
 * line boundary to `OCR_MAX_LINES` lines and `OCR_TEXT_MAX_CHARS` characters (lines joined by `\n`).
 */
export function ocrSelfCheck(input: { text: string; confidence: number }): OcrSelfCheck {
  const lines = String(input.text)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => HAS_ALNUM_RE.test(l));
  if (lines.length === 0) return { status: 'rejected', reason: 'ocr_empty' };
  if (!Number.isFinite(input.confidence) || input.confidence < OCR_MIN_CONFIDENCE) return { status: 'rejected', reason: 'ocr_low_confidence' };
  let words = 0;
  for (const l of lines) words += (l.match(WORD_RE) ?? []).length;
  if (words < OCR_MIN_WORDS) return { status: 'rejected', reason: 'ocr_few_words' };
  const out: string[] = [];
  let chars = 0;
  for (const l of lines) {
    if (out.length >= OCR_MAX_LINES) break;
    const add = (out.length > 0 ? 1 : 0) + l.length;
    if (chars + add > OCR_TEXT_MAX_CHARS) {
      if (out.length === 0) out.push(l.slice(0, OCR_TEXT_MAX_CHARS));
      break;
    }
    out.push(l);
    chars += add;
  }
  return { status: 'accepted', lines: out };
}
