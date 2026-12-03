// #336: dev-only region-classification harness, the I/O shell (plan .omc/02_plans/resolved/issue-336.md Phase 3).
// Pure logic lives in src/main/services/recovery/harness/. Every output stays under the gitignored
// `.omc/region-harness/` (book-derived, never committed); `pdfs/` is read-only input. Exit codes: 0 ok, 3 refused or
// error (fixed text, never book text). Run through `npm run harness -- <cmd>` so UPLOAD_TEMP_DIR is set before the
// Docling converter module resolves its allowed directory.
//
//   import-research [--src <dir>]
//   export --book <key> (--pdf <path> | --companions --name <n> [--pdf <path>]) [--max-crops <n>]
//   label-map --book <key> --labels <file>
//   eval --book <k>[,<k>...] [--mode classifier|compose|both]
//   run --pdf <path> --book <key>
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { evaluateBooks, composeBook, type BookInput, type EvalMode } from '../src/main/services/recovery/harness/evaluate.js';
import { FINE_CLASSES, parseLabelsJsonl } from '../src/main/services/recovery/harness/labels.js';
import { matchRegions } from '../src/main/services/recovery/harness/metrics.js';
import {
  HarnessRefusal,
  assertCropTargets,
  companionsDir,
  copyPdfIntoTmp,
  ensureHarnessDir,
  ensureHarnessRoot,
  harnessJoin,
  isBookKey,
  isHarnessName,
  readRegularFile,
  writeHarnessFile,
} from '../src/main/services/recovery/harness/paths.js';
import { renderReport } from '../src/main/services/recovery/harness/report.js';
import {
  harnessRegionsJsonl,
  importResearchRegions,
  parseHarnessRegionsJsonl,
  parseResearchPredJsonl,
  rekeyResearchLabels,
  rekeyResearchPreds,
} from '../src/main/services/recovery/harness/research.js';
import { reviewSheetHtml, type SheetRow } from '../src/main/services/recovery/harness/sheet.js';
import type { FineClass, HarnessRegion } from '../src/main/services/recovery/harness/types.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_RESEARCH_SRC = '.omc/research-273/dm273-out/agents/classifier';
/** A7: label/region match tolerance, 2 pt in tenths. */
const MATCH_TOL_TENTHS = 20;
const DEFAULT_MAX_CROPS = 2000;

const refuse = (msg: string): never => {
  throw new HarnessRefusal(`harness: ${msg}`);
};

function parseArgs(argv: string[]): { cmd: string; flags: Map<string, string | true> } {
  const [cmd = '', ...rest] = argv;
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) refuse('unexpected argument');
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(a.slice(2), next);
      i++;
    } else flags.set(a.slice(2), true);
  }
  return { cmd, flags };
}

function str(flags: Map<string, string | true>, name: string): string | null {
  const v = flags.get(name);
  if (v === undefined) return null;
  if (v === true) return refuse(`--${name} needs a value`);
  return v;
}

function bookKey(flags: Map<string, string | true>): string {
  const b = str(flags, 'book');
  if (b === null || !isBookKey(b)) return refuse('invalid --book');
  return b;
}

function readText(p: string): string {
  return readRegularFile(p).toString('utf8');
}

function labelsText(labels: Array<{ id: string; label: string }>): string {
  return labels.map((l) => JSON.stringify({ id: l.id, label: l.label })).join('\n') + (labels.length ? '\n' : '');
}

function sha256File(p: string): string {
  return createHash('sha256').update(readRegularFile(p)).digest('hex');
}

// ---------------------------------------------------------------------------------------------------------------
// import-research
// ---------------------------------------------------------------------------------------------------------------

function cmdImportResearch(flags: Map<string, string | true>): number {
  const root = ensureHarnessRoot(REPO_ROOT);
  const src = path.resolve(REPO_ROOT, str(flags, 'src') ?? DEFAULT_RESEARCH_SRC); // nosemgrep: path-join-resolve-traversal -- developer-chosen local research dir; only listed (readdirSync, names filtered) and read via readText (lstat isFile), never written
  const labels = parseLabelsJsonl(readText(harnessJoin(src, 'labels.jsonl')));
  const predText = readText(harnessJoin(src, 'pred.jsonl'));
  const files = fs.readdirSync(src).filter((f) => /^regions-.+\.jsonl$/.test(f)).sort();
  let totalRegions = 0;
  let totalLabels = 0;
  for (const f of files) {
    const book = f.slice('regions-'.length, -'.jsonl'.length);
    if (!isBookKey(book)) {
      console.log('skipped a regions file: invalid book key');
      continue;
    }
    const { regions, idMap } = importResearchRegions(readText(harnessJoin(src, f)), book);
    const own = labels.filter((l) => idMap.has(l.id));
    const { labels: rekeyed } = rekeyResearchLabels(own, idMap);
    const preds = rekeyResearchPreds(predText, idMap);
    const dir = ensureHarnessDir(REPO_ROOT, harnessJoin(root, 'research', book));
    writeHarnessFile(REPO_ROOT, harnessJoin(dir, 'regions.jsonl'), harnessRegionsJsonl(regions));
    writeHarnessFile(REPO_ROOT, harnessJoin(dir, 'labels.jsonl'), labelsText(rekeyed));
    writeHarnessFile(REPO_ROOT, harnessJoin(dir, 'research-pred.jsonl'),
      preds.map((p) => JSON.stringify({ id: p.id, cls: p.cls, rule: p.rule })).join('\n') + (preds.length ? '\n' : ''));
    console.log(`${book}: ${regions.length} regions, ${rekeyed.length} labels, ${preds.length} research predictions`);
    totalRegions += regions.length;
    totalLabels += rekeyed.length;
  }
  const unmatched = labels.length - totalLabels;
  console.log(`total: ${totalRegions} regions, ${totalLabels} labels${unmatched ? `, ${unmatched} labels without a region` : ''}`);
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------------------------------------------

interface Exported {
  regions: HarnessRegion[];
  doclingMd: string;
  pdfSha: string;
}

async function freshExport(book: string, pdfPath: string): Promise<Exported> {
  const root = ensureHarnessRoot(REPO_ROOT);
  const tmpDir = ensureHarnessDir(REPO_ROOT, harnessJoin(root, 'tmp'));
  if (path.resolve(process.env.UPLOAD_TEMP_DIR ?? '') !== tmpDir) refuse('run through npm run harness (UPLOAD_TEMP_DIR)');
  const pdfSha = sha256File(pdfPath);
  const tmpPdf = copyPdfIntoTmp(REPO_ROOT, pdfPath, pdfSha);
  const { RegionAccumulator, makeOnChunk, toRecord } = await import('../src/main/services/sourcebooks/conversion.js');
  const { DoclingHttpConverter } = await import('../src/main/services/pdf/DoclingHttpConverter.js');
  const { ImportScheduler } = await import('../src/main/utils/isolatedChild.js');
  const acc = new RegionAccumulator();
  const scheduler = new ImportScheduler();
  try {
    const result = await new DoclingHttpConverter().convert(tmpPdf, {
      pdfSha256: pdfSha,
      onChunk: makeOnChunk(acc, scheduler, (l: string) => console.log(l)),
    });
    for (const r of result.regions ?? []) if (!acc.regions.has(r.id)) acc.admit(toRecord(r, [], r.error, r.placement));
    const regions: HarnessRegion[] = [...acc.regions.values()].map((r) => ({
      key: r.id, book, page: r.page, ordinal: r.ordinal, bbox: r.bbox, pageSize: r.pageSize, lines: r.lines,
      placement: r.placement, error: r.error,
    }));
    return { regions, doclingMd: result.markdown, pdfSha };
  } finally {
    acc.releaseBudget();
    fs.rmSync(tmpPdf, { force: true });
  }
}

async function companionsExport(book: string, name: string): Promise<Exported> {
  ensureHarnessRoot(REPO_ROOT);
  const dir = companionsDir(REPO_ROOT, book);
  const doclingMd = readText(harnessJoin(dir, `${name}.docling.md`));
  const { readTextlayerGz } = await import('../src/main/services/recovery/codec.js');
  const read = readTextlayerGz(readRegularFile(harnessJoin(dir, `${name}.textlayer.json.gz`)));
  if (read.status !== 'ok') return refuse('companion text layer unreadable');
  const regions: HarnessRegion[] = read.file.regions.map((r) => ({
    key: r.id, book, page: r.page, ordinal: r.ordinal, bbox: r.bbox, pageSize: r.pageSize, lines: r.lines,
    placement: r.placement, error: r.error,
  }));
  return { regions, doclingMd, pdfSha: read.file.pdf_sha256 };
}

async function renderCrops(bookDir: string, pdfPath: string, regions: HarnessRegion[], maxCrops: number): Promise<Set<string>> {
  const cropsDir = ensureHarnessDir(REPO_ROOT, harnessJoin(bookDir, 'crops'));
  const chosen = regions.slice(0, maxCrops);
  assertCropTargets(cropsDir, chosen.map((r) => r.key));
  const mupdf = await import('mupdf');
  const { renderRegions } = await import('../src/main/services/maps/render.js');
  const doc = mupdf.Document.openDocument(readRegularFile(pdfPath), 'application/pdf');
  try {
    const results = renderRegions(doc, chosen.map((r) => ({ id: r.key, page: r.page, bbox: r.bbox })), { outDir: cropsDir });
    return new Set(results.filter((r) => r.status === 'ready').map((r) => r.id));
  } finally {
    doc.destroy();
  }
}

async function cmdExport(flags: Map<string, string | true>): Promise<number> {
  const book = bookKey(flags);
  const pdf = str(flags, 'pdf');
  const companions = flags.get('companions') === true;
  const maxCrops = Number(str(flags, 'max-crops') ?? DEFAULT_MAX_CROPS);
  if (!Number.isInteger(maxCrops) || maxCrops < 0) refuse('invalid --max-crops');
  let exported: Exported;
  if (companions) {
    const name = str(flags, 'name');
    if (name === null || !isHarnessName(name)) return refuse('invalid --name');
    exported = await companionsExport(book, name);
    if (pdf !== null && sha256File(pdf) !== exported.pdfSha) refuse('the PDF does not match the companions');
  } else {
    if (pdf === null) return refuse('export needs --pdf or --companions');
    exported = await freshExport(book, pdf);
  }
  const root = ensureHarnessRoot(REPO_ROOT);
  const bookDir = ensureHarnessDir(REPO_ROOT, harnessJoin(root, book));
  const { regions, doclingMd } = exported;
  writeHarnessFile(REPO_ROOT, harnessJoin(bookDir, 'regions.jsonl'), harnessRegionsJsonl(regions));
  writeHarnessFile(REPO_ROOT, harnessJoin(bookDir, 'docling.md'), doclingMd);
  const preds = composeBook(regions, doclingMd).predictions;
  writeHarnessFile(REPO_ROOT, harnessJoin(bookDir, 'pred.jsonl'),
    preds.map((p) => JSON.stringify({ id: p.key, cls: p.cls, fine: p.fine, rule: p.rule, outcome: p.outcome })).join('\n') + '\n');
  const crops = pdf !== null ? await renderCrops(bookDir, pdf, regions, maxCrops) : new Set<string>();
  const byKey = new Map(regions.map((r) => [r.key, r]));
  const rows: SheetRow[] = preds.map((p) => ({
    id: p.key, page: p.page, pred: p.fine, rule: p.rule, outcome: p.outcome ?? null, crop: crops.has(p.key),
    lines: (byKey.get(p.key)?.lines ?? []).filter((l) => l.hidden === 0).map((l) => l.text),
  }));
  writeHarnessFile(REPO_ROOT, harnessJoin(bookDir, 'review.html'), reviewSheetHtml(`Region review: ${book}`, FINE_CLASSES, rows));
  writeHarnessFile(REPO_ROOT, harnessJoin(bookDir, 'labels.todo.jsonl'),
    preds.map((p) => JSON.stringify({ id: p.key, label: null, pred: p.fine })).join('\n') + '\n');
  console.log(`${book}: ${regions.length} regions, ${crops.size} crops`);
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// label-map
// ---------------------------------------------------------------------------------------------------------------

function cmdLabelMap(flags: Map<string, string | true>): number {
  const book = bookKey(flags);
  const labelsPath = str(flags, 'labels');
  if (labelsPath === null) return refuse('label-map needs --labels');
  const root = ensureHarnessRoot(REPO_ROOT);
  const bookDir = ensureHarnessDir(REPO_ROOT, harnessJoin(root, book));
  const produced = parseHarnessRegionsJsonl(readText(harnessJoin(bookDir, 'regions.jsonl')));
  const labelsFile = path.resolve(REPO_ROOT, labelsPath); // nosemgrep: path-join-resolve-traversal -- developer-chosen local labels file; it and its sibling regions.jsonl are read only via readText (lstat isFile) and never written
  const labels = parseLabelsJsonl(readText(labelsFile));
  const source = parseHarnessRegionsJsonl(readText(harnessJoin(path.dirname(labelsFile), 'regions.jsonl')));
  const labelOf = new Map(labels.map((l) => [l.id, l.label]));
  const labelled = source.filter((r) => labelOf.has(r.key)).map((r) => ({ id: r.key, page: r.page, bbox: r.bbox }));
  const m = matchRegions(labelled, produced.map((r) => ({ id: r.key, page: r.page, bbox: r.bbox })), MATCH_TOL_TENTHS);
  const mapped = m.pairs.map((p) => ({ id: p.produced, label: labelOf.get(p.labelled)! }));
  writeHarnessFile(REPO_ROOT, harnessJoin(bookDir, 'labels.jsonl'), labelsText(mapped));
  console.log(`${book}: matched ${m.pairs.length}, unmatched labels ${m.unmatchedLabels.length + (labels.length - labelled.length)}, unmatched regions ${m.unmatchedRegions.length}`);
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// eval
// ---------------------------------------------------------------------------------------------------------------

function exists(p: string): boolean {
  try {
    return fs.lstatSync(p).isFile();
  } catch {
    return false;
  }
}

function loadBook(root: string, book: string): BookInput {
  const exportDir = harnessJoin(root, book);
  const researchDir = harnessJoin(root, 'research', book);
  const inExport = exists(harnessJoin(exportDir, 'regions.jsonl'));
  const inResearch = exists(harnessJoin(researchDir, 'regions.jsonl'));
  if (inExport === inResearch) return refuse('a --book key must name exactly one export or research import');
  const dir = inExport ? exportDir : researchDir;
  const regions = parseHarnessRegionsJsonl(readText(harnessJoin(dir, 'regions.jsonl')));
  const gold = new Map<string, FineClass>();
  if (exists(harnessJoin(dir, 'labels.jsonl'))) for (const l of parseLabelsJsonl(readText(harnessJoin(dir, 'labels.jsonl')))) gold.set(l.id, l.label);
  const researchPred = inResearch && exists(harnessJoin(dir, 'research-pred.jsonl'))
    ? parseResearchPredJsonl(readText(harnessJoin(dir, 'research-pred.jsonl')))
    : null;
  const doclingMd = inExport && exists(harnessJoin(dir, 'docling.md')) ? readText(harnessJoin(dir, 'docling.md')) : null;
  return { book, regions, gold, researchPred, doclingMd };
}

/** UTC stamp for eval output dirs (scripts only: the harness/ determinism grep bans the clock there). */
function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function cmdEval(flags: Map<string, string | true>): number {
  const keys = (str(flags, 'book') ?? '').split(',');
  if (keys.length === 0 || keys.some((k) => !isBookKey(k))) return refuse('invalid --book');
  const mode = (str(flags, 'mode') ?? 'both') as EvalMode;
  if (!['classifier', 'compose', 'both'].includes(mode)) return refuse('invalid --mode');
  const root = ensureHarnessRoot(REPO_ROOT);
  const books = keys.map((k) => loadBook(root, k));
  const result = evaluateBooks(books, mode);
  const { md, json } = renderReport(result);
  const outDir = ensureHarnessDir(REPO_ROOT, harnessJoin(root, 'eval', stamp()));
  writeHarnessFile(REPO_ROOT, harnessJoin(outDir, 'report.md'), md);
  writeHarnessFile(REPO_ROOT, harnessJoin(outDir, 'report.json'), JSON.stringify(json, null, 2));
  for (const [name, m] of [['classifier', result.classifier], ['compose', result.compose]] as const) {
    if (!m) continue;
    const books = Object.entries(m.perBook).map(([b, v]) => `${b} ${v.ok}/${v.n}`).join(', ');
    console.log(`${name}: fine ${m.fine.correct}/${m.fine.n}; ${books || 'no labels'}; drift ${m.drift.length}`);
  }
  console.log(`report: ${path.relative(REPO_ROOT, outDir)}/report.md`);
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------

async function main(argv: string[]): Promise<number> {
  const { cmd, flags } = parseArgs(argv);
  if (cmd === 'import-research') return cmdImportResearch(flags);
  if (cmd === 'export') return cmdExport(flags);
  if (cmd === 'label-map') return cmdLabelMap(flags);
  if (cmd === 'eval') return cmdEval(flags);
  if (cmd === 'run') {
    if (str(flags, 'pdf') === null) return refuse('run needs --pdf');
    const code = await cmdExport(flags);
    if (code !== 0) return code;
    return cmdEval(new Map([['book', bookKey(flags)], ['mode', 'both']]));
  }
  console.error('usage: npm run harness -- import-research | export | label-map | eval | run (see scripts/region-harness.ts)');
  return 3;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      // Fixed text only: our own errors start with "harness:"; anything else is reported by name.
      const msg = err instanceof Error && err.message.startsWith('harness:') ? err.message : `harness: failed (${err instanceof Error ? err.name : 'error'})`;
      console.error(msg);
      process.exitCode = 3;
    },
  );
}
