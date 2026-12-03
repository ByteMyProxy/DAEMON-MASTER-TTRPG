// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 2, A8): the OCR cache key of a rendered crop. The size is part
// of the key, so the same bytes at another shape never share a result. Pure.
import { createHash } from 'crypto';

/** sha256 of `'dm-ocr-crop-v1\0' + w + 'x' + h + '\0'` followed by the `w * h` gray bytes (row-major), lowercase hex. */
export function cropHash(gray: Uint8Array | Uint8ClampedArray, w: number, h: number): string {
  const hash = createHash('sha256');
  hash.update(`dm-ocr-crop-v1\0${w}x${h}\0`, 'utf8');
  hash.update(Buffer.from(gray.buffer, gray.byteOffset, w * h));
  return hash.digest('hex');
}
