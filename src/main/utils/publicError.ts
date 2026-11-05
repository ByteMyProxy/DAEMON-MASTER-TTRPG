import { AppError } from '../../shared/errors.js';

/**
 * Text safe to persist in documents.error_message, which unauthenticated endpoints return
 * (GET /api/sourcebooks, /:id/status, /api/rag/documents).
 *
 * AppError messages are written by our own code and are kept (max 200 chars). Anything else (Node fs errors carry
 * absolute paths, possibly with spaces; library errors can quote file content) becomes the fixed fallback. Log the full
 * error at the call site, or let it propagate to a caller that logs it.
 */
export function publicErrorMessage(err: unknown, fallback: string): string {
  return err instanceof AppError ? err.message.slice(0, 200) : fallback;
}
