/**
 * #334 / #426 heap fixtures (synthetic [EXAMPLE] data, never book text). Shared by `codec.test.ts` (heap gates),
 * `markdown/indexingIdentity.test.ts` (identity corpus) and `heapStageWorker.mts` (measurements). Test-only: the
 * directory is excluded from both tsconfigs, `.dockerignore` and coverage.
 */

import { MiB } from '../caps.js';

/** 16 hex chars, so sentinels with it parse as blocks. */
export const HEAP_NONCE = '0123456789abcdef';
export const HEAP_PARA = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega 12 34 56 78 90\n';
export const HEAP_TABLE = (i: number): string => `[EXAMPLE] Table ${i}\n| Item | Cost |\n|---|---|\n| A | 1 |\n| B | 2 |\n| C | 3 |\n`;
export const heapBlock = (i: number): string => (i % 32 === 0 ? `## Section ${i}\n\n` : '') + HEAP_PARA.repeat(7) + '＃\n';
export const t1Table = (rows: number, i: number): string => ['| Item ＃ | Cost |', '|---|---|',
  ...Array.from({ length: rows }, (_, j) => `| [EXAMPLE] r${j} | ${'v'.repeat(30)} ${i % 10} |`)].join('\n');

export type HeapKind = 'a' | 'b' | 'c' | 'c2' | 'd' | 'e' | 'f' | 'g' | 'h' | 'i' | 'i2' | 'i2u' | 'il' | 'jb' | 'jd'
  | 'jw' | 'jwn' | 'jl' | 'k' | 'k-longpath' | 'k-longH2' | 'bw' | 'bx';

export const HEAP_KINDS: readonly HeapKind[] = ['a', 'b', 'c', 'c2', 'd', 'e', 'f', 'g', 'h', 'i', 'i2', 'i2u', 'il', 'jb',
  'jd', 'jw', 'jwn', 'jl', 'k', 'k-longpath', 'k-longH2'];

export interface HeapFixtureOptions {
  /** Case (e)'s table count; case (bx)'s repeated block prefix length (default 250). */
  param?: number;
  /** il, jl: append one U+FF03 so the string is two-byte; bx: one U+FF03 per row; k-longpath, k-longH2: the H1 is made of U+FF34. */
  twoByte?: boolean;
  /** k, k-longpath: heading-cap divisor the H1/H2 count is generated for (default 256, the production divisor). */
  divisor?: number;
  /** k, k-longpath: one heading more than the cap (same length). */
  overCap?: boolean;
}

/** The heading-cap formula the k fixtures are generated against (`max(4096, floor(len / divisor))`, chars). */
export function fixtureHeadingCap(len: number, divisor = 256): number {
  return Math.max(4096, Math.floor(len / divisor));
}

/** `n` chars of plain one-byte filler text (single spaces only, never a heading, table or block line), `\n` last. */
function fillerLine(n: number, seed = 0): string {
  if (n <= 0) return '';
  const base = `[EXAMPLE] filler ${seed % 10} text alpha beta gamma delta `;
  let s = base;
  while (s.length < n - 1) s += base;
  return s.slice(0, n - 1).replace(/ $/, 'x') + '\n';
}

/** A 500-char `[EXAMPLE]` heading capture (U+FF34 letters when `twoByte`). */
function longTitle(prefix: string, twoByte: boolean): string {
  return (prefix + (twoByte ? 'Ｔ' : 'T').repeat(500)).slice(0, 500);
}

/**
 * Builds a fixture of about `target` UTF-8 bytes (never fewer) of one heap case.
 * k / k-longpath: the H1/H2 count is exactly `fixtureHeadingCap(md.length, divisor)` (+1 with `overCap`); the length is
 * `target` chars. k-longH2: 640-char sections whose path is 1000 chars after the slice (count under the cap).
 */
export function heapFixture(kind: HeapKind, target = 20 * MiB, opts: HeapFixtureOptions = {}): string {
  const param = opts.param ?? 0;
  const parts: string[] = [];
  let bytes = 0;
  const add = (t: string): void => {
    parts.push(t);
    bytes += Buffer.byteLength(t);
  };
  let i = 0;
  switch (kind) {
    case 'a': // one real 3-row table every 16 blocks
      for (; bytes < target; i++) {
        add(heapBlock(i));
        if (i % 16 === 15) add(HEAP_TABLE(i));
      }
      break;
    case 'b': // half the fixture of minimal tables
      for (; bytes < target / 2; i++) add(heapBlock(i));
      while (bytes < target) add('| a | b |\n|---|---|\nx\n');
      break;
    case 'c': // only two-byte T1 tables of ~430 chars
    case 'c2': // only two-byte T1 tables of ~2500 chars (split, built parts)
      for (; bytes < target; i++) add((i % 32 === 0 ? `## Section ${i}\n\n` : '') + t1Table(kind === 'c' ? 8 : 48, i) + '\n\n');
      break;
    case 'd': { // pages of 2400 lines alternating "| | |" / "|||" (T2, empty prefix); 1746 pages at 20 MiB
      const run = Array.from({ length: 2400 }, (_, j) => (j % 2 === 0 ? '| | |' : '|||')).join('\n');
      for (let p = 1; bytes < target; p++) add(`## Page ${p}\n${run}\n`);
      break;
    }
    case 'e': // `param` captioned 3-row tables, one after every second block, then plain blocks
      for (let placed = 0; bytes < target; i++) {
        add(heapBlock(i));
        if (i % 2 === 1 && placed < param) {
          add(HEAP_TABLE(i));
          placed++;
        }
      }
      break;
    case 'f': // two-byte, CRLF throughout, a lone padded 4+-dash separator row per block (never a table)
      for (; bytes < target; i++) {
        add(((i % 32 === 0 ? `## Section ${i}\n\n` : '') + HEAP_PARA.repeat(7) + '＃\n| ---- | ---- |\n').replace(/\n/g, '\r\n'));
      }
      break;
    case 'g': // per page: a recovered block (~900 chars, a fullwidth char per line) + 40-char caption + 3-row T1 table
      for (let p = 1; bytes < target; p++) {
        const inner = [`[Recovered lines, PDF p.${p}, low confidence]`,
          ...Array.from({ length: 16 }, (_, j) => `line ${j} ＃ ${'w'.repeat(45)}`)];
        const rid = p.toString(16).padStart(64, '0');
        add(`## Page ${p}\n<!-- dm:block ${HEAP_NONCE} ${rid} -->\n${inner.join('\n')}\n<!-- /dm:block ${HEAP_NONCE} -->\n`
          + `${'[EXAMPLE] Caption '.padEnd(40, 'k')}\n| Item | Cost |\n|---|---|\n| A | 1 |\n| B | 2 |\n| C | 3 |\n`);
      }
      break;
    case 'h': // one headerless section: a 70 000-char line, then two-byte short lines, a padded 4-dash row per 64 lines
      add(fillerLine(70_001));
      for (; bytes < target; i++) add(i % 64 === 63 ? '| ---- | ---- |\n' : `[EXAMPLE] line ＃ ${i}\n`);
      break;
    case 'i': { // shape d where every line changes; "\r\r\n" reads as "\r\n", so the line keeps a trailing "\r"
      const run = Array.from({ length: 2400 }, (_, j) => (j % 2 === 0 ? '|  | |' : '|||\r\r')).join('\n');
      for (let p = 1; bytes < target; p++) add(`## Page ${p}\n${run}\n`);
      break;
    }
    case 'i2': // whitespace-only lines, no headings
    case 'i2u': // the same plus one U+FF03 line per 64 lines (two-byte)
      for (; bytes < target; i++) {
        if (kind === 'i2u' && i % 64 === 63) add('＃\n');
        else add(i % 2 === 0 ? '  \n' : ' \t\n');
      }
      break;
    case 'il': { // lines of "a  " repeated to just under 64 KiB (65 535 chars)
      const line = 'a  '.repeat(21_845) + '\n';
      while (bytes < target) add(line);
      if (opts.twoByte) add('＃');
      break;
    }
    case 'jb': // shape b with a double space in every table line (null nonce)
      for (; bytes < target / 2; i++) add(heapBlock(i));
      while (bytes < target) add('|  a | b |\n|  ---|---|\nx\n');
      break;
    case 'jd': { // shape d with a double space in every table line (null nonce)
      const run = Array.from({ length: 2400 }, (_, j) => (j % 2 === 0 ? '|  | |' : '|  ||')).join('\n');
      for (let p = 1; bytes < target; p++) add(`## Page ${p}\n${run}\n`);
      break;
    }
    case 'jw': // heading-less: half "  \n" lines, then ONE ~half-size line of "a  " (no "\n"), then one U+FF03
    case 'jwn': // the same shape (run with the nonce)
      while (bytes < target / 2) add('  \n'.repeat(1024));
      add('a  '.repeat(Math.ceil((target - bytes) / 3)));
      add('＃');
      break;
    case 'jl': { // long lines of 20-60 KB dense with "  " runs, plus lines just under 64 KiB
      const lens = [20_000, 30_000, 40_000, 50_000, 60_000, 65_535];
      for (; bytes < target; i++) {
        const n = lens[i % lens.length];
        add('a  '.repeat(Math.floor(n / 3)) + 'a'.repeat(n % 3) + '\n');
      }
      if (opts.twoByte) add('＃');
      break;
    }
    case 'k': { // H1/H2 density exactly at the heading cap: "# a" and "## Page N" lines between filler lines
      const len = target;
      const cap = fixtureHeadingCap(len, opts.divisor ?? 256);
      const n = cap;
      const base = Math.floor(len / n);
      let extra = len % n;
      for (let h = 0; h < n; h++) {
        const size = base + (extra > 0 ? 1 : 0);
        if (extra > 0) extra--;
        const head = h % 2 === 0 ? '# a\n' : `## Page ${(h >> 1) + 1}\n`;
        let body = fillerLine(size - head.length, h);
        if (opts.overCap && h === n - 1) body = '# a\n' + fillerLine(size - head.length - 4, h);
        add(head + body);
      }
      break;
    }
    case 'k-longpath': { // one 500-char H1, then "## x" + filler blocks; H1/H2 count exactly at the heading cap
      const len = target;
      const cap = fixtureHeadingCap(len, opts.divisor ?? 256);
      const h1 = `# ${longTitle('[EXAMPLE] ', opts.twoByte === true)}\n`;
      add(h1);
      const n = cap - 1;
      const rest = len - h1.length;
      const base = Math.floor(rest / n);
      let extra = rest % n;
      for (let h = 0; h < n; h++) {
        const size = base + (extra > 0 ? 1 : 0);
        if (extra > 0) extra--;
        let body = fillerLine(size - 5, h);
        if (opts.overCap && h === n - 1) body = '## x\n' + fillerLine(size - 10, h);
        add('## x\n' + body);
      }
      break;
    }
    case 'k-longH2': { // one 500-char H1, then ~640-char sections each under a distinct 500-char H2 (path 1003 -> 1000)
      add(`# ${longTitle('[EXAMPLE] ', opts.twoByte === true)}\n`);
      for (; bytes < target; i++) {
        const h2 = `[EXAMPLE] H2 ${i} `.padEnd(500, 'U');
        const head = `## ${h2}\n`;
        add(head + '|a|b|c|\n|-|-|-|\n|1|2|3|\n\n' + fillerLine(640 - head.length - 25, i));
      }
      break;
    }
    // #457: bw and bx are not in HEAP_KINDS, so the frozen indexingIdentity corpus and its 20 MiB A2 heading guard never see
    // them (one `## Page` per block, far below the cap); the codec gates cover their heap.
    case 'bw': // per page one recovered table block, 61-column header (prefix > 1200 chars), 40 rows
      for (let p = 1; bytes < target; p++) {
        const cols = Array.from({ length: 61 }, (_, c) => c);
        const inner = [`[Recovered table, PDF p.${p}, high confidence]`,
          `| ${cols.map((c) => `[EX]c${String(c).padStart(3, '0')}xx`).join(' | ')} |`,
          `|${cols.map(() => ' --- ').join('|')}|`,
          ...Array.from({ length: 40 }, (_, r) => `| ${cols.map((c) => String((p + r * 7 + c) % 10)).join(' | ')} |`)];
        const rid = p.toString(16).padStart(64, '0');
        add(`## Page ${p}\n<!-- dm:block ${HEAP_NONCE} ${rid} -->\n${inner.join('\n')}\n<!-- /dm:block ${HEAP_NONCE} -->\n`);
      }
      break;
    case 'bx': { // prefix exactly `param` chars (default 250), 40 rows of floor((1199 - P) / 2) + 1 chars: one row per part at
      // the cap; twoByte: one U+FF03 per row (two-byte md, as neutralisation can emit)
      const P = param || 250;
      const W = Math.floor((1199 - P) / 2) + 1;
      for (let p = 1; bytes < target; p++) {
        const label = `[Recovered table, PDF p.${p}, high confidence]`;
        const header = `| ${'[EXAMPLE] h'.padEnd(P - label.length - 11, 'h')} |`;
        const rows = Array.from({ length: 40 }, (_, r) => {
          const head = `| [EXAMPLE] ${p}.${r} ${opts.twoByte ? '＃' : 'x'} `;
          return head + 'v'.repeat(W - head.length - 2) + ' |';
        });
        const rid = p.toString(16).padStart(64, '0');
        add(`## Page ${p}\n<!-- dm:block ${HEAP_NONCE} ${rid} -->\n${[label, header, '|---|', ...rows].join('\n')}\n<!-- /dm:block ${HEAP_NONCE} -->\n`);
      }
      break;
    }
  }
  return parts.join('');
}
