/**
 * #634: the pages of a document's kept PDF that hold stat blocks, as plain text, read in the isolated mupdf child. No kept PDF: null;
 * a page that could not be read: null in its place.
 * A child that failed throws, since the next try can work; the text of the error is never shown.
 */
import path from 'path';
import type { DatabaseService } from '../database/sqlite.js';
import { runPageTextChild } from '../pdf/pagetext.child.js';
import { validateConverterInputPath } from '../pdf/inputPath.js';
import { STAT_BLOCK_PAGE_MARK } from '../statBlocks.js';
import { isHex64 } from '../../../shared/utils/uuid.js';
import { confinedPath, pdfDirResolved } from './dirs.js';

/** More than any rulebook has; this read holds no `doclingSlot`, so its text is kept small. */
const MAX_PAGES = 1000;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;

export async function statBlockPages(db: DatabaseService, documentId: string, run: typeof runPageTextChild = runPageTextChild): Promise<(string | null)[] | null> {
  const row = db.getDatabase().prepare('SELECT pdf_source_hash AS sha FROM documents WHERE id = ?').get(documentId) as { sha: unknown } | undefined;
  if (!row || typeof row.sha !== 'string' || !isHex64(row.sha)) return null;
  const pdfPath = confinedPath(pdfDirResolved(), `${row.sha}.pdf`);
  try {
    validateConverterInputPath(pdfPath, 'StatBlockPages');
  } catch {
    return null; // the PDF was not kept
  }
  const reply = await run({ pdfPath: path.resolve(pdfPath), maxPages: MAX_PAGES, maxTextBytes: MAX_TEXT_BYTES });
  if (reply.status !== 'ok') throw new Error(`page text ${reply.status}`);
  return reply.pages.map((p) => (p.failed ? null : p.text)).filter((t) => t === null || t.includes(STAT_BLOCK_PAGE_MARK));
}
