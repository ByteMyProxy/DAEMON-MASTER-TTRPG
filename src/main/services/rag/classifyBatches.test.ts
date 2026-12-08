// #436 item 1 (plan .omc/02_plans/resolved/issue-436.md Phase 1, A1, A2): byte-bounded classification items and
// byte-packed batches. Expected values come from the plan's arithmetic (A1) and from JSON.stringify / Buffer.byteLength,
// never from running the planner. Fixture text is invented.
import { describe, it, expect } from 'vitest';
import { CLASSIFY_BATCH_SIZE, CLASSIFY_ITEM_MAX_BYTES, CLASSIFY_PROMPT_MAX_BYTES } from '../recovery/llmAssist/budget.js';
import { LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES } from '../recovery/caps.js';
import { classifyItem, jsonStringBytes, planClassifyBatches } from './classifyBatches.js';

const KiB = 1024;
const C0 = String.fromCharCode(1);
const EMOJI = '\u{1F600}'; // astral: a surrogate pair, 4 UTF-8 bytes

/** Invented chunks of mixed size and byte weight (ASCII, pipe tables, C0, 2-, 3- and 4-byte text, lone surrogates). */
function mixedChunks(): Array<{ content: string }> {
  const out: Array<{ content: string }> = [];
  for (let i = 0; i < 140; i++) {
    switch (i % 7) {
      case 0: out.push({ content: `| Col ${i} | Value ${i} |\n|---|---|\n` + `| neon row ${i} | chrome ${i} |\n`.repeat(40) }); break;
      case 1: out.push({ content: C0.repeat(2000 + i) }); break;
      case 2: out.push({ content: 'café — “quoted” '.repeat(150) }); break;
      case 3: out.push({ content: EMOJI.repeat(1100) }); break;
      case 4: out.push({ content: `short ${i}` }); break;
      case 5: out.push({ content: '\ud800 lone \udc00 \u2028 \u2029 "q" \\ \b\f\n\r\t '.repeat(80) }); break;
      default: out.push({ content: 'x'.repeat(3000) }); break;
    }
  }
  return out;
}

describe('#436 classification batch planner', () => {
  it('the caps: item bound 4094 B (floor((204800 - 2) / 50) - 1), 200 KiB and 64 KiB clients', () => {
    expect(CLASSIFY_PROMPT_MAX_BYTES).toBe(200 * KiB);
    expect(LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES).toBe(64 * KiB);
    expect(CLASSIFY_ITEM_MAX_BYTES).toBe(4094);
    // 50 worst-case items fit the 200 KiB client: 2 brackets + 50 x 4094 + 49 commas.
    expect(2 + CLASSIFY_BATCH_SIZE * CLASSIFY_ITEM_MAX_BYTES + (CLASSIFY_BATCH_SIZE - 1)).toBe(204_751);
  });

  it('jsonStringBytes equals the UTF-8 bytes of JSON.stringify minus the quotes', () => {
    const s = `plain "q" \\ \b\f\n\r\t ${C0}${String.fromCharCode(0x1f)}\u007f é — \u2028\u2029 ${EMOJI} \ud800 x \udc00 end\ud83d`;
    expect(jsonStringBytes(s)).toBe(Buffer.byteLength(JSON.stringify(s), 'utf8') - 2);
    for (const end of [0, 5, 13, 20, s.length - 1, s.length]) {
      const head = s.slice(0, end);
      expect(jsonStringBytes(s, end)).toBe(Buffer.byteLength(JSON.stringify(head), 'utf8') - 2);
    }
  });

  it('classifyItem: cut to 2000 code units, backing off one when unit 1999 is a high surrogate', () => {
    const plain = classifyItem('a'.repeat(2500), 0, CLASSIFY_ITEM_MAX_BYTES);
    expect(plain).toEqual({ id: 0, content: 'a'.repeat(2000) });
    const edge = classifyItem('a'.repeat(1999) + EMOJI + 'b', 3, CLASSIFY_ITEM_MAX_BYTES);
    expect(edge).toEqual({ id: 3, content: 'a'.repeat(1999) });
  });

  it('classifyItem: never splits a surrogate pair at the byte-budget edge; the item stays within the bound', () => {
    // {"id":0,"content":""} is 21 bytes; a budget of 12 content bytes holds the 10 'a' but not the 4-byte emoji.
    const content = 'a'.repeat(10) + EMOJI + 'b';
    expect(classifyItem(content, 0, 21 + 12)).toEqual({ id: 0, content: 'a'.repeat(10) });
    expect(classifyItem(content, 0, 21 + 14)).toEqual({ id: 0, content: 'a'.repeat(10) + EMOJI });
    // Id 10 has one more digit: the same budget then holds one 'a' less.
    expect(classifyItem(content, 10, 21 + 10)).toEqual({ id: 10, content: 'a'.repeat(9) });
    // 2000 C0 characters (6 bytes each when escaped) are cut to the item bound.
    const item = classifyItem(C0.repeat(2000), 7, CLASSIFY_ITEM_MAX_BYTES);
    const bytes = Buffer.byteLength(JSON.stringify(item), 'utf8');
    expect(bytes).toBeLessThanOrEqual(CLASSIFY_ITEM_MAX_BYTES);
    expect(bytes).toBeGreaterThan(CLASSIFY_ITEM_MAX_BYTES - 6);
  });

  for (const cap of [8 * KiB, 64 * KiB, 200 * KiB]) {
    it(`planClassifyBatches at a ${cap / KiB} KiB cap: every chunk once, in order, <= 50 per batch, planned bytes == sent bytes <= cap`, () => {
      const chunks = mixedChunks();
      const plan = planClassifyBatches(chunks, cap);
      expect(plan.maxPromptBytes).toBe(cap);
      expect(plan.itemMaxBytes).toBe(Math.min(CLASSIFY_ITEM_MAX_BYTES, cap - 2));
      expect(plan.bytes).toHaveLength(plan.ranges.length);
      let next = 0;
      plan.ranges.forEach(([start, end], k) => {
        expect(start).toBe(next);
        expect(end).toBeGreaterThan(start);
        expect(end - start).toBeLessThanOrEqual(CLASSIFY_BATCH_SIZE);
        const items = chunks.slice(start, end).map((c, local) => classifyItem(c.content, local, plan.itemMaxBytes));
        const sent = Buffer.byteLength(JSON.stringify(items), 'utf8');
        expect(sent).toBeLessThanOrEqual(cap);
        expect(sent).toBe(plan.bytes[k]);
        next = end;
      });
      expect(next).toBe(chunks.length);
    });
  }

  it('50 worst-case items (2000 C0 characters each) at the 200 KiB cap are one batch', () => {
    const chunks = Array.from({ length: 50 }, () => ({ content: C0.repeat(2000) }));
    const plan = planClassifyBatches(chunks, CLASSIFY_PROMPT_MAX_BYTES);
    expect(plan.ranges).toEqual([[0, 50]]);
    expect(plan.bytes[0]).toBeLessThanOrEqual(CLASSIFY_PROMPT_MAX_BYTES);
  });

  it('sizes each item with its local id: the 9 -> 10 digit change at a batch edge', () => {
    // One-character items: ids 0-9 serialize to 22 B, id 10 to 23 B. 11 items = 2 + 10 x 22 + 23 + 10 commas = 255 B.
    const chunks = Array.from({ length: 22 }, () => ({ content: 'x' }));
    const plan = planClassifyBatches(chunks, 255);
    // With global ids the second batch (ids 11..21, 23 B each) would hold only 10 items.
    expect(plan.ranges).toEqual([[0, 11], [11, 22]]);
    expect(plan.bytes).toEqual([255, 255]);
  });

  it('an empty chunk list plans no batch', () => {
    expect(planClassifyBatches([], 64 * KiB).ranges).toEqual([]);
  });
});
