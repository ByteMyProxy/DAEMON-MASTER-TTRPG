// #336 Phase 2: report rendering (markdown + JSON). Counts, ids and class/rule/outcome words only; never line text.
// The appendix §B.3 grep rule applies (no locale comparison, Intl, Date or random).
import { cmpStr } from '../features.js';
import type { EvalResult, ModeEval } from './evaluate.js';
import type { Confusion } from './types.js';

/** The #273 research numbers (classifier.md §4), for reference rows only. */
export const RESEARCH_REFERENCE = {
  overall: { ok: 1273, n: 1297 },
  // Null-prototype maps: a book key such as `constructor` must not resolve Object.prototype members.
  perBook: Object.assign(Object.create(null), { bc: { ok: 135, n: 137 }, core: { ok: 551, n: 563 }, nc: { ok: 587, n: 597 } }) as Record<string, { ok: number; n: number }>,
  /** LOBO with thresholds tuned on the two other books (not reproducible here: production thresholds are fixed, A4). */
  loboTuned: Object.assign(Object.create(null), { bc: 0.964, core: 0.979, nc: 0.978 }) as Record<string, number>,
  /** Precision/recall per fine class. */
  perClass: {
    stat_block: [1.0, 1.0], furniture: [0.999, 0.993], label: [0.957, 1.0], table: [0.891, 0.961], map: [1.0, 0.717],
    composite: [1.0, 0.857],
  } as Record<string, [number, number]>,
} as const;

const pct = (ok: number, n: number): string => (n ? `${((100 * ok) / n).toFixed(1)}%` : '-');
const f3 = (v: number): string => v.toFixed(3);

function confusionMd(c: Confusion): string[] {
  const cls = c.classes;
  const out = [`| gold \\ pred | ${cls.join(' | ')} |`, `|---|${cls.map(() => '---:').join('|')}|`];
  for (const g of cls) {
    if (!c.matrix[g]) continue;
    out.push(`| ${g} | ${cls.map((p) => String(c.matrix[g]?.[p] ?? '')).join(' | ')} |`);
  }
  return out;
}

function countsMd(m: Record<string, number>): string {
  return Object.keys(m).sort(cmpStr).map((k) => `${k} ${m[k]}`).join(', ') || '-';
}

function modeMd(title: string, m: ModeEval, withReference: boolean): string[] {
  const out: string[] = [`## ${title}`, '', `Regions ${m.regions}, labelled ${m.labelled}.`, ''];
  out.push(`Distribution (fine): ${countsMd(m.distribution.fine)}`, '', `Distribution (rule): ${countsMd(m.distribution.rule)}`, '');
  if (Object.keys(m.distribution.outcome).length > 0) out.push(`Distribution (outcome): ${countsMd(m.distribution.outcome)}`, '');
  if (m.labelled > 0) {
    const ref = RESEARCH_REFERENCE.overall;
    out.push(`### Accuracy`, '', `Fine overall: ${m.fine.correct}/${m.fine.n} (${pct(m.fine.correct, m.fine.n)})` +
      (withReference ? `; research ${ref.ok}/${ref.n} (${pct(ref.ok, ref.n)})` : ''), '');
    out.push(`Coarse (production classes) overall: ${m.coarse.correct}/${m.coarse.n} (${pct(m.coarse.correct, m.coarse.n)})`, '');
    out.push('### Per book', '', '| book | ok/n | accuracy | research ok/n |', '|---|---:|---:|---:|');
    for (const [b, v] of Object.entries(m.perBook)) {
      const r = RESEARCH_REFERENCE.perBook[b];
      out.push(`| ${b} | ${v.ok}/${v.n} | ${pct(v.ok, v.n)} | ${withReference && r ? `${r.ok}/${r.n}` : '-'} |`);
    }
    out.push('', '### per-book (LOBO at fixed thresholds)', '',
      'Production thresholds are fixed, so leave-one-book-out equals per-book accuracy at the shipped thresholds (A4). ' +
      'The research tuned LOBO column is reference only.', '',
      '| book | accuracy at fixed thresholds | research tuned LOBO (reference) |', '|---|---:|---:|');
    for (const [b, v] of Object.entries(m.perBook)) {
      const t = RESEARCH_REFERENCE.loboTuned[b];
      out.push(`| ${b} | ${v.n ? f3(v.ok / v.n) : '-'} | ${withReference && t !== undefined ? f3(t) : '-'} |`);
    }
    out.push('', '### Fine confusion (gold rows, predicted columns)', '', ...confusionMd(m.fine), '');
    out.push('### Precision / recall (fine)', '', '| class | P | R | n | research P/R |', '|---|---:|---:|---:|---:|');
    for (const c of m.fine.classes) {
      const s = m.fine.perClass[c];
      const r = RESEARCH_REFERENCE.perClass[c];
      out.push(`| ${c} | ${f3(s.precision)} | ${f3(s.recall)} | ${s.n} | ${withReference && r ? `${f3(r[0])}/${f3(r[1])}` : '-'} |`);
    }
    out.push('', '### Coarse confusion (production classes)', '', ...confusionMd(m.coarse), '');
    out.push('### Rule calibration (labelled regions)', '', '| rule | ok/n |', '|---|---:|');
    for (const k of Object.keys(m.ruleCalibration).sort(cmpStr)) out.push(`| ${k} | ${m.ruleCalibration[k].ok}/${m.ruleCalibration[k].n} |`);
    out.push('');
  }
  out.push(`### Drift vs research predictions: ${m.drift.length}`, '');
  if (m.drift.length > 0) {
    out.push('| id | research | production |', '|---|---|---|');
    for (const d of m.drift) out.push(`| ${d.id} | ${d.research} | ${d.production} |`);
    out.push('');
  }
  if (m.harm) {
    out.push('### Harm', '');
    for (const [b, h] of Object.entries(m.harm)) {
      out.push(`- ${b}: suppressed content words ${h.suppressedContentWords}; non-tables rendered as tables ${h.nonTablesAsTables.count}` +
        `${h.nonTablesAsTables.count ? ` (${h.nonTablesAsTables.ids.join(', ')})` : ''}; gold tables not rendered as tables ` +
        `${h.tablesNotAsTables.count}${h.tablesNotAsTables.count ? ` (${h.tablesNotAsTables.ids.join(', ')})` : ''}; ` +
        `unlabelled table outcomes ${h.unlabelledTableOutcomes}`);
      for (const k of Object.keys(h.lostWordsByGold).sort(cmpStr)) {
        out.push(`  - not placed, gold ${k}: ${h.lostWordsByGold[k].regions} regions, ${h.lostWordsByGold[k].words} content words absent from the md`);
      }
    }
    out.push('');
  }
  return out;
}

/** The report of an eval run: markdown for reading, JSON for tooling (predictions: ids and class words only). */
export function renderReport(e: EvalResult): { md: string; json: unknown } {
  const reference = e.books.some((b) => RESEARCH_REFERENCE.perBook[b] !== undefined);
  const md = [`# Region-classification harness report`, '', `Mode: ${e.mode}. Books: ${e.books.join(', ')}.`, ''];
  if (e.classifier) md.push(...modeMd('Classifier mode (research protocol: no ownership)', e.classifier, reference));
  if (e.compose) md.push(...modeMd('Compose mode (production compose: ownership, shadow dedup, outcome)', e.compose, false));
  const strip = (m: ModeEval | undefined): unknown => m && {
    ...m,
    predictions: m.predictions.map((p) => ({
      key: p.key, book: p.book, page: p.page, cls: p.cls, rule: p.rule, fine: p.fine, outcome: p.outcome, placement: p.placement,
      researchId: p.researchId,
    })),
  };
  return { md: md.join('\n'), json: { mode: e.mode, books: e.books, classifier: strip(e.classifier), compose: strip(e.compose) } };
}
