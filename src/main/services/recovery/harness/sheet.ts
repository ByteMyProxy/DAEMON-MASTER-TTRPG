// #336 Phase 3 (milestone TIER 1 item 7): the static review sheet of an export. Every text node is HTML-escaped
// (& < > " '), there are no scripts, crops are referenced by their 64-hex name only, and a restrictive CSP meta is the
// first element in <head>. Pure. The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { isRegionId } from './paths.js';

export const REVIEW_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'";

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]);
}

export interface SheetRow {
  id: string;
  page: number;
  pred: string;
  rule: string | null;
  outcome: string | null;
  /** A crop `crops/<id>.png` exists. */
  crop: boolean;
  lines: string[];
}

/** The review page: one card per region (crop, prediction, its text lines), in the given order. */
export function reviewSheetHtml(title: string, vocabulary: readonly string[], rows: SheetRow[]): string {
  const cards = rows.map((r) => {
    const img = r.crop && isRegionId(r.id) ? `<img src="crops/${r.id}.png" alt="">` : '<p class="none">no crop</p>';
    const text = r.lines.map((l) => escapeHtml(l)).join('\n');
    return [
      '<section>',
      `<h2>p.${r.page} <code>${escapeHtml(r.id)}</code></h2>`,
      img,
      `<p>pred <b>${escapeHtml(r.pred)}</b> rule ${escapeHtml(r.rule ?? '-')} outcome ${escapeHtml(r.outcome ?? '-')}</p>`,
      `<pre>${text}</pre>`,
      '</section>',
    ].join('\n');
  });
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    `<head><meta http-equiv="Content-Security-Policy" content="${REVIEW_CSP}">`,
    '<meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    '<style>body{font-family:sans-serif;margin:1em}section{border-top:1px solid #999;padding:.5em 0}img{max-width:100%;max-height:480px}pre{white-space:pre-wrap;background:#f4f4f4}</style>',
    '</head>',
    '<body>',
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>Label each region in labels.todo.jsonl with one of: ${vocabulary.map(escapeHtml).join(', ')} (heading and caption are also accepted).</p>`,
    ...cards,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
