// Tests for #334 (plan .omc/02_plans/resolved/issue-334.md, iteration 5). Expected values are hand-computed from the
// plan, not from the code. Fixtures are synthetic [EXAMPLE] data: no RTG text.
// "Reference" = chunkSections(sections, { blockNonce: null }) on the same input (fixtures are LF-only, carry no
// separator row of 4+ dashes and no `## Page N` marker unless stated, so the nonce normalisation leaves them unchanged
// and, with no blocks, the reference equals the #273 nonce output). Window advance = 1024 - 150 = 874.
// Budgets (plan Phase 1): N <= 2W + 16; B <= B0 + 19200 + ceil(P/8), B0 = exact UTF-8 bytes of the tables-off window;
// H = f x (chars of built table-chunk strings) + 1024 x max(0, N - W) <= ceil(0.25 x M) + 1048576.
// Prose before a table is [cursor, table.start - 1): the newline before a table is never windowed (iteration 5).
// The "lands elsewhere" stubs moved to MarkdownExtractor.test.ts, codec.test.ts, conversionVersion.test.ts and
// sourcebooks.recovery.test.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DocumentChunker, normalizeNonceSection, TABLE_FALLBACK_WARNING, type RawChunk, type Section } from './chunking.js';

const NONCE = '0123456789abcdef';
const RID = 'ab'.repeat(32);
const LABEL = '[Recovered table, PDF p.3, high confidence]';
const WARN = '[chunking] table chunks over budget; using the window';

const one = (text: string): Section[] => [{ index: 1, text }];
const reference = (sections: Section[]): RawChunk[] => new DocumentChunker().chunkSections(sections, { blockNonce: null });
function nonceRun(sections: Section[], chunker = new DocumentChunker()) {
  const chunks = chunker.chunkSections(sections, { blockNonce: NONCE });
  return { chunks, report: chunker.lastTableReport };
}
function block(lines: string[], regionId = RID): string {
  return [`<!-- dm:block ${NONCE} ${regionId} -->`, ...lines, `<!-- /dm:block ${NONCE} -->`].join('\n');
}
const contents = (chunks: RawChunk[]): string[] => chunks.map((c) => c.content);
const pipeLines = (text: string): string[] => text.split('\n').filter((l) => l.trimStart().startsWith('|'));

/** The pre-#273 window (chunking.ts at 1e9d74f), the reference for null-nonce byte identity. */
function legacyWindow(sections: Section[], chunkSize = 1024, chunkOverlap = 150): RawChunk[] {
  const normalizedTexts = sections.map(s => s.text.replace(/[ \t]{2,}/g, ' '));
  const fullText = normalizedTexts.join('\n');
  if (fullText.trim().length === 0) return [];
  const sectionOffsets: Array<{ start: number; end: number; section: number }> = [];
  let offset = 0;
  for (let i = 0; i < sections.length; i++) {
    const len = normalizedTexts[i].length;
    sectionOffsets.push({ start: offset, end: offset + len, section: sections[i].index });
    offset += len + 1;
  }
  const chunks: RawChunk[] = [];
  let chunkStart = 0;
  while (chunkStart < fullText.length) {
    const chunkEnd = Math.min(chunkStart + chunkSize, fullText.length);
    const content = fullText.slice(chunkStart, chunkEnd);
    let sectionStart = sections[0]?.index ?? 1;
    let sectionEnd = sections[0]?.index ?? 1;
    for (const so of sectionOffsets) {
      if (chunkStart >= so.start && chunkStart < so.end) sectionStart = so.section;
      if (chunkEnd > so.start) sectionEnd = so.section;
    }
    chunks.push({ content, section_start: sectionStart, section_end: sectionEnd, token_count: Math.ceil(content.length / 4) });
    chunkStart += chunkSize - chunkOverlap;
  }
  return chunks;
}

let warnSpy: ReturnType<typeof vi.spyOn> | null = null;
const spyWarn = () => {
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return warnSpy;
};
afterEach(() => {
  warnSpy?.mockRestore();
  warnSpy = null;
});

const TABLE3 = '| Item | Cost |\n|---|---|\n| A | 1 |\n| B | 2 |\n| C | 3 |';

describe('table-aware chunking: basics (#334)', () => {
  it('keeps a small table whole with its caption: 40-char caption line + 3-row table -> exactly one table chunk, equal to caption + "\\n" + table (a single slice: report.H = 1024 x max(0, N - W))', () => {
    const caption = '[EXAMPLE] ' + 'c'.repeat(30);
    expect(caption).toHaveLength(40);
    const { chunks, report } = nonceRun(one(`${caption}\n${TABLE3}`));
    const tables = chunks.filter((c) => c.content.includes('| Item | Cost |'));
    expect(tables).toHaveLength(1);
    expect(tables[0].content).toBe(`${caption}\n${TABLE3}`);
    expect(report!.mode).toBe('captions');
    expect(report!.H).toBe(1024 * Math.max(0, report!.N - report!.W));
    expect(report!.whole).toBe(1);
  });

  it('splits a 3251-char text (caption "[EXAMPLE] Item price list" + 100-row table) on rows: 3 table chunks of 35/35/30 rows, each <= 1200 chars, each starting with the label, "| Item | Cost |", "|---|---|"; report N = 4, W = 4, H = 2182', () => {
    // Prefix 25 + 1 + 15 + 1 + 9 = 51 chars, room 1148; rows "| Item NN | NN [EXAMPLE] cost |" (31 chars), NN = 00-99:
    // 31 + 32 x 34 = 1119 <= 1148 < 1151, so 35 rows per part. Part 1 is a slice (label right before the header);
    // parts 2-3 are built: (51 + 1 + 1119) + (51 + 1 + 959) = 1171 + 1011 = 2182 (f = 1). N = 1 caption window + 3.
    const label = '[EXAMPLE] Item price list';
    const rows = Array.from({ length: 100 }, (_, i) => `| Item ${String(i).padStart(2, '0')} | ${String(i).padStart(2, '0')} [EXAMPLE] cost |`);
    expect(rows[0]).toHaveLength(31);
    const text = [label, '| Item | Cost |', '|---|---|', ...rows].join('\n');
    expect(text).toHaveLength(3251);
    const { chunks, report } = nonceRun(one(text));
    const parts = chunks.filter((c) => c.content.includes('| Item | Cost |'));
    expect(parts.map((p) => p.content.split('\n').length - 3)).toEqual([35, 35, 30]);
    const seen: string[] = [];
    for (const p of parts) {
      expect(p.content.length).toBeLessThanOrEqual(1200);
      const lines = p.content.split('\n');
      expect(lines.slice(0, 3)).toEqual([label, '| Item | Cost |', '|---|---|']);
      seen.push(...lines.slice(3));
    }
    expect(seen).toEqual(rows);
    expect(report).toMatchObject({ mode: 'captions', N: 4, W: 4, H: 2182, split: 1 });
  });

  it('keeps table lines out of the prose window: 2000 prose + table + 2000 prose -> no window chunk holds a table line, 1 table chunk', () => {
    const prose = (seed: string) => Array.from({ length: 400 }, (_, i) => `${seed}${i} `).join('').slice(0, 2000);
    const text = `${prose('[EXAMPLE] alpha ')}\n${TABLE3}\n${prose('[EXAMPLE] omega ')}`;
    const { chunks } = nonceRun(one(text));
    const withPipes = chunks.filter((c) => pipeLines(c.content).length > 0);
    expect(withPipes).toHaveLength(1);
    expect(withPipes[0].content).toBe(TABLE3);
    expect(chunks.length).toBeGreaterThan(5);
  });

  it('never starts or ends a chunk mid-row: every trimmed chunk line starting with "|" equals a trimmed (compacted) input row', () => {
    const big = Array.from({ length: 60 }, (_, i) => `| [EXAMPLE] row ${i} | ${'v'.repeat(30)} | ${i} |`);
    const parts = [
      '[EXAMPLE] Intro paragraph about gear.',
      '| Name | Value |', '|------|-------|', '| one | 1 |', '| two | 2 |',
      'Middle prose. '.repeat(90),
      '[EXAMPLE] Big table',
      '| Name | Notes | N |', '|---|---|---|', ...big,
      'Tail prose. '.repeat(50),
    ];
    const text = parts.join('\n');
    const inputRows = new Set(pipeLines(text).map((l) => l.trim().replace(/^(\|(?:-+\|)+)$/, (r) => r.replace(/-{3,}/g, '---'))));
    const { chunks } = nonceRun(one(text));
    let tableLines = 0;
    for (const c of chunks) {
      for (const line of pipeLines(c.content)) {
        expect(inputRows.has(line.trim())).toBe(true);
        tableLines++;
      }
    }
    expect(tableLines).toBeGreaterThan(64);
    expect(chunks.some((c) => c.content.includes('|---|---|\n| one | 1 |'))).toBe(true);
  });

  it('leaves blockNonce null input byte-identical to the legacy window, tables, CRLF and long separators included', () => {
    const sections: Section[] = [
      { index: 1, text: '# [EXAMPLE] Title\r\n' + 'Lorem   ipsum '.repeat(120) },
      { index: 2, text: '## Page 3\r\nCaption\r\n| a  | b |\r\n|------|-----|\r\n| 1 | 2 |\r\n' + 'x'.repeat(2000) },
      { index: 3, text: '| a | b |\n|---|---|\n| 3 | 4 |' },
    ];
    const expected = legacyWindow(sections);
    expect(new DocumentChunker().chunkSections(sections, { blockNonce: null })).toEqual(expected);
    expect(new DocumentChunker().chunkSections(sections)).toEqual(expected);
  });

  it('limits the caption to whole trailing lines of at most 300 chars: five 100-char lines -> the last 2 lines (201 chars; 3 lines = 302)', () => {
    const lines = Array.from({ length: 5 }, (_, i) => `[EXAMPLE] line ${i} `.padEnd(100, 'z'));
    const { chunks } = nonceRun(one([...lines, TABLE3].join('\n')));
    const table = chunks.filter((c) => c.content.includes('| Item | Cost |'));
    expect(table).toHaveLength(1);
    expect(table[0].content).toBe([lines[3], lines[4], TABLE3].join('\n'));
  });

  it('starts the caption at its first non-blank line and keeps blank lines before the table: "Cap\\n\\n| a | b |\\n|---|---|\\n| 1 | 2 |" -> table chunk equal to the whole text', () => {
    const text = 'Cap\n\n| a | b |\n|---|---|\n| 1 | 2 |';
    const { chunks } = nonceRun(one(text));
    expect(contents(chunks)).toEqual(['Cap\n', text]);
  });

  it('stops the caption scan at a "|" line: a 2-line pipe run that is prose ("| a |" / "| b |") right before a table is not in its caption -> caption empty', () => {
    const text = 'Intro\n| a |\n| b |\n\n| x | y |\n|---|---|\n| 1 | 2 |';
    const { chunks } = nonceRun(one(text));
    expect(contents(chunks)).toEqual(['Intro\n| a |\n| b |\n', '| x | y |\n|---|---|\n| 1 | 2 |']);
  });

  it('leaves a table needing a split with a 700-char header row and 2000 chars of rows (prefix > 600) to the window: output equals the reference', () => {
    const header = '| [EXAMPLE] ' + 'h'.repeat(686) + ' |';
    expect(header).toHaveLength(700);
    const rows = Array.from({ length: 20 }, (_, i) => `| r${String(i).padStart(2, '0')} ` + 'a'.repeat(93) + ' |');
    expect(rows.join('\n').length).toBeGreaterThanOrEqual(2000);
    const text = ['Intro.', header, '|---|', ...rows].join('\n');
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(text));
    expect(chunks).toEqual(reference(one(text)));
    expect(report).toMatchObject({ mode: 'captions', leftToWindow: 1, whole: 0, split: 0 });
    expect(warns).not.toHaveBeenCalled();
  });

  it('keeps a recovered block unchanged next to a native table: block chunk as before (region_ids [id]), table chunk without region_ids', () => {
    const inner = [LABEL, '| K | V |', '|---|---|', '| a | 1 |'];
    const md = ['## Page 3', 'Intro.', block(inner), '| Name | Cost |', '|---|---|', '| Alpha | 10 |', 'Outro.'].join('\n');
    const { chunks } = nonceRun(one(md));
    expect(chunks.map((c) => [c.content, c.region_ids])).toEqual([
      ['## Page 3\nIntro.\n', undefined],
      [inner.join('\n'), [RID]],
      ['| Name | Cost |\n|---|---|\n| Alpha | 10 |', undefined],
      ['Outro.', undefined],
    ]);
  });
});

describe('table-aware chunking: nonce normalisation (#334)', () => {
  it('normalises nonce text only: "alpha\\r\\nbeta\\r\\n|-----|-----|\\r\\n" -> nonce: 1 window chunk "alpha\\nbeta\\n|---|---|\\n"; null: 1 chunk equal to the input', () => {
    const text = 'alpha\r\nbeta\r\n|-----|-----|\r\n';
    expect(contents(nonceRun(one(text)).chunks)).toEqual(['alpha\nbeta\n|---|---|\n']);
    expect(contents(reference(one(text)))).toEqual([text]);
  });

  it('chunkRecoveredBlock parity: a block whose inner has "|----------|-----|" gives the same chunks as #273 (compaction is idempotent)', () => {
    const inner = [LABEL, '| Name | Cost |', '|----------|-----|', '| Alpha | 10 |'];
    const expected = [LABEL, '| Name | Cost |', '|---|---|', '| Alpha | 10 |'].join('\n');
    const chunker = new DocumentChunker();
    expect(chunker.chunkSections(one(block(inner)), { blockNonce: NONCE })).toEqual([
      { content: expected, section_start: 1, section_end: 1, token_count: Math.ceil(expected.length / 4), region_ids: [RID] },
    ]);
    // Split block: every part repeats the label and the compacted header; rows once, in order.
    const rows = Array.from({ length: 60 }, (_, i) => `| item-${i} | ${'q'.repeat(30)} |`);
    const parts = chunker.chunkSections(one(block([LABEL, '| Item | Notes |', '|--------|--------|', ...rows])), { blockNonce: NONCE });
    expect(parts.length).toBeGreaterThan(1);
    const seen: string[] = [];
    for (const p of parts) {
      expect(p.region_ids).toEqual([RID]);
      const lines = p.content.split('\n');
      expect(lines.slice(0, 3)).toEqual([LABEL, '| Item | Notes |', '|---|---|']);
      seen.push(...lines.slice(3));
    }
    expect(seen).toEqual(rows);
  });

  it('is linear on hostile separator-like lines: 1000 lines of "|" + "-".repeat(2000) + "x" under a nonce chunk in < 500 ms and equal the reference', () => {
    const text = Array.from({ length: 1000 }, () => '|' + '-'.repeat(2000) + 'x').join('\n');
    const t0 = performance.now();
    const { chunks } = nonceRun(one(text));
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(500);
    expect(chunks).toEqual(reference(one(text)));
  });

  it('guarded no-op: normalizeNonceSection returns the identical string object (Object.is) for already-normal text: "[EXAMPLE] a\\n| a | b |\\n|---|---|\\n| 1 | 2 |" and the padded 3-dash row "| --- | --- |"; it returns a new, normalised string for "x\\r\\n| ---- |\\r" -> "x\\n| --- |", and applying it twice equals applying it once (iteration 5, item 1a)', () => {
    // Built at run time (a non-literal string), so identity means "no copy", not literal interning.
    const normal = ['[EXAMPLE] a', '| a | b |', '|---|---|', '| 1 | 2 |'].join('\n');
    expect(Object.is(normalizeNonceSection(normal), normal)).toBe(true);
    const padded = ['| --- | --- |'].join('');
    expect(Object.is(normalizeNonceSection(padded), padded)).toBe(true);
    const raw = 'x\r\n| ---- |\r';
    const once = normalizeNonceSection(raw);
    expect(once).toBe('x\n| --- |');
    expect(normalizeNonceSection(once)).toBe(once);
  });

  it('linear on a long carriage-return run: "\\r" x 200000 + "x\\r" normalises to "\\r" x 200000 + "x" in under 50 ms (security run-1, CWE-1333)', () => {
    const run = '\r'.repeat(200000);
    const t0 = performance.now();
    const out = normalizeNonceSection(run + 'x\r');
    const ms = performance.now() - t0;
    expect(out).toBe(run + 'x');
    expect(ms).toBeLessThan(50);
  });

  it('a single 4M-char separator-shaped line ("|" + "-|" x 2000000) does not throw in normalizeNonceSection or a nonce chunkSections run, is kept unchanged, and a normal 4-dash separator in the same text is still compacted (security run-2 hardening: regexp stack overflow at about 1.6M repeats)', () => {
    const huge = '|' + '-|'.repeat(2_000_000);
    const text = ['[EXAMPLE] t', '| a | b |', '|----|----|', '| 1 | 2 |', huge].join('\n');
    const out = normalizeNonceSection(text);
    expect(out.split('\n')[2]).toBe('|---|---|');
    expect(out.split('\n')[4]).toBe(huge);
    expect(() => nonceRun(one(text))).not.toThrow();
    expect(() => nonceRun(one('[EXAMPLE] t\n| a |\n' + huge + '\n| 1 |'))).not.toThrow();
    const wide = '|' + '----|'.repeat(1_000_000);
    expect(normalizeNonceSection('[EXAMPLE] t\n' + wide)).toBe('[EXAMPLE] t\n' + wide);
  });

  it('idempotent on repeated carriage returns before a line end: "[EXAMPLE] a\\r\\r\\nb\\r\\r" -> "[EXAMPLE] a\\nb" in one pass, and a second pass changes nothing (verifier, Step 7)', () => {
    const raw = '[EXAMPLE] a\r\r\nb\r\r';
    const once = normalizeNonceSection(raw);
    expect(once).toBe('[EXAMPLE] a\nb');
    expect(normalizeNonceSection(once)).toBe(once);
  });

  it('TIER 1 item 1 (CWE-1333): normalizeNonceSection is linear on hostile separator-like input (< 200 ms each) and equals a per-line reference', () => {
    const perLine = (t: string): string => t.split('\n').map((l) => (/^[ \t]*\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/.test(l) && /-{4}/.test(l)
      ? l.replace(/-{3,}/g, '---') : l)).join('\n');
    const inputs = [
      '|' + '-'.repeat(1 << 20) + 'x',
      '|' + '----|'.repeat(200000) + 'x',
      ('|' + '-'.repeat(5000) + ' x\n').repeat(200),
      // Changing rows mixed in: compaction must still happen.
      ('|' + '-'.repeat(5000) + '|\n| a |\n').repeat(200),
    ];
    for (const input of inputs) {
      const t0 = performance.now();
      const out = normalizeNonceSection(input);
      expect(performance.now() - t0).toBeLessThan(200);
      expect(out).toBe(perLine(input));
    }
    // Already-compact rows and non-separator lines stay unchanged.
    expect(normalizeNonceSection('| --- | :---: |\n|---|\n| a ---- b |')).toBe('| --- | :---: |\n|---|\n| a ---- b |');
    expect(normalizeNonceSection(' |------|:-----:|')).toBe(' |---|:---:|');
  });

  it('resets lastTableReport at the start of every call: after a nonce call (report set), a blockNonce null call and a no-opts call leave lastTableReport === null (iteration 5, item 5)', () => {
    const chunker = new DocumentChunker();
    chunker.chunkSections(one(`Cap\n${TABLE3}`), { blockNonce: NONCE });
    expect(chunker.lastTableReport).not.toBeNull();
    chunker.chunkSections(one(`Cap\n${TABLE3}`), { blockNonce: null });
    expect(chunker.lastTableReport).toBeNull();
    chunker.chunkSections(one(`Cap\n${TABLE3}`), { blockNonce: NONCE });
    expect(chunker.lastTableReport).not.toBeNull();
    chunker.chunkSections(one(`Cap\n${TABLE3}`));
    expect(chunker.lastTableReport).toBeNull();
  });

  it('heapProbe is per call: a nonce call with opts.heapProbe calls it exactly once with no arguments; a later call on the same chunker without heapProbe calls nothing; a null-nonce call with heapProbe calls it once (iteration 5, item 5)', () => {
    const chunker = new DocumentChunker();
    const probe = vi.fn();
    chunker.chunkSections(one(`Cap\n${TABLE3}`), { blockNonce: NONCE, heapProbe: probe });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith();
    chunker.chunkSections(one(`Cap\n${TABLE3}`), { blockNonce: NONCE });
    expect(probe).toHaveBeenCalledTimes(1);
    const probe2 = vi.fn();
    chunker.chunkSections(one(`Cap\n${TABLE3}`), { blockNonce: null, heapProbe: probe2 });
    expect(probe2).toHaveBeenCalledTimes(1);
    expect(probe2).toHaveBeenCalledWith();
  });
});

describe('table-aware chunking: minimum structure (#334)', () => {
  it('treats bare pipe lines as prose: "x\\n|\\n|\\ny" under a nonce equals the reference (1 chunk)', () => {
    const { chunks } = nonceRun(one('x\n|\n|\ny'));
    expect(chunks).toEqual(reference(one('x\n|\n|\ny')));
    expect(chunks).toHaveLength(1);
  });

  it('treats a run of 2-pipe lines without a separator as prose: "x\\n| a |\\n| b |\\ny" equals the reference (1 chunk)', () => {
    const { chunks } = nonceRun(one('x\n| a |\n| b |\ny'));
    expect(chunks).toEqual(reference(one('x\n| a |\n| b |\ny')));
    expect(chunks).toHaveLength(1);
  });

  it('accepts 2 rows of >= 3 pipes with no separator as a headerless table: "Intro.\\n| a | b |\\n| c | d |\\nOutro." -> table chunk "Intro.\\n| a | b |\\n| c | d |"', () => {
    const { chunks } = nonceRun(one('Intro.\n| a | b |\n| c | d |\nOutro.'));
    expect(contents(chunks)).toEqual(['Intro.', 'Intro.\n| a | b |\n| c | d |', 'Outro.']);
  });

  it('repeats only the label on a split headerless table: caption "[EXAMPLE] List", 100 rows "| r NN | v NN |" (1599 chars) -> every part starts with "[EXAMPLE] List" and part 2 line 2 is not row 00', () => {
    const rows = Array.from({ length: 100 }, (_, i) => `| r ${String(i).padStart(2, '0')} | v ${String(i).padStart(2, '0')} |`);
    expect(rows.join('\n')).toHaveLength(1599);
    const { chunks } = nonceRun(one(['[EXAMPLE] List', ...rows].join('\n')));
    const parts = chunks.filter((c) => c.content.includes('| r '));
    expect(parts).toHaveLength(2);
    for (const p of parts) {
      expect(p.content.startsWith('[EXAMPLE] List\n| r ')).toBe(true);
      expect(p.content.length).toBeLessThanOrEqual(1200);
    }
    expect(parts[1].content.split('\n')[1]).not.toBe(rows[0]);
    expect(parts.flatMap((p) => p.content.split('\n').slice(1))).toEqual(rows);
  });

  it('empty prefix (headerless, no label) gives plain slices: "## Page 1\\n" + 2400 lines alternating "| | |" / "|||" (run 11999 chars) -> 1 window chunk "## Page 1" (prose ends at table.start - 1) + 10 table chunks of 1199 chars (240 lines each, room 1200), none starting with "\\n", each === a fullText slice; report N = 11, W = 14, H = 0, mode "captions" (iteration 4, advisory 2)', () => {
    const run = Array.from({ length: 2400 }, (_, i) => (i % 2 === 0 ? '| | |' : '|||')).join('\n');
    expect(run).toHaveLength(11999);
    const text = `## Page 1\n${run}`;
    const { chunks, report } = nonceRun(one(text));
    expect(chunks[0].content).toBe('## Page 1');
    const parts = chunks.slice(1);
    expect(parts).toHaveLength(10);
    let pos = 10;
    for (const p of parts) {
      expect(p.content).toHaveLength(1199);
      expect(p.content.split('\n')).toHaveLength(240);
      expect(p.content.startsWith('\n')).toBe(false);
      expect(p.content).toBe(text.slice(pos, pos + 1199));
      pos += 1200;
    }
    expect(report).toMatchObject({ mode: 'captions', N: 11, W: 14, H: 0 });
  });
});

describe('table-aware chunking: header carry-over across page breaks (#334)', () => {
  const S1 = '## Page 1\n[EXAMPLE] Gear table\n| Item | Cost |\n|---|---|\n| A | 1 |\n| B | 2 |';
  const S2 = '## Page 2\n| C | 3 |\n| D | 4 |\nAfter text.';
  const two = (a: string, b: string): Section[] => [{ index: 1, text: a }, { index: 2, text: b }];

  it('carries the header (T3 is tried before T2): section 2 table chunk = "| Item | Cost |\\n|---|---|\\n| C | 3 |\\n| D | 4 |", section_start = section_end = 2, pdf_page_start = pdf_page_end = 2', () => {
    const { chunks, report } = nonceRun(two(S1, S2));
    const carried = chunks.find((c) => c.content.includes('| C | 3 |'))!;
    expect(carried.content).toBe('| Item | Cost |\n|---|---|\n| C | 3 |\n| D | 4 |');
    expect([carried.section_start, carried.section_end, carried.pdf_page_start, carried.pdf_page_end]).toEqual([2, 2, 2, 2]);
    expect(report).toMatchObject({ carried: 1, whole: 1 });
  });

  it('does not carry when the cell count differs: section 2 rows "| C | 3 | x |" / "| D | 4 | y |" -> chunk "| C | 3 | x |\\n| D | 4 | y |" (headerless T2 table)', () => {
    const { chunks } = nonceRun(two(S1, '## Page 2\n| C | 3 | x |\n| D | 4 | y |\nAfter text.'));
    expect(chunks.find((c) => c.content.includes('| C | 3 | x |'))!.content).toBe('| C | 3 | x |\n| D | 4 | y |');
  });

  it('does not carry when prose follows the page-1 table ("Note." after "| B | 2 |"): section 2 rows "| C | 3 |" / "| D | 4 |" form a headerless table without "| Item | Cost |"', () => {
    const { chunks } = nonceRun(two(`${S1}\nNote.`, S2));
    expect(chunks.find((c) => c.content.includes('| C | 3 |'))!.content).toBe('| C | 3 |\n| D | 4 |');
  });

  it('carried prefix is header + separator only, and a recovered block clears lastTable: the T3 chunk above contains no "[EXAMPLE] Gear table"; with a recovered block between "## Page 2" and "| C | 3 |" the run is a headerless T2 chunk "| C | 3 |\\n| D | 4 |" without "| Item | Cost |" (iteration 4, advisory 5)', () => {
    const carried = nonceRun(two(S1, S2)).chunks.find((c) => c.content.includes('| C | 3 |'))!;
    expect(carried.content).not.toContain('[EXAMPLE] Gear table');
    const withBlock = `## Page 2\n${block([LABEL, '| K | V |'])}\n| C | 3 |\n| D | 4 |\nAfter text.`;
    const { chunks } = nonceRun(two(S1, withBlock));
    const t2 = chunks.find((c) => c.content.includes('| C | 3 |'))!;
    expect(t2.content).toBe('| C | 3 |\n| D | 4 |');
    expect(t2.region_ids).toBeUndefined();
  });

  it('does not carry when the page-2 run has its own separator: "| Name | Qty |\\n|---|---|\\n| C | 3 |" -> its own header, no "| Item | Cost |"', () => {
    const { chunks } = nonceRun(two(S1, '## Page 2\n| Name | Qty |\n|---|---|\n| C | 3 |'));
    expect(chunks.find((c) => c.content.includes('| C | 3 |'))!.content).toBe('| Name | Qty |\n|---|---|\n| C | 3 |');
  });
});

describe('table-aware chunking: edges (#334)', () => {
  it('table at document start: "| a | b |\\n|---|---|\\n| 1 | 2 |\\nText." -> chunk 0 = "| a | b |\\n|---|---|\\n| 1 | 2 |" (no caption, no label)', () => {
    const { chunks } = nonceRun(one('| a | b |\n|---|---|\n| 1 | 2 |\nText.'));
    expect(contents(chunks)).toEqual(['| a | b |\n|---|---|\n| 1 | 2 |', 'Text.']);
  });

  it('table at document end with no trailing newline: last chunk ends with the last row; no empty or blank tail chunk', () => {
    const { chunks } = nonceRun(one(`Intro text.\n\n${TABLE3}`));
    expect(chunks[chunks.length - 1].content.endsWith('| C | 3 |')).toBe(true);
    for (const c of chunks) expect(c.content.trim().length).toBeGreaterThan(0);
  });

  it('table right after a recovered block: caption empty (the block text is never a caption), block chunk unchanged', () => {
    const inner = [LABEL, 'line one', 'line two'];
    const { chunks } = nonceRun(one(`${block(inner)}\n${TABLE3}`));
    expect(chunks.map((c) => [c.content, c.region_ids])).toEqual([[inner.join('\n'), [RID]], [TABLE3, undefined]]);
  });

  it('section ending with a table: table chunk section_start = section_end = that section; next section starts a new window chunk', () => {
    const sections: Section[] = [
      { index: 1, text: '## Page 1\nText one.\n| a | b |\n|---|---|\n| 1 | 2 |' },
      { index: 2, text: '## Page 2\nMore text.' },
    ];
    const { chunks } = nonceRun(sections);
    expect(chunks.map((c) => [c.content, c.section_start, c.section_end])).toEqual([
      ['## Page 1\nText one.', 1, 1],
      ['Text one.\n| a | b |\n|---|---|\n| 1 | 2 |', 1, 1],
      ['## Page 2\nMore text.', 2, 2],
    ]);
  });

  it('leading-space rows (" | a | b |", " |---|---|"): detected as a table; trimmed chunk lines equal the trimmed compacted input rows', () => {
    const { chunks } = nonceRun(one('Intro.\n | a | b |\n |-----|-----|\n | 1 | 2 |\nOutro.'));
    expect(chunks).toHaveLength(3);
    expect(chunks[1].content.split('\n').map((l) => l.trim())).toEqual(['Intro.', '| a | b |', '|---|---|', '| 1 | 2 |']);
  });

  it('CRLF: "Caption\\r\\n| a | b |\\r\\n|-----|-----|\\r\\n| 1 | 2 |\\r\\n" -> table chunk "Caption\\n| a | b |\\n|---|---|\\n| 1 | 2 |"', () => {
    const { chunks } = nonceRun(one('Caption\r\n| a | b |\r\n|-----|-----|\r\n| 1 | 2 |\r\n'));
    expect(contents(chunks)).toEqual(['Caption', 'Caption\n| a | b |\n|---|---|\n| 1 | 2 |']);
  });
});

describe('table-aware chunking: budgets and fallback (#334)', () => {
  // Byte tier-2 fixture: 600 units of a 300-char caption line + a 572-char table.
  const tier2 = (): string => {
    const caption = '[EXAMPLE] ' + 'c'.repeat(290);
    const table = '| Item | Cost |\n|---|---|\n| ' + 'a'.repeat(542) + ' |';
    expect(caption).toHaveLength(300);
    expect(table).toHaveLength(572);
    return `${caption}\n${table}\n`.repeat(600);
  };

  it('count-maximising bare pipes: "|\\n|\\nx\\n".repeat(10000) (60000 chars) under a nonce -> equals the reference, 69 chunks, 0 warns (no table chunk, never aborts)', () => {
    const text = '|\n|\nx\n'.repeat(10000);
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(text));
    expect(chunks).toEqual(reference(one(text)));
    expect(chunks).toHaveLength(69);
    expect(warns).not.toHaveBeenCalled();
    expect(report!.mode).toBe('captions');
  });

  it('count-maximising minimal tables: "| a | b |\\n|---|---|\\nx\\n".repeat(1000) (22000 chars, W = 26, maxN = 68; N trips first at 69) -> report.mode "off", equals the reference, 26 chunks, one fallback warn', () => {
    const text = '| a | b |\n|---|---|\nx\n'.repeat(1000);
    expect(text).toHaveLength(22000);
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(text));
    expect(report).toMatchObject({ mode: 'off', W: 26, maxN: 68 });
    expect(chunks).toEqual(reference(one(text)));
    expect(chunks).toHaveLength(26);
    expect(warns).toHaveBeenCalledTimes(1);
    expect(warns).toHaveBeenCalledWith(WARN);
    expect(TABLE_FALLBACK_WARNING).toBe(WARN);
  });

  it('byte tier 2 drops captions: 600 x ("[EXAMPLE] " + 290 x "c" (300-char caption line) + "\\n" + 572-char table + "\\n"), P = M = 524400, W = 600, B0 = 614250, maxB = 699000, maxN = 1216, maxH = 1179676; captions pass aborts on B at table 596 (N 1192, H 606208); noCaptions: B = 523200, N = 1200, H = 614400 -> mode "noCaptions", 1200 chunks alternating the 300-char caption window (no trailing "\\n") and the table alone, 0 warns', () => {
    // Table = "| Item | Cost |\n|---|---|\n| " + "a".repeat(542) + " |" = 15 + 1 + 9 + 1 + 546 = 572.
    // B0 = 599 x 1024 + 874 = 614250. With captions, per unit 300 (window) + 873 (caption + "\n" + table) = 1173:
    // 1173 x 596 = 699108 > 699000 (614250 + 19200 + 65550), 1173 x 595 = 697935 fits. Without: 600 x (300 + 572) = 523200.
    const text = tier2();
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(text));
    expect(report).toMatchObject({ mode: 'noCaptions', P: 524400, M: 524400, W: 600, B0: 614250, maxB: 699000,
      maxN: 1216, maxH: 1179676, B: 523200, N: 1200, H: 614400 });
    expect(chunks).toHaveLength(1200);
    const caption = '[EXAMPLE] ' + 'c'.repeat(290);
    const table = '| Item | Cost |\n|---|---|\n| ' + 'a'.repeat(542) + ' |';
    chunks.forEach((c, i) => expect(c.content).toBe(i % 2 === 0 ? caption : table));
    expect(warns).not.toHaveBeenCalled();
  });

  it('byte fallback to tables off with no caption: one table, 590-char header + "|---|---|" (prefix 600) + 60 rows of 598 chars (P = 36540, W = 42, B0 = 41 x 1024 + 706 = 42690, maxB = 66458; 1199 x 56 = 67144 > 66458 >= 1199 x 55) -> parts of 1199 chars abort on B at part 56 (H 80281 <= 1057711) -> mode "off", equals the reference, 42 chunks, one warn', () => {
    // Header "| [EXAMPLE] " + "h".repeat(576) + " |" (590); rows "| " + "a".repeat(594) + " |" (598); room 599 -> 1 row per part.
    const header = '| [EXAMPLE] ' + 'h'.repeat(576) + ' |';
    const rows = Array.from({ length: 60 }, () => '| ' + 'a'.repeat(594) + ' |');
    expect(header).toHaveLength(590);
    expect(rows[0]).toHaveLength(598);
    const text = [header, '|---|---|', ...rows].join('\n');
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(text));
    expect(report).toMatchObject({ mode: 'off', P: 36540, W: 42, B0: 42690, maxB: 66458, maxH: 1057711 });
    expect(chunks).toEqual(reference(one(text)));
    expect(chunks).toHaveLength(42);
    expect(warns).toHaveBeenCalledTimes(1);
    expect(warns).toHaveBeenCalledWith(WARN);
  });

  it('multi-byte window overlaps never trip B (B0 is exact): text = ("あ".repeat(150) + "x".repeat(724)).repeat(300) (3-byte chars exactly in the window overlaps), then "\\n| a | b |\\n|---|---|\\n| 1 | 2 |": P = 352230, W = 301, B0 = 486810, maxB = 550039, B = 486779, N = 301 (the prose window ends at table.start - 1, so no lone "\\n" chunk: 300 window chunks + 1 table chunk) -> mode "captions", 0 warns (the iteration-3 bound ceil(P x 1024/874) + 19200 + ceil(P/8) = 475911 would abort); without the table: equals the reference, 0 warns (iteration 4, advisory 1)', () => {
    const prose = ('あ'.repeat(150) + 'x'.repeat(724)).repeat(300);
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(`${prose}\n| a | b |\n|---|---|\n| 1 | 2 |`));
    expect(report).toMatchObject({ mode: 'captions', P: 352230, W: 301, B0: 486810, maxB: 550039, B: 486779, N: 301 });
    expect(chunks).toHaveLength(301);
    expect(chunks.some((c) => c.content === '\n')).toBe(false);
    expect(chunks[300].content).toBe('| a | b |\n|---|---|\n| 1 | 2 |');
    expect(warns).not.toHaveBeenCalled();
    expect(nonceRun(one(prose)).chunks).toEqual(reference(one(prose)));
    expect(warns).not.toHaveBeenCalled();
  });

  it('an aborted pass keeps nothing: on the byte tier-2 fixture lastTableReport deep-equals the noCaptions pass { mode "noCaptions", W 600, P 524400, M 524400, B0 614250, N 1200, B 523200, H 614400, maxN 1216, maxB 699000, maxH 1179676, whole 600, split 0, carried 0, leftToWindow 0 } (never the captions pass N 1192); a second call on the same chunker gives deep-equal output and report (iteration 4, advisory 6)', () => {
    const expected = { mode: 'noCaptions', W: 600, P: 524400, M: 524400, B0: 614250, N: 1200, B: 523200, H: 614400,
      maxN: 1216, maxB: 699000, maxH: 1179676, whole: 600, split: 0, carried: 0, leftToWindow: 0 };
    const chunker = new DocumentChunker();
    const first = chunker.chunkSections(one(tier2()), { blockNonce: NONCE });
    expect(chunker.lastTableReport).toEqual(expected);
    const second = chunker.chunkSections(one(tier2()), { blockNonce: NONCE });
    expect(second).toEqual(first);
    expect(chunker.lastTableReport).toEqual(expected);
  });

  it('never warns or re-chunks for a lone large recovered block (no table chunk emitted): output equals the #273 block split, 0 warns, report.mode "captions"', () => {
    const label = '[Recovered lines, PDF p.6, low confidence]';
    const rows = Array.from({ length: 80 }, (_, i) => `line ${i} ${'w'.repeat(40)}`);
    // #273 split: label repeated, rows packed greedily into room = 1200 - label.length - 1.
    const room = 1200 - label.length - 1;
    const expectedParts: string[] = [];
    let cur: string[] = [];
    for (const r of rows) {
      if (cur.length > 0 && cur.join('\n').length + 1 + r.length > room) {
        expectedParts.push([label, ...cur].join('\n'));
        cur = [];
      }
      cur.push(r);
    }
    expectedParts.push([label, ...cur].join('\n'));
    const warns = spyWarn();
    const { chunks, report } = nonceRun(one(`## Page 6\n${block([label, ...rows])}`));
    expect(chunks.map((c) => [c.content, c.region_ids])).toEqual([
      ['## Page 6\n', undefined],
      ...expectedParts.map((p) => [p, [RID]]),
    ]);
    expect(warns).not.toHaveBeenCalled();
    expect(report!.mode).toBe('captions');
  });
});

describe('table-aware chunking: lookups and timing (#334)', () => {
  it('200000 one-line sections each "| a | b |" with a nonce: equals the reference and the nonce call takes < 2000 ms', () => {
    const sections: Section[] = Array.from({ length: 200000 }, (_, i) => ({ index: i + 1, text: '| a | b |' }));
    const expected = reference(sections);
    const t0 = performance.now();
    const { chunks } = nonceRun(sections);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(chunks).toEqual(expected);
  });

  it('32 MiB worst-case time, three passes ending off: one section of 15006 units joined by "\\n", unit = "[EXAMPLE] " + "f".repeat(790) + "\\n" + ("[EXAMPLE] Table " + "c".repeat(24)) + "\\n| Item | Cost |\\n|---|---|\\n" + 12 rows "| " + "a".repeat(109) + " |" joined "\\n" (unit 2235, table 1393): M = 33553415, W = 38391, maxH = 9436930; captions (prefix 66, room 1133, parts 9 + 3 rows, built 408) aborts on H at N 42026 (table 14009); noCaptions (prefix 25, room 1174, parts 10 + 2 rows, built 253) aborts on H at N 43985 (table 14662) -> mode "off", output equals the reference (38391 chunks), exactly 1 warn, normalisation + nonce call < 3000 ms (iteration 4, LOW-3)', () => {
    // Per unit: 1 window chunk (841 chars: prose ends at table.start - 1) + 2 table parts; H = built + 1024 x max(0, N - W)
    // crosses maxH late in both passes. The clock starts before normalizeNonceSection(raw) (what parseSections does with
    // the normalize flag to this single section) and stops after the nonce chunkSections call (iteration 5, item 7).
    const rows = Array.from({ length: 12 }, () => '| ' + 'a'.repeat(109) + ' |').join('\n');
    const unit = '[EXAMPLE] ' + 'f'.repeat(790) + '\n' + ('[EXAMPLE] Table ' + 'c'.repeat(24)) + '\n| Item | Cost |\n|---|---|\n' + rows;
    expect(unit).toHaveLength(2235);
    const raw = Array.from({ length: 15006 }, () => unit).join('\n');
    expect(raw).toHaveLength(33553415);
    const expected = reference(one(raw));
    expect(expected).toHaveLength(38391);
    const warns = spyWarn();
    const chunker = new DocumentChunker();
    const t0 = performance.now();
    const normalised = normalizeNonceSection(raw);
    const chunks = chunker.chunkSections(one(normalised), { blockNonce: NONCE });
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(3000);
    expect(chunker.lastTableReport).toMatchObject({ mode: 'off', M: 33553415, W: 38391, maxH: 9436930, N: 38391 });
    expect(warns).toHaveBeenCalledTimes(1);
    expect(chunks.length).toBe(expected.length);
    expect(chunks).toEqual(expected);
  }, 60_000);

  // Linear references over the joined text: section of each offset, and the `## Page N` markers.
  const offsetsOf = (sections: Section[]) => {
    const out: Array<{ start: number; end: number; section: number }> = [];
    let o = 0;
    for (const s of sections) {
      const len = normalizeNonceSection(s.text).length;
      out.push({ start: o, end: o + len, section: s.index });
      o += len + 1;
    }
    return out;
  };

  it('sectionRange (binary search) equals an in-test linear reference for every chunk on a fixture with empty sections', () => {
    const sections: Section[] = [
      { index: 1, text: '[EXAMPLE] s1 ' + 'a'.repeat(861) }, // 874 chars: window 2 starts on the joining newline
      { index: 2, text: '' },
      { index: 3, text: 'Caption three\n| a | b |\n|---|---|\n| 1 | 2 |' },
      { index: 4, text: '' },
      { index: 5, text: '' },
      { index: 6, text: Array.from({ length: 120 }, (_, i) => `[EXAMPLE] six ${i}`).join(' ') },
      { index: 7, text: `Seven\n${block([LABEL, '| k | v |'])}\nAfter seven` },
      { index: 8, text: '' },
    ];
    expect(sections[0].text).toHaveLength(874);
    const full = sections.map((s) => normalizeNonceSection(s.text)).join('\n');
    const offs = offsetsOf(sections);
    const linear = (cs: number, ce: number) => {
      let sectionStart = 1;
      let sectionEnd = 1;
      for (const so of offs) {
        if (cs >= so.start && cs < so.end) sectionStart = so.section;
        if (ce > so.start) sectionEnd = so.section;
      }
      return [sectionStart, sectionEnd];
    };
    const { chunks } = nonceRun(sections);
    let checked = 0;
    let from = 0;
    for (const c of chunks) {
      if (c.region_ids) continue;
      const at = full.indexOf(c.content, from);
      expect(at).toBeGreaterThanOrEqual(0);
      expect(full.indexOf(c.content, at + 1)).toBe(-1); // unique, so the offset is the chunk's
      const end = at + c.content.length;
      expect([c.section_start, c.section_end]).toEqual(linear(at, end));
      checked++;
      from = at;
    }
    expect(checked).toBeGreaterThan(4);
    expect(chunks.some((c) => c.section_start === 1 && full.indexOf(c.content) === 874)).toBe(true);
  });

  it('pdf_page_start/end (binary search) equal an in-test linear reference on a fixture with `## Page N` markers, including a chunk that starts before the first marker', () => {
    const lines: string[] = ['[EXAMPLE] preface ' + 'p'.repeat(980)];
    for (let p = 1; p <= 6; p++) {
      lines.push(`## Page ${p}`, `[EXAMPLE] page ${p} ` + 'q'.repeat(300 + p * 97));
      if (p % 2 === 0) lines.push(`Caption ${p}`, `| a${p} | b |`, '|---|---|', `| ${p} | x |`);
    }
    const text = lines.join('\n');
    const markers: Array<{ pos: number; page: number }> = [];
    let pos = 0;
    for (const l of text.split('\n')) {
      const m = /^## Page (\d+)$/.exec(l);
      if (m) markers.push({ pos, page: Number(m[1]) });
      pos += l.length + 1;
    }
    const linear = (start: number, end: number) => {
      const last = Math.max(start, end - 1);
      const pageAt = (x: number) => {
        let pg: number | undefined;
        for (const m of markers) if (m.pos <= x) pg = m.page;
        return pg;
      };
      let first = pageAt(start);
      if (first === undefined) first = markers.find((m) => m.pos >= start && m.pos <= last)?.page;
      const lp = pageAt(last);
      return first === undefined || lp === undefined ? [undefined, undefined] : [first, Math.max(first, lp)];
    };
    const { chunks } = nonceRun(one(text));
    expect(chunks[0].content.startsWith('[EXAMPLE] preface')).toBe(true);
    expect(chunks[0].pdf_page_start).toBe(1); // starts before the first marker, covers page 1
    let from = 0;
    for (const c of chunks) {
      const at = text.indexOf(c.content, from);
      expect(at).toBeGreaterThanOrEqual(0);
      expect([c.pdf_page_start, c.pdf_page_end]).toEqual(linear(at, at + c.content.length));
      from = at;
    }
    expect(chunks.filter((c) => c.content.includes('| a')).length).toBe(3);
  });
});
