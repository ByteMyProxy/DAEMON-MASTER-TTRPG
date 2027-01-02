// #460: no cut of the chunker splits a character outside the BMP. Fixtures are synthetic [EXAMPLE] data.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentChunker, type RawChunk } from './chunking.js';
import { cutText } from '../../shared/utils/wellFormed.js';

const NONCE = '0123456789abcdef';
const LONE = /\p{Surrogate}/u;
const LABEL = '[Recovered table, PDF p.3, high confidence]';
const face = (n: number): string => '\u{1F600}'.repeat(n);
const faces = (chunks: RawChunk[]): number => chunks.reduce((n, c) => n + (c.content.match(/\u{1F600}/gu)?.length ?? 0), 0);
const block = (lines: string[]): string => [`<!-- dm:block ${NONCE} ${'ab'.repeat(32)} -->`, ...lines, `<!-- /dm:block ${NONCE} -->`].join('\n');

function run(text: string, blockNonce: string | null, config = {}) {
  const chunker = new DocumentChunker(config);
  const chunks = chunker.chunkSections([{ index: 1, text }], { blockNonce });
  return { chunks, report: chunker.lastTableReport };
}

afterEach(() => { vi.restoreAllMocks(); });

it('cutText takes at most the given length and never half a pair', () => {
  expect(cutText(face(3), 3)).toBe(face(1));
  expect(cutText(face(3), 4)).toBe(face(2));
  expect(cutText('abc', 2)).toBe('ab');
  expect(cutText('a', 5)).toBe('a');
});

it('a pair that is the end of the text stays whole, also as the only thing a window begins in', () => {
  const text = `${'x'.repeat(99)}${face(1)}`; // 101 units; the next window begins at 100, inside the pair
  expect(run(text, null, { chunkSize: 100, chunkOverlap: 0 }).chunks.map((c) => c.content)).toEqual(['x'.repeat(99), face(1)]);
  expect(run(text, null, { chunkSize: 101, chunkOverlap: 0 }).chunks.map((c) => c.content)).toEqual([text]);
});

// One letter in front moves every cut to the other half of the pairs
describe.each(['', 'x'])('cuts inside pairs, shifted by "%s"', (shift) => {
  it.each([null, NONCE])('windows (nonce %s)', (nonce) => {
    for (const config of [{}, { chunkSize: 1023, chunkOverlap: 150 }, { chunkSize: 101, chunkOverlap: 20 }]) {
      const { chunks } = run(shift + face(3000), nonce, config);
      expect(chunks.length).toBeGreaterThan(5);
      for (const c of chunks) {
        expect(c.content).not.toMatch(LONE);
        expect(c.content.length).toBeLessThanOrEqual(((config as { chunkSize?: number }).chunkSize ?? 1024) + 1);
      }
      expect(chunks).toHaveLength(run('y'.repeat(shift.length + 6000), nonce, config).chunks.length); // as many as before
    }
  });

  it('windows without an overlap lose nothing and repeat nothing', () => {
    const text = shift + face(1000);
    const { chunks } = run(text, null, { chunkSize: 101, chunkOverlap: 0 });
    expect(chunks.map((c) => c.content).join('')).toBe(text);
  });

  it('a recovered block with a row longer than a part', () => {
    for (const inner of [[LABEL, shift + face(2000)], [`[L${'a'.repeat(260)}]`, shift + face(2000)], [LABEL, '| A |', '|---|', `| ${shift}${face(2000)} |`]]) {
      const chunks = run(`## Page 3\n${block(inner)}`, NONCE).chunks.filter((c) => c.region_ids);
      expect(chunks.length).toBeGreaterThan(2);
      for (const c of chunks) {
        expect(c.content).not.toMatch(LONE);
        expect(c.content.length).toBeLessThanOrEqual(1200);
      }
      expect(faces(chunks)).toBe(2000);
    }
  });

  it('a native table: rows, a cut label and the budgets', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const row = `| ${shift}${face(1500)} |`;
    const { chunks, report } = run(`${shift}${face(100)}\n| A |\n|---|\n${row}\n${row}`, NONCE);
    expect(report?.split).toBe(1);
    expect(warn).not.toHaveBeenCalled();
    for (const c of chunks) expect(c.content).not.toMatch(LONE);
    const rows = chunks.filter((c) => c.content.includes('| A |'));
    expect(rows.length).toBeGreaterThan(4);
    const inLabel = (rows[0].content.split('\n')[0].match(/\u{1F600}/gu) ?? []).length;
    expect(inLabel).toBeGreaterThan(50);
    expect(faces(rows) - inLabel * rows.length).toBe(3000); // every one of them exactly once
  });
});
