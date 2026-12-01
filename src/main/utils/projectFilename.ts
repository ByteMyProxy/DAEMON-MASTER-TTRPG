import { projectFilenameText } from '../../shared/utils/displayText.js';

/**
 * #255 (S2): the only form in which a stored `documents.filename` leaves the server. Non-strings and names that are
 * empty after the shared strip/trim/120-code-point cap become null.
 */
export function projectFilename(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const projected = projectFilenameText(raw);
  return projected === '' ? null : projected;
}
