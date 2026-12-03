// #336 Phase 1: pure region-classification harness core (plan .omc/02_plans/issue-336.md). Each title states an
// expected value computed by hand from a tiny synthetic example, never from running the code. Fixtures are invented
// [EXAMPLE] data; no RTG text. Coordinates: research points in, integer tenths of a point out.
// Naming (milestone note 3): `repoRoot` is the fake repository root; `<root>` is the harness root
// `<repoRoot>/.omc/region-harness`.
import fs from 'fs';
import path from 'path';
import { getDataDir } from '../../../utils/dataDir.js';
import { researchBboxToTenths, researchLineToTextLine, researchPageSize, toTenths } from './units.js';
import {
  coarseOf,
  fineClassOfRule,
  mergeGoldLabel,
  nullFeaturesBucket,
  parseLabelsJsonl,
  RULE_WORDS,
} from './labels.js';
import { confusion, matchRegions, perBook } from './metrics.js';
import {
  assertCropTargets,
  assertHarnessWritePath,
  harnessJoin,
  companionsDir,
  copyPdfIntoTmp,
  ensureHarnessDir,
  ensureHarnessRoot,
  HarnessRefusal,
  isBookKey,
  isHarnessName,
  isRegionId,
  readRegularFile,
  writeHarnessFile,
} from './paths.js';
import type { Located } from './types.js';

describe('units (points -> tenths)', () => {
  const line = { x: 5, y: 7, w: 10.25, h: 2, t: 'AB C', size: 9.5, weight: 'bold', wmode: 0 };

  it('toTenths(12.34) is 123 and toTenths(7.25) is 73 (Math.round of points x 10)', () => {
    expect(toTenths(12.34)).toBe(123);
    expect(toTenths(7.25)).toBe(73);
  });

  it('researchBboxToTenths({x0:10.04,x1:20.06,y0:30,y1:40.2}) is [100, 300, 201, 402] as [l, t, r, b]', () => {
    expect(researchBboxToTenths({ x0: 10.04, x1: 20.06, y0: 30, y1: 40.2 })).toEqual([100, 300, 201, 402]);
  });

  it('researchLineToTextLine({x:5,y:7,w:10.25,h:2,t:"AB C",size:9.5,weight:"bold",wmode:0}, seq 4) has bbox [50, 70, 153, 90], seq 4, dir 0, hidden 0', () => {
    const tl = researchLineToTextLine(line, 4);
    expect(tl.bbox).toEqual([50, 70, 153, 90]);
    expect(tl.seq).toBe(4);
    expect(tl.dir).toBe(0);
    expect(tl.hidden).toBe(0);
    expect(tl.text).toBe('AB C');
  });

  // A2: one run per character including the space, n = 4, box x0 50, x1 153 (width 103). Run k starts at
  // 50 + round(k*103/4): k=0 50, k=1 50+round(25.75)=76, k=2 50+round(51.5)=102, k=3 50+round(77.25)=127, k=4 153.
  it('the same line gets 4 synthetic runs A,B,space,C: [50-76], [76-102], [102-127], [127-153], c of run index 2 (0-based) is " ", size 95, baseline 90, flags 1', () => {
    const chars = researchLineToTextLine(line, 4).chars!;
    expect(chars.map((c) => c.c)).toEqual(['A', 'B', ' ', 'C']);
    expect(chars.map((c) => [c.x0, c.x1])).toEqual([[50, 76], [76, 102], [102, 127], [127, 153]]);
    expect(chars[2].c).toBe(' ');
    for (const c of chars) {
      expect(c.size).toBe(95);
      expect(c.baseline).toBe(90);
      expect(c.flags).toBe(1);
    }
  });

  it('a line with wmode 1 gets dir 1 and keeps its text', () => {
    const tl = researchLineToTextLine({ ...line, t: '[EXAMPLE] side', wmode: 1 }, 0);
    expect(tl.dir).toBe(1);
    expect(tl.text).toBe('[EXAMPLE] side');
  });

  it('researchPageSize({W:612,H:792}) is [6120, 7920] in tenths (A2 pageSize)', () => {
    expect(researchPageSize({ W: 612, H: 792 })).toEqual([6120, 7920]);
  });
});

describe('label vocabulary', () => {
  it('mergeGoldLabel maps heading -> label, caption -> label, prose -> prose', () => {
    expect(mergeGoldLabel('heading')).toBe('label');
    expect(mergeGoldLabel('caption')).toBe('label');
    expect(mergeGoldLabel('prose')).toBe('prose');
  });

  it('mergeGoldLabel throws on a word outside the research vocabulary ("banner")', () => {
    expect(() => mergeGoldLabel('banner')).toThrow();
  });

  it('fineClassOfRule maps short -> label, long_lines -> prose, form -> form, boilerplate -> furniture, markers_only -> furniture, grid -> table', () => {
    expect(fineClassOfRule('short')).toBe('label');
    expect(fineClassOfRule('long_lines')).toBe('prose');
    expect(fineClassOfRule('form')).toBe('form');
    expect(fineClassOfRule('boilerplate')).toBe('furniture');
    expect(fineClassOfRule('markers_only')).toBe('furniture');
    expect(fineClassOfRule('grid')).toBe('table');
  });

  it('fineClassOfRule throws on the research spelling "stat-sig" (production uses stat_sig)', () => {
    expect(() => fineClassOfRule('stat-sig')).toThrow();
    expect(fineClassOfRule('stat_sig')).toBe('stat_block');
  });

  it('fineClassOfRule covers all 13 rule words that classify.ts returns', () => {
    const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'classify.ts'), 'utf8');
    const words = [...src.matchAll(/rule: '([a-z_]+)'/g)].map((m) => m[1]);
    const unique = [...new Set(words)].sort();
    expect(unique).toHaveLength(13);
    expect([...RULE_WORDS].sort()).toEqual(unique);
    for (const w of unique) expect(() => fineClassOfRule(w)).not.toThrow();
  });

  it('coarseOf maps prose, label and form to text, and map to map', () => {
    expect(coarseOf('prose')).toBe('text');
    expect(coarseOf('label')).toBe('text');
    expect(coarseOf('form')).toBe('text');
    expect(coarseOf('map')).toBe('map');
  });

  it('parseLabelsJsonl rejects a duplicate id with an error naming line 2 and not the row content', () => {
    const text = '{"id":"ex:1:0","label":"prose"}\n{"id":"ex:1:0","label":"[EXAMPLE]"}\n';
    let message = '';
    try {
      parseLabelsJsonl(text);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/line 2/);
    expect(message).not.toContain('ex:1:0');
    expect(message).not.toContain('[EXAMPLE]');
  });
});

describe('null-features bucket (compose report with features null)', () => {
  it('nullFeaturesBucket("no_text") is "art" and nullFeaturesBucket("error") is "error"', () => {
    expect(nullFeaturesBucket('no_text')).toBe('art');
    expect(nullFeaturesBucket('error')).toBe('error');
  });

  it('nullFeaturesBucket("table_high") throws (features are never null for a rendered region)', () => {
    expect(() => nullFeaturesBucket('table_high')).toThrow();
  });
});

describe('region matching (page + bbox tolerance, one to one)', () => {
  // labelled: L1 p3 [100,100,200,200], L2 p3 [400,400,500,500], L3 p4 [100,100,200,200]
  // produced: P1 p3 [105,98,203,201] (max edge delta 5), P2 p3 [425,400,500,500] (delta 25), P3 p5 [100,100,200,200]
  const labelled: Located[] = [
    { id: 'L1', page: 3, bbox: [100, 100, 200, 200] },
    { id: 'L2', page: 3, bbox: [400, 400, 500, 500] },
    { id: 'L3', page: 4, bbox: [100, 100, 200, 200] },
  ];
  const produced: Located[] = [
    { id: 'P1', page: 3, bbox: [105, 98, 203, 201] },
    { id: 'P2', page: 3, bbox: [425, 400, 500, 500] },
    { id: 'P3', page: 5, bbox: [100, 100, 200, 200] },
  ];

  it('tolerance 20 matches L1 -> P1 only: matched 1, unmatched labels 2 (L2, L3), unmatched regions 2 (P2, P3)', () => {
    const m = matchRegions(labelled, produced, 20);
    expect(m.pairs.map((p) => [p.labelled, p.produced])).toEqual([['L1', 'P1']]);
    expect(m.unmatchedLabels).toEqual(['L2', 'L3']);
    expect(m.unmatchedRegions).toEqual(['P2', 'P3']);
  });

  it('two labelled regions at delta 3 and 8 from one produced region: the delta-3 one matches, the other is unmatched', () => {
    const m = matchRegions(
      [
        { id: 'A', page: 1, bbox: [108, 100, 200, 200] },
        { id: 'B', page: 1, bbox: [103, 100, 200, 200] },
      ],
      [{ id: 'P', page: 1, bbox: [100, 100, 200, 200] }],
      20,
    );
    expect(m.pairs.map((p) => [p.labelled, p.produced, p.delta])).toEqual([['B', 'P', 3]]);
    expect(m.unmatchedLabels).toEqual(['A']);
    expect(m.unmatchedRegions).toEqual([]);
  });
});

describe('metrics', () => {
  // gold->pred: a->a x3, a->b x1, b->b x2, c->a x1, c->c x1 (8 rows, 6 correct)
  const rows = [
    ...Array.from({ length: 3 }, () => ({ gold: 'a', pred: 'a' })),
    { gold: 'a', pred: 'b' },
    { gold: 'b', pred: 'b' },
    { gold: 'b', pred: 'b' },
    { gold: 'c', pred: 'a' },
    { gold: 'c', pred: 'c' },
  ];

  it('confusion accuracy is 0.75 (6/8)', () => {
    const c = confusion(rows);
    expect(c.n).toBe(8);
    expect(c.correct).toBe(6);
    expect(c.accuracy).toBe(0.75);
  });

  it('per-class precision/recall: a 0.75/0.75, b 0.667/1.0, c 1.0/0.5', () => {
    const p = confusion(rows).perClass;
    expect(p.a.precision).toBeCloseTo(0.75, 3);
    expect(p.a.recall).toBeCloseTo(0.75, 3);
    expect(p.b.precision).toBeCloseTo(0.667, 3);
    expect(p.b.recall).toBeCloseTo(1.0, 3);
    expect(p.c.precision).toBeCloseTo(1.0, 3);
    expect(p.c.recall).toBeCloseTo(0.5, 3);
  });

  it('perBook gives x {ok:2,n:2} and y {ok:1,n:2} for x:(a,a),(b,b) and y:(a,a),(a,b)', () => {
    expect(perBook([
      { book: 'x', gold: 'a', pred: 'a' },
      { book: 'x', gold: 'b', pred: 'b' },
      { book: 'y', gold: 'a', pred: 'a' },
      { book: 'y', gold: 'a', pred: 'b' },
    ])).toEqual({ x: { ok: 2, n: 2 }, y: { ok: 1, n: 2 } });
  });
});

/** A fake repoRoot with `<root>` (= `<repoRoot>/.omc/region-harness`) and an outside dir holding victim.txt. */
function fakeRepo(): { repoRoot: string; root: string; outside: string } {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(getDataDir()), 'harness-'));
  const repoRoot = path.join(base, 'repo');
  const root = path.join(repoRoot, '.omc', 'region-harness');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'victim.txt'), '[EXAMPLE] keep');
  return { repoRoot, root, outside };
}

describe('output path guard (<root> = <repoRoot>/.omc/region-harness only; pdfs/ is read-only input)', () => {
  // Each test builds a fake repoRoot in a temp dir under the per-file DATA_DIR (getDataDir()), with <root>
  // created, plus an outside dir <tmp>/outside/ holding [EXAMPLE] file victim.txt.
  it('assertHarnessWritePath accepts <root>/eval/r.md and returns that resolved path', () => {
    const { repoRoot, root } = fakeRepo();
    fs.mkdirSync(path.join(root, 'eval'));
    const target = path.join(root, 'eval', 'r.md');
    expect(assertHarnessWritePath(repoRoot, target)).toBe(path.resolve(target));
  });

  it('refuses <repoRoot>/pdfs/x.png (pdfs/ is not an output root)', () => {
    const { repoRoot } = fakeRepo();
    fs.mkdirSync(path.join(repoRoot, 'pdfs'));
    expect(() => assertHarnessWritePath(repoRoot, path.join(repoRoot, 'pdfs', 'x.png'))).toThrow();
  });

  it('refuses <root>/../state/x (resolves outside the root)', () => {
    const { repoRoot, root } = fakeRepo();
    fs.mkdirSync(path.join(repoRoot, '.omc', 'state'));
    expect(() => assertHarnessWritePath(repoRoot, `${root}/../state/x`)).toThrow();
  });

  it('refuses <repoRoot>/.omc/region-harness-x/y (prefix without a separator)', () => {
    const { repoRoot } = fakeRepo();
    fs.mkdirSync(path.join(repoRoot, '.omc', 'region-harness-x'));
    expect(() => assertHarnessWritePath(repoRoot, path.join(repoRoot, '.omc', 'region-harness-x', 'y'))).toThrow();
  });

  it('refuses /tmp/x (outside the repo)', () => {
    const { repoRoot } = fakeRepo();
    expect(() => assertHarnessWritePath(repoRoot, '/tmp/x')).toThrow();
  });

  it('refuses <root>/link/r.md when link is a symlink to <tmp>/outside (realpath of parent leaves the root)', () => {
    const { repoRoot, root, outside } = fakeRepo();
    fs.symlinkSync(outside, path.join(root, 'link'));
    expect(() => assertHarnessWritePath(repoRoot, path.join(root, 'link', 'r.md'))).toThrow();
    expect(() => writeHarnessFile(repoRoot, path.join(root, 'link', 'r.md'), '[EXAMPLE] x')).toThrow();
    expect(fs.readdirSync(outside)).toEqual(['victim.txt']);
  });

  it('refuses <root>/r.md when r.md is a symlink to <tmp>/outside/victim.txt; victim.txt still reads "[EXAMPLE] keep"', () => {
    const { repoRoot, root, outside } = fakeRepo();
    fs.symlinkSync(path.join(outside, 'victim.txt'), path.join(root, 'r.md'));
    expect(() => assertHarnessWritePath(repoRoot, path.join(root, 'r.md'))).toThrow();
    expect(() => writeHarnessFile(repoRoot, path.join(root, 'r.md'), '[EXAMPLE] x')).toThrow();
    expect(fs.readFileSync(path.join(outside, 'victim.txt'), 'utf8')).toBe('[EXAMPLE] keep');
  });

  it('refuses <root>/d when d is an existing directory (non-regular final component)', () => {
    const { repoRoot, root } = fakeRepo();
    fs.mkdirSync(path.join(root, 'd'));
    expect(() => assertHarnessWritePath(repoRoot, path.join(root, 'd'))).toThrow();
  });

  it('writeHarnessFile writes "[EXAMPLE] a" to <root>/r.md; the dir then lists exactly ["r.md"] (no temp file left)', () => {
    const { repoRoot, root } = fakeRepo();
    writeHarnessFile(repoRoot, path.join(root, 'r.md'), '[EXAMPLE] a');
    expect(fs.readFileSync(path.join(root, 'r.md'), 'utf8')).toBe('[EXAMPLE] a');
    expect(fs.readdirSync(root)).toEqual(['r.md']);
  });

  it('writeHarnessFile over an existing regular r.md replaces its content with "[EXAMPLE] b" and leaves no temp file', () => {
    const { repoRoot, root } = fakeRepo();
    fs.writeFileSync(path.join(root, 'r.md'), '[EXAMPLE] a');
    writeHarnessFile(repoRoot, path.join(root, 'r.md'), '[EXAMPLE] b');
    expect(fs.readFileSync(path.join(root, 'r.md'), 'utf8')).toBe('[EXAMPLE] b');
    expect(fs.readdirSync(root)).toEqual(['r.md']);
  });
});

describe('input and crop guards (milestone TIER 1 items 4-6)', () => {
  const SHA = 'ab'.repeat(32);

  it('companionsDir accepts a real <root>/b/in and refuses a missing in/ (without creating it) or an in/ symlinked outside', () => {
    const { repoRoot, root, outside } = fakeRepo();
    fs.mkdirSync(path.join(root, 'b', 'in'), { recursive: true });
    expect(companionsDir(repoRoot, 'b')).toBe(path.join(fs.realpathSync(root), 'b', 'in'));
    expect(() => companionsDir(repoRoot, 'c')).toThrow(HarnessRefusal);
    expect(fs.existsSync(path.join(root, 'c', 'in'))).toBe(false);
    fs.mkdirSync(path.join(root, 'd'));
    fs.symlinkSync(outside, path.join(root, 'd', 'in'));
    expect(() => companionsDir(repoRoot, 'd')).toThrow(HarnessRefusal);
  });

  it('readRegularFile reads a regular file and refuses a symlink to [EXAMPLE] victim.txt', () => {
    const { root, outside } = fakeRepo();
    const real = path.join(root, 'real.md');
    fs.writeFileSync(real, '[EXAMPLE] text');
    expect(readRegularFile(real).toString()).toBe('[EXAMPLE] text');
    const link = path.join(root, 'link.md');
    fs.symlinkSync(path.join(outside, 'victim.txt'), link);
    expect(() => readRegularFile(link)).toThrow(HarnessRefusal);
  });

  it('assertCropTargets refuses a symlinked <id>.png.tmp and a non-hex id, and accepts absent or regular targets', () => {
    const { root, outside } = fakeRepo();
    const crops = path.join(root, 'b', 'crops');
    fs.mkdirSync(crops, { recursive: true });
    fs.writeFileSync(path.join(crops, `${SHA}.png`), 'x');
    expect(() => assertCropTargets(crops, [SHA, 'cd'.repeat(32)])).not.toThrow();
    fs.symlinkSync(path.join(outside, 'victim.txt'), path.join(crops, `${SHA}.png.tmp`));
    expect(() => assertCropTargets(crops, [SHA])).toThrow(HarnessRefusal);
    expect(() => assertCropTargets(crops, ['../x'])).toThrow(HarnessRefusal);
  });

  it('assertCropTargets removes a stale <id>.png.tmp hard-linked to [EXAMPLE] victim.txt, leaving the victim unchanged', () => {
    const { root, outside } = fakeRepo();
    const crops = path.join(root, 'b', 'crops');
    fs.mkdirSync(crops, { recursive: true });
    const victim = path.join(outside, 'victim.txt');
    fs.linkSync(victim, path.join(crops, `${SHA}.png.tmp`));
    assertCropTargets(crops, [SHA]);
    expect(fs.existsSync(path.join(crops, `${SHA}.png.tmp`))).toBe(false);
    expect(fs.readFileSync(victim, 'utf8')).toBe('[EXAMPLE] keep');
  });

  it('copyPdfIntoTmp replaces an existing regular tmp PDF but refuses a symlinked target, leaving victim.txt unchanged', () => {
    const { repoRoot, root, outside } = fakeRepo();
    const src = path.join(outside, 'src.pdf');
    fs.writeFileSync(src, '[EXAMPLE] pdf v2');
    fs.mkdirSync(path.join(root, 'tmp'));
    fs.writeFileSync(path.join(root, 'tmp', `${SHA}.pdf`), '[EXAMPLE] pdf v1');
    const target = copyPdfIntoTmp(repoRoot, src, SHA);
    expect(fs.readFileSync(target, 'utf8')).toBe('[EXAMPLE] pdf v2');
    fs.unlinkSync(target);
    fs.symlinkSync(path.join(outside, 'victim.txt'), target);
    expect(() => copyPdfIntoTmp(repoRoot, src, SHA)).toThrow(HarnessRefusal);
    expect(fs.readFileSync(path.join(outside, 'victim.txt'), 'utf8')).toBe('[EXAMPLE] keep');
  });
});

describe('CLI path-part validators and crops dir (A10, Phase 3; pure functions in harness/paths.ts)', () => {
  it('isBookKey refuses "../x" and "a/b" (exit 3 in the CLI)', () => {
    expect(isBookKey('../x')).toBe(false);
    expect(isBookKey('a/b')).toBe(false);
  });

  it('isBookKey accepts "core" and "night-city-2045"', () => {
    expect(isBookKey('core')).toBe(true);
    expect(isBookKey('night-city-2045')).toBe(true);
  });

  it('isHarnessName refuses "../x", "." and ".."', () => {
    expect(isHarnessName('../x')).toBe(false);
    expect(isHarnessName('.')).toBe(false);
    expect(isHarnessName('..')).toBe(false);
  });

  it('isHarnessName refuses "[EXAMPLE]-book.v1" (brackets are outside [A-Za-z0-9._-])', () => {
    expect(isHarnessName('[EXAMPLE]-book.v1')).toBe(false);
  });

  it('isHarnessName accepts "example_book.v1"', () => {
    expect(isHarnessName('example_book.v1')).toBe(true);
  });

  // ensureHarnessDir tests use the same fake repoRoot under the per-file DATA_DIR as the output path guard tests.
  it('ensureHarnessDir accepts an existing real <root>/b/crops/ directory on a re-run (no EEXIST) and returns its path', () => {
    const { repoRoot, root } = fakeRepo();
    const dir = path.join(root, 'b', 'crops');
    expect(ensureHarnessDir(repoRoot, dir)).toBe(dir);
    expect(ensureHarnessDir(repoRoot, dir)).toBe(dir);
  });

  it('ensureHarnessDir refuses <root>/b/crops when crops is a symlink to <tmp>/outside', () => {
    const { repoRoot, root, outside } = fakeRepo();
    fs.mkdirSync(path.join(root, 'b'));
    fs.symlinkSync(outside, path.join(root, 'b', 'crops'));
    expect(() => ensureHarnessDir(repoRoot, path.join(root, 'b', 'crops'))).toThrow();
  });

  it('ensureHarnessDir accepts an existing real <root>/b/ directory on a re-run (no EEXIST) and returns its path', () => {
    const { repoRoot, root } = fakeRepo();
    fs.mkdirSync(path.join(root, 'b'));
    expect(ensureHarnessDir(repoRoot, path.join(root, 'b'))).toBe(path.join(root, 'b'));
  });

  it('ensureHarnessDir accepts an existing real <root>/tmp/ directory on a re-run (no EEXIST) and returns its path', () => {
    const { repoRoot, root } = fakeRepo();
    fs.mkdirSync(path.join(root, 'tmp'));
    expect(ensureHarnessDir(repoRoot, path.join(root, 'tmp'))).toBe(path.join(root, 'tmp'));
  });

  it('ensureHarnessDir refuses <root>/b/x when b is a symlink to <tmp>/outside (deepest existing ancestor leaves the root); <tmp>/outside gains no x', () => {
    const { repoRoot, root, outside } = fakeRepo();
    fs.symlinkSync(outside, path.join(root, 'b'));
    expect(() => ensureHarnessDir(repoRoot, path.join(root, 'b', 'x'))).toThrow();
    expect(fs.readdirSync(outside)).toEqual(['victim.txt']);
  });

  it('isBookKey refuses the reserved names "tmp", "eval" and "research"', () => {
    expect(isBookKey('tmp')).toBe(false);
    expect(isBookKey('eval')).toBe(false);
    expect(isBookKey('research')).toBe(false);
  });

  it('isRegionId refuses "ab12" and a 64-char id holding "g"; accepts "0123456789abcdef" repeated 4 times', () => {
    expect(isRegionId('ab12')).toBe(false);
    expect(isRegionId(`${'0'.repeat(63)}g`)).toBe(false);
    expect(isRegionId('0123456789abcdef'.repeat(4))).toBe(true);
  });
});

describe('harness root creation (milestone note 1)', () => {
  it('ensureHarnessRoot creates <root> on a fresh repoRoot and refuses a <root> that is a symlink to <tmp>/outside', () => {
    const base = fs.mkdtempSync(path.join(fs.realpathSync(getDataDir()), 'harness-root-'));
    const fresh = path.join(base, 'fresh');
    fs.mkdirSync(fresh);
    const root = ensureHarnessRoot(fresh);
    expect(root).toBe(path.join(fresh, '.omc', 'region-harness'));
    expect(fs.lstatSync(root).isDirectory()).toBe(true);

    const linked = path.join(base, 'linked');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(linked, '.omc'), { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(linked, '.omc', 'region-harness'));
    expect(() => ensureHarnessRoot(linked)).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe('harnessJoin (single-segment parts only)', () => {
  it('joins single segments under the base', () => {
    expect(harnessJoin('/base', 'b', 'crops', 'x.png')).toBe(path.join('/base', 'b', 'crops', 'x.png'));
  });
  it.each([['a/b'], ['a\\b'], ['..'], ['.'], [''], ['a\0b']])('refuses the part %j', (part) => {
    expect(() => harnessJoin('/base', 'ok', part)).toThrow(HarnessRefusal);
  });
});

describe('determinism', () => {
  it('no localeCompare, Intl., Date. or Math.random in non-test .ts files under src/main/services/recovery/harness/ (grep is empty)', () => {
    const dir = path.dirname(new URL(import.meta.url).pathname);
    const banned = new RegExp(['locale' + 'Compare', 'Intl' + '\\.', 'Date' + '\\.', 'Math' + '\\.random'].join('|'));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(0);
    // nosemgrep: path-join-resolve-traversal -- test-only; f comes from readdirSync of this test's own directory
    const hits = files.filter((f) => banned.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    expect(hits).toEqual([]);
  });
});
