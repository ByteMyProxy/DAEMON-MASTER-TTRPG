// #423: the converter input-path rule, moved from DoclingHttpConverter (#273, #333) so the mupdf fallback converter
// applies the same check. Messages carry the caller's label only (a code constant), never anything else.
import path from 'path';
import { lstatSync } from 'fs';
import { pdfDirResolved } from '../sourcebooks/dirs.js';

/** The upload temp dir (read once at module load, as before #423); also the Docling chunk scratch parent. */
export const ALLOWED_BASE_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');

/** #333: the kept-PDF name `pdfStore` writes (`<sha256>.pdf`); nothing else under `PDF_DIR` is convertible. */
const KEPT_PDF_NAME_RE = /^[0-9a-f]{64}\.pdf$/;

/** A kept PDF must be a regular file in PDF_DIR itself: a symlink named `<64 hex>.pdf` that points elsewhere is refused. */
function isRegularFileNoFollow(p: string): boolean {
  try {
    return lstatSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Validate that filePath resolves to within the upload temp directory, or is exactly a kept PDF
 * `<pdfDirResolved()>/<64 hex>.pdf` (#333: startup re-conversion and the Phase R O10 path convert the kept PDF).
 * Prevents path traversal and injection of unexpected paths. `label` is the converter's class name.
 */
export function validateConverterInputPath(filePath: string, label: string): void {
  // nosemgrep: path-join-resolve-traversal -- this IS the traversal validator; resolve() is intentional
  const resolved = path.resolve(filePath);
  const inUploads = resolved.startsWith(ALLOWED_BASE_DIR + path.sep) || resolved === ALLOWED_BASE_DIR;
  const keptPdf = path.dirname(resolved) === pdfDirResolved() && KEPT_PDF_NAME_RE.test(path.basename(resolved))
    && isRegularFileNoFollow(resolved);
  if (!inUploads && !keptPdf) {
    throw new Error(`${label}: file path outside allowed directory: ${resolved}`);
  }
  if (/[\x00-\x1f]/.test(filePath)) {
    throw new Error(`${label}: file path contains control characters`);
  }
}
