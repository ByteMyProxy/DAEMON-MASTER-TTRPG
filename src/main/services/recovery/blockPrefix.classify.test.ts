// Tests for #457 (plan .omc/02_plans/issue-457.md Phase 2, milestone 2026-12-09 amendment 1): a wide table that the real
// classifier renders as a recovered block, and the llmAssist replace path, are chunked with a bounded prefix. Expected values
// come from the plan, not from the code. Synthetic [EX] cells and digits only: no RTG text. The line builder mirrors the
// epic-435 audit harness; it is copied here, not imported.
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { computeFeatures } from './features.js';
import { classifyRegion } from './classify.js';
import { renderRegion, llmBlockBody } from './format.js';
import { COMPOSE_REGION_OPS } from './caps.js';
import type { TextLine, CharRun } from './types.js';
import { DocumentChunker } from '../../utils/chunking.js';
import { MarkdownExtractor } from '../markdown/MarkdownExtractor.js';
import { DatabaseService } from '../database/sqlite.js';

const NONCE = '0123456789abcdef';
const RID = 'ab'.repeat(32);
const COLS = 61;
const PITCH = 95; // tenths of a point
const X0 = 100;

function line(seq: number, baseline: number, size: number, cells: string[], bold: boolean): TextLine {
  const chars: CharRun[] = [];
  let text = '';
  const cw = Math.max(1, Math.floor(size * 0.5));
  cells.forEach((cell, ci) => {
    const cx = X0 + ci * PITCH;
    for (let k = 0; k < cell.length; k++) {
      chars.push({ c: cell[k], x0: cx + k * cw, x1: cx + (k + 1) * cw, baseline, size, flags: bold ? 1 : 0 });
    }
    if (ci < cells.length - 1) chars.push({ c: ' ', x0: cx + cell.length * cw, x1: cx + cell.length * cw, baseline, size, flags: 0 });
    text += (ci ? ' ' : '') + cell;
  });
  const x1 = chars[chars.length - 1].x1;
  return { seq, dir: 0, hidden: 0, bbox: [X0, baseline - size, x1, baseline + 2], text, chars };
}

const headerCells = Array.from({ length: COLS }, (_, c) => `[EX]c${String(c).padStart(3, '0')}xx`); // 10 chars each

function region(bodySize: number): TextLine[] {
  const lines = [line(0, 200, 16, headerCells, true)];
  for (let r = 0; r < 40; r++) {
    const cells = Array.from({ length: COLS }, (_, c) => (r === 0 && c === 0 ? '0' : String((1 + r * 7 + c) % 10)));
    lines.push(line(r + 1, 300 + r * 80, bodySize, cells, false));
  }
  return lines;
}

function render(bodySize: number): { body: string[]; cls: string; rule: string; outcome: string } {
  const lines = region(bodySize);
  const maxX = Math.max(...lines.map((l) => l.bbox[2]));
  const f = computeFeatures(lines, [50, 100, maxX + 50, 3600], [6120, 7920]);
  const c = classifyRegion(f, { template: false });
  const r = renderRegion({ cls: c.cls, lines, page: 2, overlayConflict: false, maxOps: COMPOSE_REGION_OPS });
  return { body: r.body, cls: c.cls, rule: c.rule, outcome: r.outcome };
}

const blockText = (inner: string): string => `<!-- dm:block ${NONCE} ${RID} -->\n${inner}\n<!-- /dm:block ${NONCE} -->`;
function blockParts(inner: string): string[] {
  return new DocumentChunker().chunkSections([{ index: 1, text: '## Page 2\n' + blockText(inner) }], { blockNonce: NONCE })
    .filter((c) => c.region_ids).map((c) => c.content);
}
const total = (ps: string[]): number => ps.reduce((n, p) => n + p.length, 0);

describe('recovered wide tables are chunked with a bounded prefix (#457)', () => {
  it('a 61-column grid the real classifier renders table_high (prefix 1206) -> 12 parts [838, 1149, 1027 x 9, 289], 11 519 chars', () => {
    const b = render(50);
    expect([b.cls, b.rule, b.outcome]).toEqual(['table', 'grid', 'table_high']);
    const inner = b.body.join('\n');
    expect(b.body.slice(0, 3).join('\n').length).toBe(1206);
    expect([b.body[0].length, b.body[1].length, b.body[2].length]).toEqual([43, 794, 367]);
    expect(inner.length).toBe(11_046);
    const ps = blockParts(inner);
    expect(ps.map((p) => p.length)).toEqual([838, 1149, ...Array(9).fill(1027), 289]);
    expect(total(ps)).toBe(11_519);
    expect(total(ps)).toBeLessThanOrEqual(2 * 11_046);
    expect(ps.length).toBeLessThanOrEqual(Math.ceil(11_046 / 599) + 1);
    for (const p of ps) expect(p.startsWith(b.body[0] + '\n')).toBe(true);
    const afterLabel = ps.map((p) => p.slice(b.body[0].length + 1)).join('\n');
    expect(afterLabel).toBe(b.body.slice(1).join('\n')); // no row is cut
  });

  it('negative control (same on master): header and body at size 16 render lines_low and chunk at <= 1.1x', () => {
    const b = render(16);
    expect(b.cls).toBe('text');
    expect(b.outcome).toBe('lines_low');
    const inner = b.body.join('\n');
    expect(total(blockParts(inner)) / inner.length).toBeLessThanOrEqual(1.1);
  });

  describe('chunkRecoveredBlock (llmAssist replace path)', () => {
    const dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'block-prefix-'));
    const db = new DatabaseService(path.join(dir, 'test.sqlite'));
    afterAll(() => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('an LLM table body with a 1213-char prefix -> 12 chunks [845, 1156, 1034 x 9, 296], all region_ids [RID]', () => {
      const rows = Array.from({ length: 40 }, (_, r) => Array.from({ length: COLS }, (_, c) => String((r * 7 + c) % 10)));
      const body = llmBlockBody(3, headerCells, rows);
      expect(body[0]).toBe('[Recovered table, PDF p.3, LLM-assisted, verified]');
      expect(body.slice(0, 3).join('\n').length).toBe(1213);
      expect(body.join('\n').length).toBe(11_053);
      const chunks = new MarkdownExtractor(db).chunkRecoveredBlock('doc', blockText(body.join('\n')), NONCE);
      expect(chunks.map((c) => c.content.length)).toEqual([845, 1156, ...Array(9).fill(1034), 296]);
      expect(total(chunks.map((c) => c.content))).toBe(11_603);
      expect(total(chunks.map((c) => c.content))).toBeLessThanOrEqual(2 * 11_053);
      for (const c of chunks) expect(c.region_ids).toEqual([RID]);
      expect(chunks.map((c) => c.chunk_index)).toEqual(Array.from({ length: 12 }, (_, i) => i));
    });
  });
});

// #397 (plan .omc/02_plans/resolved/issue-397.md Phase 2, A8e): an LLM-assisted block with caption lines above its
// table repeats label + captions + header + separator in every part. Invented [EXAMPLE] text only.
describe('#397: chunk prefix with caption lines (LLM label only)', () => {
  const LLM = '[Recovered table, PDF p.3, LLM-assisted, verified]';
  const ROWS = Array.from({ length: 80 }, (_, i) => `| Widget ${String(i).padStart(2, '0')} | ${i}0eb |`);
  const prefixOf = (label: string, caption: string): string[] => [label, caption, '| Item | Cost |', '| --- | --- |'];

  it('repeats label, caption, header and separator in every part; no row is lost', () => {
    const prefix = prefixOf(LLM, 'Example Gizmo Prices');
    const inner = [...prefix, ...ROWS].join('\n');
    expect(inner.length).toBeGreaterThan(1200);
    const ps = blockParts(inner);
    expect(ps.length).toBeGreaterThan(1);
    const head = prefix.join('\n') + '\n';
    for (const p of ps) expect(p.startsWith(head)).toBe(true);
    expect(ps.map((p) => p.slice(head.length)).join('\n')).toBe(ROWS.join('\n'));
  });

  it('two captions count toward the prefix; a prefix over 250 chars repeats the label only', () => {
    const two = [LLM, 'Example Gizmo Prices', 'Example Subtitle', '| Item | Cost |', '| --- | --- |'];
    const ps2 = blockParts([...two, ...ROWS].join('\n'));
    for (const p of ps2) expect(p.startsWith(two.join('\n') + '\n')).toBe(true);
    const long = prefixOf(LLM, 'Example '.repeat(25).trim());
    expect(long.join('\n').length).toBeGreaterThan(250);
    const ps = blockParts([...long, ...ROWS].join('\n'));
    expect(ps.length).toBeGreaterThan(1);
    for (const p of ps) expect(p.startsWith(LLM + '\n')).toBe(true);
    expect(ps[1].startsWith(LLM + '\n| Widget')).toBe(true);
  });

  it('another label keeps the label-only prefix when line 2 is not a table row', () => {
    const other = '[Recovered table, PDF p.3, medium confidence]';
    const ps = blockParts([...prefixOf(other, 'Example Gizmo Prices'), ...ROWS].join('\n'));
    expect(ps.length).toBeGreaterThan(1);
    for (const p of ps) expect(p.startsWith(other + '\n')).toBe(true);
    expect(ps[1].startsWith(other + '\n| Widget')).toBe(true);
  });
});
