// #423: the fallback converter (no Docling sidecar configured, or `PDF_CONVERTER=pdf-parse`; #458). Replaces the
// pdf-parse converter: page text comes from the isolated mupdf page-text child (`pagetext.child.ts`), so neither
// pdfjs-dist nor @napi-rs/canvas is loaded and no PDF is parsed in the backend process.
import path from 'path';
import type { ConvertOptions, PdfConverter } from './PdfConverter.js';
import type { ConversionResult } from './ConversionResult.js';
import { MdOverCapError } from './errors.js';
import { validateConverterInputPath } from './inputPath.js';
import { cleanPageText, runPageTextChild, type PageText } from './pagetext.child.js';
import { PAGETEXT_MAX_PAGES, PAGETEXT_MAX_TEXT_BYTES } from '../recovery/caps.js';
import { NONCE_RE, neutraliseDoclingMd, newNonce } from '../recovery/types.js';

/**
 * `## Page N\n\n<text>` per page, joined by a blank line. Each page's text is cleaned and neutralised
 * (`neutraliseDoclingMd`: forged page headings, `<!--`/`-->`, line-start `[Recovered `, page-break sentinels) before
 * the converter's own header is added, so book text cannot forge structure (security L1).
 *
 * NOT pure: it sets each `pages[i].text` to `''` once used, so the reply's strings can be collected while the md is
 * built (heap bound, `PAGETEXT_MAX_TEXT_BYTES`). Callers must not reuse `pages` afterwards.
 */
export function pagesToMarkdown(pages: PageText[], nonce: string): string {
  const parts: string[] = new Array(pages.length);
  for (let i = 0; i < pages.length; i++) {
    parts[i] = `## Page ${pages[i].page}\n\n${neutraliseDoclingMd(cleanPageText(pages[i].text), nonce)}`;
    pages[i].text = '';
  }
  return parts.join('\n\n');
}

export class MupdfTextConverter implements PdfConverter {
  /** Legacy kind string: stamped as `converter_kind` on existing sidecars and the `PDF_CONVERTER` value (#423). */
  readonly kind = 'pdf-parse' as const;

  // #273: picture-region recovery options are ignored (no regions from this converter); only the nonce is used.
  async convert(filePath: string, opts?: ConvertOptions): Promise<ConversionResult> {
    validateConverterInputPath(filePath, 'MupdfTextConverter');
    const nonce = opts?.nonce !== undefined && NONCE_RE.test(opts.nonce) ? opts.nonce : newNonce();
    // nosemgrep: path-join-resolve-traversal -- the path was checked by validateConverterInputPath above
    const reply = await runPageTextChild({ pdfPath: path.resolve(filePath), maxPages: PAGETEXT_MAX_PAGES, maxTextBytes: PAGETEXT_MAX_TEXT_BYTES });
    if (reply.status === 'over_cap') throw new MdOverCapError();
    if (reply.status !== 'ok') throw new Error('PDF text extraction failed');
    return { markdown: pagesToMarkdown(reply.pages, nonce), imagePageAnalysis: [] };
  }
}
