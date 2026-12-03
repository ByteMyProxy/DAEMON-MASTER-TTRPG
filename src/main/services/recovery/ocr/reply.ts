// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2, C3, D2; milestone TIER 1 item 5): validation of an OCR
// child reply before any write, the parent's own accept/reject decision, and the unprocessed-row rule. Pure.
//
// Whole-reply protocol failures (nothing stored, nothing refunded, the batch bisected like a crash): a reply that is
// not a plain object, `results` not an array of plain objects, `unprocessed` not an array (TIER 1 item 5, checked
// first); an unknown `status` or a bad `engineRuns`; an `unprocessed` list that is not a unique subset of the batch,
// disjoint from the result ids and empty unless `status` is `partial` (D2 a); more results carrying text or
// confidence than the grant, or one for a hash the request said to skip (D2 e); more results or unprocessed ids than
// the batch has regions; a non-candidate verdict carrying text or confidence; a no-output candidate whose hash is neither
// skipped nor produced by another result with text in the same reply. Per result (D2 b): an invalid result
// for a batch id fails that region (one attempt); an id outside the batch is dropped; the rest are kept.
import { OCR_MAX_ATTEMPTS, OCR_TEXT_MAX_CHARS } from '../caps.js';
import { SHA256_RE } from '../types.js';
import { ocrSelfCheck, type OcrSelfCheck } from './selfCheck.js';

export const OCR_REPLY_STATUSES: readonly string[] = ['ok', 'partial', 'rejected'];
export const OCR_VERDICTS: readonly string[] = ['candidate', 'art', 'map_like', 'capped'];
/** Rules a child may send (D2 b); `unprocessed` is a parent-only marker and never accepted from a child. */
export const OCR_CHILD_RULES: readonly string[] = [
  'tiny', 'ink', 'tones', 'few_glyphs', 'scattered', 'ruled', 'text_rows', 'ocr_empty', 'ocr_low_confidence',
  'ocr_few_words', 'capped',
];
const RULE_MAX_CHARS = 32;

export interface OcrResult {
  id: string;
  verdict: 'candidate' | 'art' | 'map_like' | 'capped';
  rule: string;
  cropHash: string;
  confidence?: number;
  text?: string;
}

export interface OcrReply {
  status: 'ok' | 'partial' | 'rejected';
  engineRuns: number;
  results: OcrResult[];
  unprocessed: string[];
}

export type OcrReplyCheck =
  | { protocolFailure: true }
  | {
    protocolFailure: false;
    status: 'ok' | 'partial' | 'rejected';
    engineRuns: number;
    /** Valid results for batch ids, in reply order. */
    kept: OcrResult[];
    /** Batch ids with an invalid or duplicate result, or in neither list: one attempt each. */
    failed: string[];
    unprocessed: string[];
    /** Results whose id is not in the batch (ignored). */
    dropped: number;
  };

const FAILURE: OcrReplyCheck = Object.freeze({ protocolFailure: true as const });

function plainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validResult(r: Record<string, unknown>): r is Record<string, unknown> & OcrResult {
  if (typeof r.verdict !== 'string' || !OCR_VERDICTS.includes(r.verdict)) return false;
  if (typeof r.rule !== 'string' || r.rule.length > RULE_MAX_CHARS || !OCR_CHILD_RULES.includes(r.rule)) return false;
  if (typeof r.cropHash !== 'string' || !SHA256_RE.test(r.cropHash)) return false;
  if (r.confidence !== undefined) {
    if (typeof r.confidence !== 'number' || !Number.isFinite(r.confidence) || r.confidence < 0 || r.confidence > 100) return false;
  }
  if (r.text !== undefined && (typeof r.text !== 'string' || r.text.length > OCR_TEXT_MAX_CHARS)) return false;
  return true;
}

/** Validates `reply` for the batch `batchIds` sent with `maxEngineRuns` and `skipHashes` (see the module comment). Never throws. */
export function validateOcrReply(
  batchIds: readonly string[],
  reply: unknown,
  opts: { maxEngineRuns: number; skipHashes: readonly string[] },
): OcrReplyCheck {
  // TIER 1 item 5: shape first.
  if (!plainObject(reply)) return FAILURE;
  const results = reply.results;
  const unprocessed = reply.unprocessed;
  if (!Array.isArray(results) || !Array.isArray(unprocessed)) return FAILURE;
  // Hardening: a reply can never legitimately hold more entries than the batch has regions (checked before any
  // element is visited).
  if (results.length > batchIds.length || unprocessed.length > batchIds.length) return FAILURE;
  if (!results.every(plainObject)) return FAILURE;
  const status = reply.status;
  if (typeof status !== 'string' || !OCR_REPLY_STATUSES.includes(status)) return FAILURE;
  const engineRuns = reply.engineRuns;
  if (typeof engineRuns !== 'number' || !Number.isInteger(engineRuns) || engineRuns < 0) return FAILURE;

  // D2 (e): engine runs beyond the grant, or a run for a skipped hash.
  const skip = new Set(skipHashes(opts.skipHashes));
  const ran = (results as Array<Record<string, unknown>>).filter((r) => r.text !== undefined || r.confidence !== undefined);
  if (ran.length > opts.maxEngineRuns || ran.some((r) => typeof r.cropHash === 'string' && skip.has(r.cropHash))) return FAILURE;
  // Hardening: only a candidate carries engine output; a no-output candidate must name a cached (skipped) hash or one
  // produced by another result with text in this reply (cache-key trust, the parent maps it to the stored row).
  // Only a result that passes every per-result check (batch id, single, valid fields) counts as a producer.
  const batchSet = new Set(batchIds);
  const idCounts = new Map<unknown, number>();
  for (const r of results as Array<Record<string, unknown>>) idCounts.set(r.id, (idCounts.get(r.id) ?? 0) + 1);
  const producedHashes = new Set(
    ran.filter((r) => r.text !== undefined && typeof r.id === 'string' && batchSet.has(r.id) && idCounts.get(r.id) === 1 && validResult(r))
      .map((r) => r.cropHash),
  );
  for (const r of results as Array<Record<string, unknown>>) {
    if (r.verdict === 'candidate') {
      if (r.text === undefined && r.confidence === undefined && typeof r.cropHash === 'string' && SHA256_RE.test(r.cropHash)
        && !skip.has(r.cropHash) && !producedHashes.has(r.cropHash)) return FAILURE;
    } else if (typeof r.verdict === 'string' && OCR_VERDICTS.includes(r.verdict) && (r.text !== undefined || r.confidence !== undefined)) {
      return FAILURE;
    }
  }

  // D2 (a): unprocessed is a unique subset of the batch, disjoint from the result ids, non-empty only when partial.
  const batch = new Set(batchIds);
  const resultIds = new Set((results as Array<Record<string, unknown>>).map((r) => r.id));
  const seenUnprocessed = new Set<string>();
  for (const id of unprocessed) {
    if (typeof id !== 'string' || !batch.has(id) || seenUnprocessed.has(id) || resultIds.has(id)) return FAILURE;
    seenUnprocessed.add(id);
  }
  if (seenUnprocessed.size > 0 && status !== 'partial') return FAILURE;

  // Per result (D2 b).
  const counts = new Map<string, number>();
  for (const r of results as Array<Record<string, unknown>>) {
    if (typeof r.id === 'string' && batch.has(r.id)) counts.set(r.id, (counts.get(r.id) ?? 0) + 1);
  }
  const kept: OcrResult[] = [];
  const failed = new Set<string>();
  let dropped = 0;
  for (const r of results as Array<Record<string, unknown>>) {
    if (typeof r.id !== 'string' || !batch.has(r.id)) {
      dropped++;
      continue;
    }
    if (counts.get(r.id)! > 1 || !validResult(r)) {
      failed.add(r.id);
      continue;
    }
    const out: OcrResult = { id: r.id, verdict: r.verdict, rule: r.rule, cropHash: r.cropHash };
    if (r.confidence !== undefined) out.confidence = r.confidence;
    if (r.text !== undefined) out.text = r.text;
    kept.push(out);
  }
  const keptIds = new Set(kept.map((k) => k.id));
  for (const id of batchIds) {
    if (!keptIds.has(id) && !seenUnprocessed.has(id)) failed.add(id);
  }
  return {
    protocolFailure: false,
    status: status as 'ok' | 'partial' | 'rejected',
    engineRuns,
    kept,
    failed: batchIds.filter((id) => failed.has(id)),
    unprocessed: [...seenUnprocessed],
    dropped,
  };
}

function skipHashes(list: readonly string[]): string[] {
  return list.filter((h) => typeof h === 'string');
}

/** D2 (c): the parent's own decision for a result; any accept/reject the child sent is ignored. */
export function decideOcrResult(result: { text?: unknown; confidence?: unknown }): OcrSelfCheck {
  return ocrSelfCheck({
    text: typeof result.text === 'string' ? result.text : '',
    confidence: typeof result.confidence === 'number' ? result.confidence : Number.NaN,
  });
}

export interface OcrRowState {
  verdict: 'candidate' | 'art' | 'map_like' | 'failed' | 'capped';
  rule: string;
  attempts: number;
}

/**
 * D2 (d): the mapping of a region the child returned `unprocessed`. First time: `capped` with rule `unprocessed`,
 * attempts unchanged. Already `unprocessed` from a previous pass: one attempt charged and the rule reset to `capped`,
 * or `failed` once attempts reach `OCR_MAX_ATTEMPTS`.
 */
export function nextUnprocessedRow(prev: OcrRowState | null | undefined): OcrRowState {
  const attempts = prev?.attempts ?? 0;
  if (prev?.rule === 'unprocessed') {
    const next = attempts + 1;
    if (next >= OCR_MAX_ATTEMPTS) return { verdict: 'failed', rule: 'unprocessed', attempts: next };
    return { verdict: 'capped', rule: 'capped', attempts: next };
  }
  return { verdict: 'capped', rule: 'unprocessed', attempts };
}
