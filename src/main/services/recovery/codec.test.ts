// #273 Phase 0 tests (plan .omc/02_plans/resolved/issue-273.md Phase 0, appendix §A-§C, §H.0).
// Expected values come from the plan, not from the code. Fixtures are synthetic: no RTG text.
import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';
import * as caps from './caps.js';
import { TABLE_HEAP_COEFF, TABLE_HEAP_SLACK_BYTES } from '../../utils/chunking.js';
import {
  CAP_VALUES, MiB, assertCapInvariants, doclingResponsePeakMb, parentBudget, regionReservationBytes,
} from './caps.js';
import {
  CodecError, decode, encode, encodeAssembled, encodeRegion, encodedRegionBytes, encodeTextlayerGz, fitRegion,
  flipBottomLeft, readTextlayerGz, regionId, toTenths,
} from './codec.js';
import {
  RECOVERY_WORDS, TRANSIENT_PARTIAL_REASONS, isConversionCurrent, isSidecarCurrent, neutraliseDoclingMd, neutralisePdfText, recoveryWord,
  type RegionRecord, type Sidecar, type TextLine, type TextlayerFile,
} from './types.js';
import { DOCLING_FORMAT, RECOVERY_VERSION, SIDECAR_FORMAT, TEXTLAYER_FORMAT } from './version.js';
import { HEAP_NONCE, heapFixture, type HeapKind } from './__fixtures__/heapFixtures.js';
import { FifoSlot, campaignIndexSlot, doclingSlot, indexingSlot, ragUploadGate } from '../../utils/isolatedChild.js';

afterEach(() => {
  vi.useRealTimers();
  indexingSlot._reset();
  doclingSlot._reset();
  campaignIndexSlot._reset();
});

const SHA = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const NONCE = 'a1b2c3d4e5f60718';

function line(seq: number, text: string, chars: TextLine['chars'] = null, over: Partial<TextLine> = {}): TextLine {
  return { seq, dir: 0, hidden: 0, bbox: [10, 10 + seq * 12, 200, 20 + seq * 12], text, chars, ...over };
}

function region(over: Partial<RegionRecord> = {}): RegionRecord {
  const page = over.page ?? 1;
  const bbox = over.bbox ?? [10, 10, 300, 400];
  return {
    id: regionId(SHA, page, bbox, over.ordinal ?? 0),
    page,
    ordinal: 0,
    bbox,
    pageSize: [612, 792],
    placement: 'token',
    error: null,
    lines: [line(0, 'alpha beta'), line(1, 'gamma 12')],
    ...over,
  };
}

function file(over: Partial<TextlayerFile> = {}): TextlayerFile {
  return {
    format: TEXTLAYER_FORMAT,
    pdf_sha256: SHA,
    nonce: NONCE,
    pages: [{ page: 1, width: 612, height: 792 }, { page: 2, width: 612, height: 792 }],
    status: 'ok',
    hidden_counts: { covered: 2 },
    regions: [region(), region({ page: 2, bbox: [50, 60, 70, 80] })],
    ...over,
  };
}

/** Lines with enough chars to push one region's encoding over `bytes`. */
function heavyChars(n: number): NonNullable<TextLine['chars']> {
  return Array.from({ length: n }, (_, i) => ({ c: 'x', x0: i, x1: i + 1, baseline: 20, size: 9, flags: i % 2 }));
}

describe('region codec (#273 P0)', () => {
  it('round-trips: decode(encode(x)) deep-equals x (coordinates are integer tenths of a point in memory and in the file, decision d; toTenths is the points -> tenths boundary)', () => {
    expect(toTenths(10.123)).toBe(101);
    expect(toTenths(791.96)).toBe(7920);
    expect(() => toTenths(NaN)).toThrow(CodecError);
    const x = file({
      pages: [{ page: 1, width: toTenths(612.04), height: toTenths(791.96) }],
      regions: [region({
        bbox: [101, 200, 3010, 4001],
        pageSize: [6120, 7920],
        lines: [line(0, 'alpha', [{ c: 'a', x0: 101, x1: 153, baseline: 180, size: 95, flags: 1 }], { bbox: [101, 100, 2010, 201] })],
      })],
    });
    const back = decode(encode(x));
    expect(back).toEqual(x);
    expect(back.pages).toEqual([{ page: 1, width: 6120, height: 7920 }]);
    expect(decode(encode(back))).toEqual(back);
  });

  it('rejects a non-integer coordinate (points not converted with toTenths) with CodecError', () => {
    expect(() => encode(file({ regions: [region({ bbox: [10.5, 10, 20, 30] })] }))).toThrow(CodecError);
    expect(() => encode(file({ pages: [{ page: 1, width: 612.5, height: 7920 }] }))).toThrow(CodecError);
    expect(() => encode(file({ regions: [region({ lines: [line(0, 'a', [{ c: 'a', x0: 1.5, x1: 2, baseline: 3, size: 9, flags: 0 }])] })] }))).toThrow(CodecError);
  });

  it('rejects a non-finite coordinate (NaN, Infinity) with CodecError', () => {
    expect(() => encode(file({ regions: [region({ bbox: [NaN, 10, 20, 30] })] }))).toThrow(CodecError);
    expect(() => encode(file({ regions: [region({ bbox: [10, 10, Infinity, 30] })] }))).toThrow(CodecError);
    expect(() => encode(file({ regions: [region({ lines: [line(0, 'a', null, { bbox: [1, 1, 2, NaN] })] })] }))).toThrow(CodecError);
    expect(() => encode(file({ pages: [{ page: 1, width: -Infinity, height: 792 }] }))).toThrow(CodecError);
  });

  it('rejects a bbox with l > r or t > b, and a page outside 1..pages', () => {
    expect(() => encode(file({ regions: [region({ bbox: [30, 10, 20, 40] })] }))).toThrow(CodecError);
    expect(() => encode(file({ regions: [region({ bbox: [10, 50, 20, 40] })] }))).toThrow(CodecError);
    expect(() => encode(file({ regions: [region({ page: 3 })] }))).toThrow(CodecError);
    expect(() => encode(file({ regions: [region({ page: 0 })] }))).toThrow(CodecError);
    expect(() => encodeRegion(region({ page: 1.5 }))).toThrow(CodecError);
  });

  it('drops chars when one region encodes over 1 MiB, and marks the region error when it is still over without chars', () => {
    expect(caps.MAX_REGION_ENCODED_BYTES).toBe(1 * MiB);
    // chars push the encoding over 1 MiB, the text alone does not
    const withChars = region({ lines: Array.from({ length: 30 }, (_, i) => line(i, 'row', heavyChars(2500))) });
    const e1 = encodeRegion(withChars);
    expect(e1.lines).toHaveLength(30);
    expect(e1.lines.every((l) => l[8] === null)).toBe(true);
    expect(e1.error).toBeNull();
    expect(encodedRegionBytes(withChars)).toBeLessThanOrEqual(1 * MiB);
    // the text alone is over 1 MiB: lines dropped, error, page_end
    const textOnly = region({ lines: Array.from({ length: 600 }, (_, i) => line(i, 'y'.repeat(2000))) });
    const e2 = encodeRegion(textOnly);
    expect(e2.lines).toEqual([]);
    expect(e2.error).toBe('region_bytes');
    expect(e2.placement).toBe('page_end');
    expect(textOnly.lines).toHaveLength(600); // input never mutated
  });

  it('encodes no all-page lines: the file has only header, pages [[page, w, h]] and regions keys', () => {
    const parsed = JSON.parse(encode(file())) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['format', 'hidden_counts', 'nonce', 'pages', 'pdf_sha256', 'regions', 'status']);
    expect(parsed.pages).toEqual([[1, 612, 792], [2, 612, 792]]);
    const regions = parsed.regions as Array<Record<string, unknown>>;
    expect(Object.keys(regions[0]).sort()).toEqual(['bbox', 'error', 'id', 'lines', 'ordinal', 'page', 'placement']);
    expect((regions[0].lines as unknown[][])[0]).toHaveLength(9);
  });
});

describe('regionId (#273 P0, appendix §B.2)', () => {
  it('hashes a delimited encoding: [sha, 1, 12, 3, ..., 0] and [sha, 11, 2, 3, ..., 0] give different ids', () => {
    expect(regionId(SHA, 1, [12, 3, 20, 30], 0)).not.toBe(regionId(SHA, 11, [2, 3, 20, 30], 0));
    expect(regionId(SHA, 1, [12, 3, 20, 30], 0)).toMatch(/^[0-9a-f]{64}$/);
    expect(regionId(SHA, 1, [12, 3, 20, 30], 0)).not.toBe(regionId(SHA_B, 1, [12, 3, 20, 30], 0));
  });

  it('rounds the bbox to 0.5 pt: 10.1 and 10.2 give the same id, 10.1 and 10.4 do not', () => {
    expect(regionId(SHA, 1, [10.1, 20, 30, 40], 0)).toBe(regionId(SHA, 1, [10.2, 20, 30, 40], 0));
    expect(regionId(SHA, 1, [10.1, 20, 30, 40], 0)).not.toBe(regionId(SHA, 1, [10.4, 20, 30, 40], 0));
    expect(() => regionId(SHA, 1, [NaN, 20, 30, 40], 0)).toThrow(CodecError);
  });

  it('is computed from the top-left bbox: the P1 flip of bottom-left [l, b=100, r, t=200] on a 792 pt page hashes as t=592, b=692', () => {
    const flipped = flipBottomLeft([10, 200, 100, 100], 792);
    expect(flipped).toEqual([10, 592, 100, 692]);
    expect(regionId(SHA, 1, flipped, 0)).toBe(regionId(SHA, 1, [10, 592, 100, 692], 0));
    expect(() => regionId(SHA, 1, [10, 200, 100, 100], 0)).toThrow(CodecError); // an unflipped box is inverted
  });

  it('the tie-break ordinal separates identical rounded bboxes: two regions on one page with the same bbox get ordinals 0 and 1 and different ids', () => {
    const a = regionId(SHA, 4, [10, 10, 300, 400], 0);
    const b = regionId(SHA, 4, [10, 10, 300, 400], 1);
    expect(a).not.toBe(b);
    expect(regionId(SHA, 4, [10.2, 10, 300, 400], 1)).toBe(b);
  });
});

describe('byte caps (#273 P0, appendix §A)', () => {
  it('caps.ts asserts at load: TEXTLAYER_BOOK_MAX_BYTES <= TEXTLAYER_GZ_MAX_OUTPUT <= COMPOSE_INPUT_MAX_BYTES and TEXTLAYER_GZ_MAX_READ >= TEXTLAYER_BOOK_MAX_BYTES + 2 MiB', () => {
    expect(caps.TEXTLAYER_BOOK_MAX_BYTES).toBeLessThanOrEqual(caps.TEXTLAYER_GZ_MAX_OUTPUT);
    expect(caps.TEXTLAYER_GZ_MAX_OUTPUT).toBeLessThanOrEqual(caps.COMPOSE_INPUT_MAX_BYTES);
    expect(caps.TEXTLAYER_GZ_MAX_READ).toBeGreaterThanOrEqual(caps.TEXTLAYER_BOOK_MAX_BYTES + 2 * MiB);
    expect(() => assertCapInvariants(CAP_VALUES)).not.toThrow();
  });

  it('the assertion throws when a writer cap exceeds its reader cap (inverted fixture: BOOK 80 MiB, GZ_MAX_OUTPUT 64 MiB -> throws)', () => {
    expect(() => assertCapInvariants({ ...CAP_VALUES, TEXTLAYER_BOOK_MAX_BYTES: 80 * MiB })).toThrow(/assertion 1/);
  });

  it('cap values (O11): TEXTLAYER_BOOK_MAX_BYTES 48 MiB, TEXTLAYER_GZ_MAX_OUTPUT 64 MiB, COMPOSE_INPUT_MAX_BYTES 104 MiB (#332), TEXTLAYER_GZ_MAX_READ 52 MiB, COMPOSE_OUTPUT_MAX_BYTES 96 MiB, COMPOSE_DOCLING_MD_MAX_BYTES 32 MiB, RECOVERY_PARENT_HEAP_MAX 288 MiB, HEAP_PER_JSON_BYTE 5, IPC_COPY_PER_JSON_BYTE 1 (decision d), MAIN_HEAP_MB 1024', () => {
    expect(caps.TEXTLAYER_BOOK_MAX_BYTES).toBe(48 * MiB);
    expect(caps.TEXTLAYER_GZ_MAX_OUTPUT).toBe(64 * MiB);
    expect(caps.COMPOSE_INPUT_MAX_BYTES).toBe(104 * MiB);
    expect(caps.TEXTLAYER_GZ_MAX_READ).toBe(52 * MiB);
    expect(caps.COMPOSE_OUTPUT_MAX_BYTES).toBe(96 * MiB);
    expect(caps.COMPOSE_DOCLING_MD_MAX_BYTES).toBe(32 * MiB);
    expect(caps.RECOVERY_PARENT_HEAP_MAX).toBe(288 * MiB);
    expect(caps.HEAP_PER_JSON_BYTE).toBe(5);
    expect(caps.IPC_COPY_PER_JSON_BYTE).toBe(1);
    expect(caps.MAIN_HEAP_MB).toBe(1024);
    expect(caps.MAX_RESPONSE_BYTES_PER_CHUNK).toBe(32 * MiB);
    expect(caps.COMPOSE_HEAP_MB).toBe(1024);
    expect(caps.TEXTLAYER_HEAP_MB).toBe(512);
    expect(caps.TEXTLAYER_RSS_CAP_BYTES).toBe(1536 * MiB);
    expect(caps.TEXTLAYER_CHUNK_TIMEOUT_MS).toBe(90_000);
    expect(caps.COMPOSE_TIMEOUT_MS).toBe(120_000);
    expect(caps.TEXTLAYER_IMPORT_BUDGET_MS).toBe(900_000);
    expect(caps.MAX_RECOVERY_PAGES).toBe(1000);
    expect(caps.MAX_REGIONS_PER_PAGE).toBe(200);
    expect(caps.MAX_REGIONS_PER_BOOK).toBe(5000);
    expect(caps.SIDECAR_MAX_READ).toBe(16 * MiB);
    expect(caps.ROW_LINES_JSON_MAX).toBe(1 * MiB);
    expect(caps.ROW_FEATURES_JSON_MAX).toBe(64 * 1024);
    expect(caps.DOC_REGION_BYTES_MAX).toBe(64 * MiB);
    expect(caps.CHILD_STDERR_MAX_BYTES).toBe(8 * 1024);
    expect(caps.CHILD_STDERR_LINE_MAX).toBe(512);
    expect(caps.PHASE_R_MAX_ATTEMPTS).toBe(3);
    expect(caps.MAX_INDEX_CHUNK_BYTES).toBe(39_313_202);
    expect(caps.MAX_CAMPAIGN_CHUNK_BYTES).toBe(9_828_301);
  });

  it('asserts RECOVERY_PARENT_HEAP_MAX >= TEXTLAYER_BOOK_MAX_BYTES * (HEAP_PER_JSON_BYTE + IPC_COPY_PER_JSON_BYTE) (288 >= 48 * (5 + 1) = 288 MiB, decision d): a lone import never hits parent_budget', () => {
    expect(caps.TEXTLAYER_BOOK_MAX_BYTES * (caps.HEAP_PER_JSON_BYTE + caps.IPC_COPY_PER_JSON_BYTE)).toBe(288 * MiB);
    expect(caps.RECOVERY_PARENT_HEAP_MAX).toBeGreaterThanOrEqual(288 * MiB);
    parentBudget._reset();
    expect(parentBudget.reserve(regionReservationBytes(caps.TEXTLAYER_BOOK_MAX_BYTES))).toBe(true);
    parentBudget._reset();
  });

  it('the parent-budget assertion throws for an inverted fixture (RECOVERY_PARENT_HEAP_MAX 192 MiB, BOOK 48 MiB -> 192 < 288 -> throws; 256 MiB throws too since decision d)', () => {
    expect(() => assertCapInvariants({ ...CAP_VALUES, RECOVERY_PARENT_HEAP_MAX: 192 * MiB })).toThrow(/assertion 7/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, RECOVERY_PARENT_HEAP_MAX: 256 * MiB })).toThrow(/assertion 7/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, RECOVERY_PARENT_HEAP_MAX: 342 * MiB })).toThrow(/assertion 8/);
  });

  it('asserts COMPOSE_INPUT_MAX_BYTES >= TEXTLAYER_GZ_MAX_OUTPUT + COMPOSE_DOCLING_MD_MAX_BYTES + LLM_ASSIST_OVERLAY_MAX_BYTES (104 >= 64 + 32 + 8, #332), COMPOSE_OUTPUT_MAX_BYTES >= DOCLING_MD + BOOK (96 >= 80), COMPOSE_HEAP_MB 1024 >= 104*5 + 96*2 = 712, and RECOVERY_PARENT_HEAP_MAX <= MAIN_HEAP_MB / 3 (288 <= 341, decision d; was 1/4)', () => {
    expect(caps.COMPOSE_INPUT_MAX_BYTES).toBeGreaterThanOrEqual(caps.TEXTLAYER_GZ_MAX_OUTPUT + caps.COMPOSE_DOCLING_MD_MAX_BYTES + caps.LLM_ASSIST_OVERLAY_MAX_BYTES);
    expect(caps.COMPOSE_INPUT_MAX_BYTES * 5 + caps.COMPOSE_OUTPUT_MAX_BYTES * 2).toBe(712 * MiB);
    expect(caps.COMPOSE_OUTPUT_MAX_BYTES).toBeGreaterThanOrEqual(caps.COMPOSE_DOCLING_MD_MAX_BYTES + caps.TEXTLAYER_BOOK_MAX_BYTES);
    expect(caps.COMPOSE_HEAP_MB * MiB).toBeGreaterThanOrEqual(caps.COMPOSE_INPUT_MAX_BYTES * 5 + caps.COMPOSE_OUTPUT_MAX_BYTES * 2);
    expect(caps.RECOVERY_PARENT_HEAP_MAX).toBeLessThanOrEqual((caps.MAIN_HEAP_MB * MiB) / 3);
    expect(() => assertCapInvariants({ ...CAP_VALUES, COMPOSE_INPUT_MAX_BYTES: 64 * MiB })).toThrow(/assertion 1|assertion 3/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, COMPOSE_OUTPUT_MAX_BYTES: 64 * MiB })).toThrow(/assertion 4/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, COMPOSE_HEAP_MB: 640 })).toThrow(/assertion 5/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_RESPONSE_BYTES_PER_CHUNK: 64 * MiB })).toThrow(/assertion 6/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAIN_HEAP_MB: 512 })).toThrow(/assertion 8|assertion 9/);
  });

  it('#50 map caps: values per plan A4 and assertion 10 (MAX_MAPS_PER_BOOK <= MAX_REGIONS_PER_BOOK)', () => {
    expect(caps.MAP_RENDER_TIMEOUT_MS).toBe(120_000);
    expect(caps.MAP_RENDER_BATCH).toBe(16);
    expect(caps.MAP_PASS_EXTRA_CHILDREN).toBe(20);
    expect(caps.MAP_PNG_MAX_BYTES).toBe(8 * MiB);
    expect(caps.MAX_MAPS_PER_BOOK).toBe(500);
    expect(caps.MAP_RENDER_RSS_CAP_BYTES).toBe(768 * MiB);
    expect(caps.MAP_RENDER_RSS_CAP_BYTES).toBeLessThan(caps.TEXTLAYER_RSS_CAP_BYTES);
    expect(caps.MAP_RENDER_MAX_ATTEMPTS).toBe(2);
    expect(CAP_VALUES.MAX_REGIONS_PER_BOOK).toBe(5000);
    expect(CAP_VALUES.MAX_MAPS_PER_BOOK).toBe(500);
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_MAPS_PER_BOOK: 5000 })).not.toThrow();
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_MAPS_PER_BOOK: 5001 })).toThrow(/assertion 10/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_REGIONS_PER_BOOK: 499 })).toThrow(/assertion 10/);
  });

  it('#416 probe caps: LLM_ASSIST_PROBE_MS 15 min, LLM_ASSIST_PROBE_MAX_MS 6 h, LLM_ASSIST_BACKOFF_MAX_MS 240000; assertion 17 throws for PROBE_MS > PROBE_MAX_MS and for PROBE_MS <= BACKOFF_MAX_MS', () => {
    expect(caps.LLM_ASSIST_PROBE_MS).toBe(900_000);
    expect(caps.LLM_ASSIST_PROBE_MAX_MS).toBe(21_600_000);
    expect(CAP_VALUES.LLM_ASSIST_PROBE_MS).toBe(900_000);
    expect(CAP_VALUES.LLM_ASSIST_PROBE_MAX_MS).toBe(21_600_000);
    expect(CAP_VALUES.LLM_ASSIST_BACKOFF_MAX_MS).toBe(240_000);
    expect(() => assertCapInvariants({ ...CAP_VALUES, LLM_ASSIST_PROBE_MS: 21_600_000 })).not.toThrow();
    expect(() => assertCapInvariants({ ...CAP_VALUES, LLM_ASSIST_PROBE_MS: 21_600_001 })).toThrow(/assertion 17/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, LLM_ASSIST_PROBE_MS: 240_000 })).toThrow(/assertion 17/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, LLM_ASSIST_PROBE_MS: 240_001 })).not.toThrow();
  });

  /** The realistic chars-heavy fixture (decision d): integer tenths of 3-4 digits, 40 glyphs per line. */
  const SHAPE_WORKER = `
import v8 from 'node:v8';
import { encode, decode, encodeRegion, regionId } from ${JSON.stringify(path.resolve('src/main/services/recovery/codec.ts'))};
const SHA = 'a'.repeat(64);
const chars = (n, s) => Array.from({ length: n }, (_, j) => { const i = j + s; return { c: 'x', x0: 725 + i * 53, x1: 778 + i * 53, baseline: 7005 - (i % 8) * 124, size: 95, flags: i % 2 }; });
const region = (i) => ({ id: regionId(SHA, 1, [10, 10, 300, 400], i), page: 1, ordinal: i, bbox: [100, 100, 3000, 4000], pageSize: [6120, 7920], placement: 'token', error: null,
  lines: Array.from({ length: 8 }, (_, s) => ({ seq: s, dir: 0, hidden: 0, bbox: [725, 1002 + s * 124, 4008, 1109 + s * 124], text: 'row ' + i + ' ' + s + ' alpha beta gamma delta eps', chars: chars(40, s) })) });
const file = (n) => ({ format: 1, pdf_sha256: SHA, nonce: 'a1b2c3d4e5f60718', pages: [{ page: 1, width: 6120, height: 7920 }], status: 'ok', hidden_counts: {}, regions: Array.from({ length: n }, (_, i) => region(i)) });
decode(encode(file(2)));
const json = encode(file(540));
const jsonBytes = Buffer.byteLength(json);
globalThis.gc();
const before = process.memoryUsage().heapUsed;
const decoded = decode(json);
globalThis.gc();
const after = process.memoryUsage().heapUsed;
const sent = decoded.regions.map((r) => encodeRegion(r));
const ipcBytes = v8.serialize(sent).length;
const decodedIpcBytes = v8.serialize(decoded.regions).length;
process.stdout.write(JSON.stringify({ jsonBytes, regions: decoded.regions.length, heapRatio: (after - before) / jsonBytes, ipcRatio: ipcBytes / jsonBytes, decodedIpcRatio: decodedIpcBytes / jsonBytes }) + '\\n');
`;

  it('HEAP_PER_JSON_BYTE is measured: the retained heap of the decoded in-memory shape (integer tenths) on the realistic chars-heavy fixture is <= HEAP_PER_JSON_BYTE (5) per encoded JSON byte', () => {
    const { status, report, stderr } = forkTsxWorker(SHAPE_WORKER, ['--expose-gc']);
    expect(status, stderr).toBe(0);
    expect(report!.jsonBytes).toBeGreaterThan(4 * MiB);
    expect(report!.jsonBytes).toBeLessThan(6 * MiB);
    expect(report!.regions).toBe(540);
    expect(report!.heapRatio).toBeLessThanOrEqual(caps.HEAP_PER_JSON_BYTE);
  }, 60_000);

  it('IPC_COPY_PER_JSON_BYTE is measured: v8.serialize of the sent shape (EncodedRegion[], the compose import request) on the realistic chars-heavy fixture is <= IPC_COPY_PER_JSON_BYTE (1) per encoded JSON byte; the decoded objects would not be', () => {
    const { status, report, stderr } = forkTsxWorker(SHAPE_WORKER, ['--expose-gc']);
    expect(status, stderr).toBe(0);
    expect(report!.ipcRatio).toBeLessThanOrEqual(caps.IPC_COPY_PER_JSON_BYTE);
    expect(report!.decodedIpcRatio).toBeGreaterThan(caps.IPC_COPY_PER_JSON_BYTE);
  }, 60_000);

  it('encodeAssembled builds the same file JSON as encode from the header, pages and the encoded regions (the compose import-mode writer)', () => {
    const f = file();
    const assembled = encodeAssembled(f, f.pages, f.regions.map((r) => encodeRegion(r)));
    expect(assembled).toBe(encode(f));
    expect(decode(assembled)).toEqual(f);
    expect(() => encodeAssembled(f, f.pages, [{ ...encodeRegion(f.regions[0]), page: 9 }])).toThrow(CodecError);
  });

  it("the book accumulator over TEXTLAYER_BOOK_MAX_BYTES drops chars first, then marks the region 'error' with placement 'page_end'; result 'partial'", () => {
    // Step 1: chars dropping is enough
    let bookBytes = caps.TEXTLAYER_BOOK_MAX_BYTES - 50 * 1024;
    const fits = (bytes: number) => {
      if (bookBytes + bytes > caps.TEXTLAYER_BOOK_MAX_BYTES) return false;
      bookBytes += bytes;
      return true;
    };
    const r1 = region({ lines: [line(0, 'alpha', heavyChars(5000))] });
    const admitted = fitRegion(r1, fits, 'book');
    expect(admitted.partialReason).toBeNull();
    expect(r1.lines[0].chars).toBeNull();
    expect(r1.lines[0].text).toBe('alpha');
    expect(admitted.encodedBytes).toBe(encodedRegionBytes(r1));
    // Step 2: nothing fits -> lines dropped, error 'book', page_end, partial
    bookBytes = caps.TEXTLAYER_BOOK_MAX_BYTES;
    const r2 = region({ lines: [line(0, 'beta', heavyChars(10))] });
    const refused = fitRegion(r2, fits, 'book');
    expect(refused).toEqual({ encodedBytes: 0, partialReason: 'book' });
    expect(r2.lines).toEqual([]);
    expect(r2.error).toBe('book');
    expect(r2.placement).toBe('page_end');
    expect(TRANSIENT_PARTIAL_REASONS).not.toContain('book');
  });

  it("a file written at exactly TEXTLAYER_BOOK_MAX_BYTES reads back (writer <= reader): status 'ok', never 'unreadable'", () => {
    const target = caps.TEXTLAYER_BOOK_MAX_BYTES;
    const regions: RegionRecord[] = [];
    const big = 'q'.repeat(900 * 1024); // under the per-region cap
    for (let i = 0; i < 54; i++) regions.push(region({ ordinal: i, lines: [line(0, big)] }));
    const base = Buffer.byteLength(encode(file({ regions })));
    expect(base).toBeLessThan(target);
    regions.push(region({ ordinal: 54, lines: [line(0, 'z')] }));
    const withLast = Buffer.byteLength(encode(file({ regions })));
    expect(target - withLast).toBeLessThan(caps.MAX_REGION_ENCODED_BYTES - 4096);
    regions[54].lines[0].text = 'z'.repeat(target - withLast + 1);
    const f = file({ regions });
    const json = encode(f);
    expect(Buffer.byteLength(json)).toBe(target);
    const gz = encodeTextlayerGz(f);
    const read = readTextlayerGz(gz);
    expect(read.status).toBe('ok');
    if (read.status === 'ok') {
      expect(read.jsonBytes).toBe(target);
      expect(read.file.regions).toHaveLength(55);
    }
    expect(readTextlayerGz(gz, { pdf_sha256: SHA, nonce: NONCE }).status).toBe('ok');
    expect(readTextlayerGz(gz, { pdf_sha256: SHA_B, nonce: NONCE }).status).toBe('unreadable');
    expect(readTextlayerGz(gz, { pdf_sha256: SHA, nonce: '0000000000000000' }).status).toBe('unreadable');
  });

  it("reading a .textlayer.json.gz whose decompressed size exceeds TEXTLAYER_GZ_MAX_OUTPUT returns 'unreadable' (no throw)", () => {
    const gz = gzipSync(Buffer.alloc(caps.TEXTLAYER_GZ_MAX_OUTPUT + 1, 0x20));
    expect(gz.length).toBeLessThan(caps.TEXTLAYER_GZ_MAX_READ);
    expect(readTextlayerGz(gz)).toEqual({ status: 'unreadable' });
    expect(readTextlayerGz(Buffer.alloc(caps.TEXTLAYER_GZ_MAX_READ + 1))).toEqual({ status: 'unreadable' });
    expect(readTextlayerGz(Buffer.from('not gzip'))).toEqual({ status: 'unreadable' });
    expect(readTextlayerGz(gzipSync(Buffer.from('{"format":99}')))).toEqual({ status: 'unreadable' });
  });
});

describe('neutralise helpers (#273 P0, appendix §C.3)', () => {
  it("neutralisePdfText replaces control characters before the line-start rules: 'A\\n## Page 7' -> 'A ## Page 7' (no output line starts with '#')", () => {
    expect(neutralisePdfText('A\n## Page 7')).toBe('A ## Page 7');
    expect(neutralisePdfText('# heading')).toBe('＃ heading');
    expect(neutralisePdfText('x <!-- y --> z')).toBe('x ＜!-- y --＞ z');
    expect(neutralisePdfText('[Recovered table, PDF p.1]')).toBe('［Recovered table, PDF p.1]');
    expect(neutralisePdfText('\n[Recovered x').split('\n').some((l) => l.startsWith('#') || l.startsWith('[Recovered '))).toBe(false);
  });

  it("replaces each of \\r, \\u0085, \\u2028, \\u2029, \\t and \\u0000 with one space ('a\\u2028b' -> 'a b')", () => {
    for (const c of ['\r', '\u0085', ' ', ' ', '\t', '\u0000', '\u007f', '\u009f']) {
      expect(neutralisePdfText(`a${c}b`)).toBe('a b');
    }
    expect(neutralisePdfText('a b')).toBe('a b');
  });

  it("neutraliseDoclingMd replaces a literal '__DM_PAGE_BREAK__' in text with '＿＿DM_PAGE_BREAK__' and keeps a whole-line per-conversion sentinel '__DM_PAGE_BREAK_a1b2c3d4e5f60718__'", () => {
    const md = 'before __DM_PAGE_BREAK__ after\n__DM_PAGE_BREAK_a1b2c3d4e5f60718__\n__DM_PAGE_BREAK_a1b2c3d4e5f60718__ tail\n<!-- image -->\n<!-- dm:pic abc -->\n## Page 3\n#  page 4 \n[Recovered x';
    const out = neutraliseDoclingMd(md, 'a1b2c3d4e5f60718');
    expect(out.split('\n')).toEqual([
      'before ＿＿DM_PAGE_BREAK__ after',
      '__DM_PAGE_BREAK_a1b2c3d4e5f60718__',
      '＿＿DM_PAGE_BREAK_a1b2c3d4e5f60718__ tail',
      '<!-- image -->',
      '＜!-- dm:pic abc --＞',
      '＃＃ Page 3',
      '＃  page 4 ',
      '［Recovered x',
    ]);
  });
});

describe('parent budget (#273 P0/P5, appendix §A, NEW-1)', () => {
  beforeEach(() => parentBudget._reset());
  afterEach(() => parentBudget._reset());

  it('parentBudget.reserve(bytes) returns false when used + bytes > RECOVERY_PARENT_HEAP_MAX (cap 288 MiB since decision d: used 230 MiB, reserve 60 MiB -> false, used stays 230 MiB)', () => {
    expect(parentBudget.reserve(230 * MiB)).toBe(true);
    expect(parentBudget.reserve(60 * MiB)).toBe(false);
    expect(parentBudget.used).toBe(230 * MiB);
    expect(parentBudget.reserve(58 * MiB)).toBe(true);
    expect(parentBudget.used).toBe(288 * MiB);
    expect(parentBudget.reserve(1)).toBe(false);
  });

  it('admitting a region reserves encodedBytes * (5 + 1) since decision d: a 1 MiB encoded region raises used by 6 MiB', () => {
    expect(regionReservationBytes(1 * MiB)).toBe(6 * MiB);
    const r = region({ lines: [line(0, 'alpha', heavyChars(5000))] });
    const bytes = encodedRegionBytes(r);
    const admitted = fitRegion(r, (b) => parentBudget.reserve(regionReservationBytes(b)), 'parent_budget');
    expect(admitted).toEqual({ encodedBytes: bytes, partialReason: null });
    expect(parentBudget.used).toBe(bytes * 6);
    expect(r.lines[0].chars).not.toBeNull();
  });

  it("on overflow the region's chars are dropped and the reservation retried; still over -> region error/page_end, lines dropped, result 'partial' with reason 'parent_budget'", () => {
    // chars dropped is enough
    parentBudget.reserve(caps.RECOVERY_PARENT_HEAP_MAX - 64 * 1024);
    const r1 = region({ lines: [line(0, 'alpha', heavyChars(5000))] });
    const a1 = fitRegion(r1, (b) => parentBudget.reserve(regionReservationBytes(b)), 'parent_budget');
    expect(a1.partialReason).toBeNull();
    expect(r1.lines[0].chars).toBeNull();
    expect(r1.error).toBeNull();
    // nothing fits
    parentBudget._reset();
    parentBudget.reserve(caps.RECOVERY_PARENT_HEAP_MAX);
    const r2 = region({ lines: [line(0, 'beta', heavyChars(10))] });
    const a2 = fitRegion(r2, (b) => parentBudget.reserve(regionReservationBytes(b)), 'parent_budget');
    expect(a2).toEqual({ encodedBytes: 0, partialReason: 'parent_budget' });
    expect(r2.lines).toEqual([]);
    expect(r2.error).toBe('parent_budget');
    expect(r2.placement).toBe('page_end');
    expect(TRANSIENT_PARTIAL_REASONS).toContain('parent_budget');
  });

  it('release in finally after compose or composeFallback returns used to its value before the import (0 after one import settles, also when compose throws)', () => {
    const runImport = (compose: () => void) => {
      const reserved = regionReservationBytes(3 * MiB);
      expect(parentBudget.reserve(reserved)).toBe(true);
      try {
        compose();
      } finally {
        parentBudget.release(reserved);
      }
    };
    runImport(() => undefined);
    expect(parentBudget.used).toBe(0);
    expect(() => runImport(() => { throw new Error('compose crashed'); })).toThrow('compose crashed');
    expect(parentBudget.used).toBe(0);
    parentBudget.release(1 * MiB);
    expect(parentBudget.used).toBe(0); // never negative
  });
});

function currentSidecar(over: Partial<Sidecar> = {}): Sidecar {
  return {
    format: SIDECAR_FORMAT,
    pdf_sha256: SHA,
    nonce: NONCE,
    recovery_version: RECOVERY_VERSION,
    docling_format: DOCLING_FORMAT,
    textlayer_format: TEXTLAYER_FORMAT,
    md_sha: SHA_B,
    counts: { table_high: 3 },
    hidden_counts: {},
    page_box_mismatch_pages: 0,
    textlayer_status: 'ok',
    partial_reasons: [],
    compose: 'ok',
    ...over,
  };
}

describe('sidecar staleness (#273 P0, appendix §H.0, NEW-2, NEW-3)', () => {
  it('TRANSIENT_PARTIAL_REASONS is exactly queue_timeout, budget, timeout, rss, protocol, parent_budget, crash; pages, lines, chars, regions, response, book, docling_md are not in it', () => {
    expect([...TRANSIENT_PARTIAL_REASONS]).toEqual(['queue_timeout', 'budget', 'timeout', 'rss', 'protocol', 'parent_budget', 'crash']);
    for (const d of ['pages', 'lines', 'chars', 'regions', 'response', 'book', 'docling_md']) {
      expect(TRANSIENT_PARTIAL_REASONS).not.toContain(d);
    }
  });

  it('isSidecarCurrent returns true for a full current sidecar: pdf_sha256 === expectSha, current versions, compose ok, gz exists, textlayer_status ok', () => {
    expect(isSidecarCurrent(currentSidecar(), SHA, { gzExists: true })).toBe(true);
  });

  it('isSidecarCurrent returns false for a missing sidecar (null)', () => {
    expect(isSidecarCurrent(null, SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(undefined, SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent('{}', SHA, { gzExists: true })).toBe(false);
  });

  it('isSidecarCurrent returns false when sc.pdf_sha256 !== expectSha (sha A vs B)', () => {
    expect(isSidecarCurrent(currentSidecar({ pdf_sha256: SHA }), SHA_B, { gzExists: true })).toBe(false);
  });

  it('isSidecarCurrent returns false for recovery_version RECOVERY_VERSION - 1 or an older format; an older docling_format or textlayer_format is conversion staleness (#333: isConversionCurrent), not recovery staleness', () => {
    expect(isSidecarCurrent(currentSidecar({ recovery_version: RECOVERY_VERSION - 1 }), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(currentSidecar({ format: SIDECAR_FORMAT - 1 }), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(currentSidecar({ docling_format: DOCLING_FORMAT - 1 }), SHA, { gzExists: true })).toBe(true);
    expect(isSidecarCurrent(currentSidecar({ textlayer_format: TEXTLAYER_FORMAT - 1 }), SHA, { gzExists: true })).toBe(true);
    expect(isConversionCurrent(currentSidecar({ docling_format: DOCLING_FORMAT - 1 }))).toBe(false);
    expect(isConversionCurrent(currentSidecar({ textlayer_format: TEXTLAYER_FORMAT - 1 }))).toBe(false);
  });

  it("isSidecarCurrent returns false for compose 'fallback'", () => {
    expect(isSidecarCurrent(currentSidecar({ compose: 'fallback' }), SHA, { gzExists: true })).toBe(false);
  });

  it('isSidecarCurrent returns false when gzExists is false', () => {
    expect(isSidecarCurrent(currentSidecar(), SHA, { gzExists: false })).toBe(false);
  });

  it("isSidecarCurrent returns false for textlayer_status 'partial' with reasons ['queue_timeout'], and true for 'partial' with only ['pages'] (deterministic)", () => {
    expect(isSidecarCurrent(currentSidecar({ textlayer_status: 'partial', partial_reasons: ['queue_timeout'] }), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(currentSidecar({ textlayer_status: 'partial', partial_reasons: ['pages', 'crash'] }), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(currentSidecar({ textlayer_status: 'partial', partial_reasons: ['pages'] }), SHA, { gzExists: true })).toBe(true);
  });

  it("#437 (f): isSidecarCurrent returns false when partial_reasons holds a word that is not a PartialReason (['bogus'], ok or partial status)", () => {
    expect(isSidecarCurrent(currentSidecar({ partial_reasons: ['bogus'] }), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(currentSidecar({ textlayer_status: 'partial', partial_reasons: ['pages', 'bogus'] }), SHA, { gzExists: true })).toBe(false);
  });
});

describe('RECOVERY_WORDS (#273 P0, SEC note)', () => {
  it("is a Map: lookups of '__proto__', 'constructor' and 'toString' return 'unknown'", () => {
    expect(RECOVERY_WORDS).toBeInstanceOf(Map);
    for (const k of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '']) {
      expect(RECOVERY_WORDS.get(k)).toBeUndefined();
      expect(recoveryWord(k)).toBe('unknown');
    }
    expect(recoveryWord(42)).toBe('unknown');
    expect(recoveryWord(null)).toBe('unknown');
    expect(recoveryWord('covered')).toBe('covered');
  });

  it("contains 'rejected_partial' alongside adopted_same_text, rejected_selftest, rejected_busy and rejected_error", () => {
    for (const w of ['rejected_partial', 'adopted_same_text', 'rejected_selftest', 'rejected_busy', 'rejected_error']) {
      expect(RECOVERY_WORDS.get(w)).toBe(w);
    }
    for (const w of ['ok', 'partial', 'fallback', 'not_run', 'unknown', 'queue_timeout', 'pages']) {
      expect(recoveryWord(w)).toBe(w);
    }
  });
});

describe('iteration-5 caps and predicate (#273 P0, Critic iteration 4 R3, R11)', () => {
  it("R11: isSidecarCurrent returns false (stale) for partial_reasons 'queue_timeout' (a string, not an array), for partial_reasons null, and for ['ok', 7] (a non-string member)", () => {
    const bad = (partial_reasons: unknown) => ({ ...currentSidecar(), partial_reasons });
    expect(isSidecarCurrent(bad('queue_timeout'), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(bad(null), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(bad(['ok', 7]), SHA, { gzExists: true })).toBe(false);
    expect(isSidecarCurrent(bad(undefined), SHA, { gzExists: true })).toBe(false);
  });
});

/** Runs `source` as a `.mts` worker under `node --import tsx` (cwd = repo root) and parses its last stdout line. */
function forkTsxWorker(source: string, nodeArgs: string[] = [], env: NodeJS.ProcessEnv = {}): { status: number | null; report: Record<string, number> | null; stderr: string } {
  const dir = fs.mkdtempSync(path.join(process.env.DATA_DIR!, 'worker-'));
  const workerPath = path.join(dir, 'worker.mts');
  fs.writeFileSync(workerPath, source.replace(/__WORKER_DIR__/g, JSON.stringify(dir)));
  const res = spawnSync(process.execPath, [...nodeArgs, '--import', 'tsx', workerPath], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', ...env },
    encoding: 'utf8',
    timeout: 120_000,
  });
  const last = res.stdout.trim().split('\n').pop() ?? '';
  let report: Record<string, number> | null = null;
  try {
    report = JSON.parse(last);
  } catch {
    report = null;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: res.status, report, stderr: res.stderr };
}

/**
 * Forks the HEAP_PER_MD_BYTE worker (plan Phase 0 acceptance, N5-1, N6-2) and returns its JSON report. #334: with
 * `nonce` the worker passes `{ blockNonce: nonce }` to `processUpload` (so `parseSections` normalises as in production),
 * samples the heap through the per-call `opts.heapProbe` right after the join, and reports the chunker's
 * `lastTableReport` and its fallback warnings; `fixture` is the path of a pre-written md (else the default fixture).
 */
function runHeapWorker(mdMiB: number, extraNodeArgs: string[] = [], opts: { nonce?: string; fixture?: string } = {}): { status: number | null; report: Record<string, number> | null; stderr: string } {
  const src = path.resolve('src/main');
  const worker = `
import v8 from 'node:v8';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseService } from ${JSON.stringify(path.join(src, 'services/database/sqlite.ts'))};
import { MarkdownExtractor } from ${JSON.stringify(path.join(src, 'services/markdown/MarkdownExtractor.ts'))};
import { VectorizationService } from ${JSON.stringify(path.join(src, 'services/rag/VectorizationService.ts'))};
import { DocumentChunker, TABLE_FALLBACK_WARNING } from ${JSON.stringify(path.join(src, 'utils/chunking.ts'))};
const dir = __WORKER_DIR__;
const nonce = ${JSON.stringify(opts.nonce ?? null)};
const fixture = ${JSON.stringify(opts.fixture ?? null)};
const used = () => v8.getHeapStatistics().used_heap_size;
const samples = {};
let maxSample = 0;
const sample = (k) => { const u = used(); samples[k] = Math.max(samples[k] ?? 0, u); maxSample = Math.max(maxSample, u); };
// >= 95% ASCII with one fullwidth character per ~1 KiB block (two-byte string), headings every 32 blocks.
const mdPath = fixture ?? path.join(dir, 'fixture.md');
if (fixture === null) {
  const out = fs.openSync(mdPath, 'w');
  const para = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega 12 34 56 78 90\\n';
  let written = 0, i = 0;
  const target = ${mdMiB} * 1024 * 1024;
  while (written < target) {
    const block = (i % 32 === 0 ? '## Section ' + i + '\\n\\n' : '') + para.repeat(7) + '\\uFF03\\n';
    fs.writeSync(out, block); written += Buffer.byteLength(block); i++;
  }
  fs.closeSync(out);
}
const mdBytes = fs.statSync(mdPath).size;
const db = new DatabaseService(path.join(dir, 'heap.sqlite'));
const chroma = { isHealthy: async () => true, generateEmbeddings: async (t) => t.map(() => [0]), addDocuments: async () => { sample('inside_add'); } };
const extractor = new MarkdownExtractor(db, { maxFileSizeMB: 200 });
const vectorizer = new VectorizationService(chroma, db);
let warns = 0;
const origWarn = console.warn;
console.warn = (...a) => { if (a[0] === TABLE_FALLBACK_WARNING) warns++; else origWarn(...a); };
let table = null;
const orig = DocumentChunker.prototype.chunkSections;
DocumentChunker.prototype.chunkSections = function (s, o) {
  sample('after_parseSections');
  const r = orig.call(this, s, { ...o, heapProbe: () => sample('after_join') });
  sample('after_chunkSections');
  table = this.lastTableReport;
  return r;
};
const baseline = used();
const { document, chunks } = await extractor.processUpload('global', null, 'heap-fixture', mdPath, 'heap.md', mdBytes, undefined,
  nonce === null ? undefined : { blockNonce: nonce });
await vectorizer.vectorizeDocument({ scope: 'global', sourceName: 'heap-fixture' }, document.id, chunks, 'heap.md');
const maxDelta = maxSample - baseline;
const ratios = Object.fromEntries(Object.entries(samples).map(([k, v]) => ['ratio_' + k, (v - baseline) / mdBytes]));
process.stdout.write(JSON.stringify({ mdBytes, chunks: chunks.length, baseline, maxDelta, ratio: maxDelta / mdBytes, ...ratios,
  warns, mode: table?.mode ?? null, tables: table ? table.whole + table.split + table.carried : null, H: table?.H ?? null,
  maxH: table?.maxH ?? null, N: table?.N ?? null, W: table?.W ?? null }) + '\\n');
db.close();
process.exit(0);
`;
  return forkTsxWorker(worker, extraNodeArgs);
}

// #334 / #426 nonce heap fixtures (synthetic [EXAMPLE] data): `__fixtures__/heapFixtures.ts`.

/** One 20 MiB heap case: `nonce` (default HEAP_NONCE; null = a `.md` upload) and fixture options (#426). */
function runNonceHeapCase(kind: HeapKind, param = 0, nonce: string | null = HEAP_NONCE, fx: { twoByte?: boolean } = {}) {
  // nosemgrep: path-join-resolve-traversal -- per-file test DATA_DIR; kind is a fixed fixture name from this file
  const file = path.join(process.env.DATA_DIR!, `heap-334-${kind}.md`);
  fs.writeFileSync(file, heapFixture(kind, 20 * MiB, { param, twoByte: fx.twoByte }));
  try {
    return runHeapWorker(20, [], { ...(nonce === null ? {} : { nonce }), fixture: file });
  } finally {
    fs.rmSync(file, { force: true });
  }
}

describe('iteration-7 caps and indexing slot (#273 P0, O14, N6-1, N6-2, hardening B)', () => {
  it('MAX_INDEX_MD_BYTES is 32 MiB (33554432; iteration 10, O21) and HEAP_PER_MD_BYTE is 8; caps.ts asserts 9a HEAP_PER_MD_BYTE * (MAX_INDEX_MD_BYTES + MAX_CAMPAIGN_MD_BYTES) + RECOVERY_PARENT_HEAP_MAX <= MAIN_HEAP_MB * MiB * 11/16 (8 x 32 + 8 x 8 + 288 = 608 <= 704, decision d)', () => {
    expect(caps.MAX_INDEX_MD_BYTES).toBe(33_554_432);
    expect(caps.HEAP_PER_MD_BYTE).toBe(8);
    const lhs = caps.HEAP_PER_MD_BYTE * (caps.MAX_INDEX_MD_BYTES + caps.MAX_CAMPAIGN_MD_BYTES) + caps.RECOVERY_PARENT_HEAP_MAX;
    expect(lhs).toBe(608 * MiB);
    expect(lhs).toBeLessThanOrEqual((caps.MAIN_HEAP_MB * MiB * 11) / 16);
    expect((caps.MAIN_HEAP_MB * MiB * 11) / 16).toBe(704 * MiB);
  });

  it('assertion 9a throws for an inverted fixture (MAX_INDEX_MD_BYTES 64 MiB: 8 x 64 + 8 x 8 + 288 = 864 > 704 -> throws)', () => {
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_INDEX_MD_BYTES: 64 * MiB })).toThrow(/assertion 9a/);
  });

  it('indexingSlot is a FIFO semaphore of 1: a second acquire resolves only after the first release; a waiter past INDEXING_SLOT_WAIT_MS (fake timers, 7200001 ms; O16, not the 10-min child cap) resolves { status: "timeout" } and leaves the queue', async () => {
    vi.useFakeTimers();
    try {
      const a = await indexingSlot.acquire();
      expect(a.status).toBe('ok');
      expect(indexingSlot.holders).toBe(1);
      let bResolved: unknown = null;
      const b = indexingSlot.acquire().then((r) => { bResolved = r; return r; });
      expect(indexingSlot.queueLength).toBe(1);
      await vi.advanceTimersByTimeAsync(7_199_999);
      expect(bResolved).toBeNull();
      await vi.advanceTimersByTimeAsync(2);
      expect(bResolved).toMatchObject({ status: 'timeout' });
      expect((bResolved as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(7_200_000);
      expect(indexingSlot.queueLength).toBe(0);
      // FIFO grant after release
      let cResolved: unknown = null;
      indexingSlot.acquire().then((r) => { cResolved = r; if (r.status === 'ok') r.permit.release(); });
      await vi.advanceTimersByTimeAsync(0);
      expect(cResolved).toBeNull();
      if (a.status === 'ok') a.permit.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(cResolved).toMatchObject({ status: 'ok' });
      expect(indexingSlot.holders).toBe(0);
      await b;
    } finally {
      vi.useRealTimers();
    }
  });

  it('HEAP_PER_MD_BYTE is measured (N6-2): a forked worker runs processUpload + chunkSections + vectorizeDocument (stubbed Chroma) on a >= 20 MiB synthetic md that is >= 95% ASCII with sparse characters neutralisation turns into fullwidth (two-byte string); v8.getHeapStatistics().used_heap_size is sampled after parseSections, after chunkSections and inside the stubbed add with no gc() between stages; max(sample - baseline) / Buffer.byteLength(md) <= 8', () => {
    const { status, report, stderr } = runHeapWorker(20);
    expect(status, stderr).toBe(0);
    expect(report).not.toBeNull();
    expect(report!.mdBytes).toBeGreaterThanOrEqual(20 * MiB);
    expect(report!.chunks).toBeGreaterThan(1000);
    expect(report!.ratio).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 120_000);

  it('HEAP_PER_MD_BYTE falsification run (N6-2): a forked worker with --max-old-space-size = baseline MiB + ceil(8 x Buffer.byteLength(md) / MiB) completes the same pipeline on the same fixture (exit code 0, no heap OOM)', () => {
    const first = runHeapWorker(20);
    expect(first.status, first.stderr).toBe(0);
    const baselineMiB = Math.ceil(first.report!.baseline / MiB);
    const heapMb = baselineMiB + Math.ceil((caps.HEAP_PER_MD_BYTE * first.report!.mdBytes) / MiB);
    const second = runHeapWorker(20, [`--max-old-space-size=${heapMb}`]);
    expect(second.status, second.stderr).toBe(0);
    expect(second.report!.ratio).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);

  it('PHASE_S_CLEANUP_WAIT_MS is 30000', () => {
    expect(caps.PHASE_S_CLEANUP_WAIT_MS).toBe(30_000);
  });
});

describe('iteration-8 indexing slot (#273 P0, O16, H2, security hardening note)', () => {
  afterEach(() => vi.useRealTimers());

  it('INDEXING_SLOT_WAIT_MS is 7200000 and TEXTLAYER_QUEUE_WAIT_PER_JOB_MS stays 600000; a slot waiter at 600001 ms (fake timers) is still queued', async () => {
    expect(caps.INDEXING_SLOT_WAIT_MS).toBe(7_200_000);
    expect(caps.TEXTLAYER_QUEUE_WAIT_PER_JOB_MS).toBe(600_000);
    vi.useFakeTimers();
    const a = await indexingSlot.acquire();
    let bResolved: unknown = null;
    const b = indexingSlot.acquire().then((r) => { bResolved = r; return r; });
    await vi.advanceTimersByTimeAsync(600_001);
    expect(bResolved).toBeNull();
    expect(indexingSlot.queueLength).toBe(1);
    if (a.status === 'ok') a.permit.release();
    const r = await b;
    expect(r.status).toBe('ok');
    if (r.status === 'ok') r.permit.release();
    expect(indexingSlot.holders).toBe(0);
  });

  it("a nested acquire inside indexingSlot.run (AsyncLocalStorage holder token) throws synchronously 'indexingSlot: nested acquire' before enqueuing; queue length stays 0 and holder count stays 1", async () => {
    const r = await indexingSlot.run(async () => {
      expect(() => indexingSlot.acquire()).toThrow('indexingSlot: nested acquire');
      expect(indexingSlot.queueLength).toBe(0);
      expect(indexingSlot.holders).toBe(1);
      await expect(indexingSlot.run(() => 1)).rejects.toThrow('indexingSlot: nested acquire');
      return 'done';
    });
    expect(r).toMatchObject({ status: 'ok', value: 'done' });
    expect(indexingSlot.holders).toBe(0);
  });

  it("a timed-out waiter is dequeued and never granted: after its timeout a release() leaves holder count 0 and the waiter's fn is called 0 times", async () => {
    vi.useFakeTimers();
    const a = await indexingSlot.acquire();
    const fn = vi.fn(async () => 'ran');
    const b = indexingSlot.run(fn, { waitMs: 1000 });
    await vi.advanceTimersByTimeAsync(1001);
    expect(await b).toMatchObject({ status: 'timeout' });
    expect(indexingSlot.queueLength).toBe(0);
    if (a.status === 'ok') a.permit.release();
    await vi.advanceTimersByTimeAsync(10);
    expect(indexingSlot.holders).toBe(0);
    expect(fn).toHaveBeenCalledTimes(0);
  });

  it('timeout vs grant on the same tick is atomic: release() grants the head waiter before its timer callback runs; the callback then does nothing, fn runs once and the permit is released afterwards (holder count 0, never dropped)', async () => {
    vi.useFakeTimers();
    const a = await indexingSlot.acquire();
    const fn = vi.fn(async () => 'ran');
    const b = indexingSlot.run(fn, { waitMs: 1000 });
    await vi.advanceTimersByTimeAsync(999);
    if (a.status === 'ok') a.permit.release(); // synchronous grant, timer cleared
    expect(indexingSlot.holders).toBe(1);
    expect(indexingSlot.queueLength).toBe(0);
    await vi.advanceTimersByTimeAsync(5); // the 1000 ms callback would fire here; it finds no waiter
    expect(await b).toMatchObject({ status: 'ok', value: 'ran' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(indexingSlot.holders).toBe(0);
  });

  it('holder count returns to 0 after a wait timeout, after fn throws, and after a normal release (three cases)', async () => {
    vi.useFakeTimers();
    const a = await indexingSlot.acquire();
    const t = indexingSlot.run(() => 'x', { waitMs: 10 });
    await vi.advanceTimersByTimeAsync(11);
    expect((await t).status).toBe('timeout');
    if (a.status === 'ok') a.permit.release();
    expect(indexingSlot.holders).toBe(0);
    vi.useRealTimers();
    await expect(indexingSlot.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(indexingSlot.holders).toBe(0);
    const ok = await indexingSlot.run(async () => 'fine');
    expect(ok).toMatchObject({ status: 'ok', value: 'fine' });
    expect(indexingSlot.holders).toBe(0);
  });
});

describe('iteration-9 slots and assertion 9 (#273 P0, O17, O18, O19, architect iteration 8)', () => {
  afterEach(() => vi.useRealTimers());

  it('MAX_CAMPAIGN_MD_BYTES is 8 MiB (8388608) and INDEXING_SLOT_ROUTE_WAIT_MS is 30000; INDEXING_SLOT_WAIT_MS stays 7200000', () => {
    expect(caps.MAX_CAMPAIGN_MD_BYTES).toBe(8_388_608);
    expect(caps.INDEXING_SLOT_ROUTE_WAIT_MS).toBe(30_000);
    expect(caps.INDEXING_SLOT_WAIT_MS).toBe(7_200_000);
  });

  it('assertion 9a throws for an inverted fixture with MAX_CAMPAIGN_MD_BYTES 32 MiB (8 x 32 + 8 x 32 + 288 = 800 > 704; the 16 MiB fixture gives 672 and does not throw)', () => {
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_CAMPAIGN_MD_BYTES: 32 * MiB })).toThrow(/assertion 9a/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, MAX_CAMPAIGN_MD_BYTES: 16 * MiB })).not.toThrow();
  });

  it("indexingSlot.acquire({ waitMs: INDEXING_SLOT_ROUTE_WAIT_MS }) times out at 30001 ms (fake timers) with { status: 'timeout' } and leaves the queue; at 29999 ms it is still queued; a waiter with the default 2 h cap is still queued at 30001 ms", async () => {
    vi.useFakeTimers();
    const a = await indexingSlot.acquire();
    let routeResolved: unknown = null;
    const route = indexingSlot.acquire({ waitMs: caps.INDEXING_SLOT_ROUTE_WAIT_MS }).then((r) => { routeResolved = r; return r; });
    let bgResolved: unknown = null;
    const bg = indexingSlot.acquire().then((r) => { bgResolved = r; if (r.status === 'ok') r.permit.release(); return r; });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(routeResolved).toBeNull();
    expect(indexingSlot.queueLength).toBe(2);
    await vi.advanceTimersByTimeAsync(2);
    expect(routeResolved).toMatchObject({ status: 'timeout' });
    expect((routeResolved as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(30_000);
    expect(bgResolved).toBeNull();
    expect(indexingSlot.queueLength).toBe(1);
    if (a.status === 'ok') a.permit.release();
    await route;
    expect((await bg).status).toBe('ok');
    expect(indexingSlot.holders).toBe(0);
  });

  it("campaignIndexSlot.tryRun(fn) runs fn when free (holder count 1 inside fn, 0 after); while held it returns { status: 'busy' } synchronously, fn is called 0 times, no timer is created and the queue length stays 0", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const first = campaignIndexSlot.tryRun(async () => { expect(campaignIndexSlot.holders).toBe(1); await gate; return 'first'; });
    expect(first).toBeInstanceOf(Promise);
    const fn = vi.fn(async () => 'second');
    const timersBefore = vi.getTimerCount();
    const busy = campaignIndexSlot.tryRun(fn);
    expect(busy).toEqual({ status: 'busy' });
    expect(fn).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(timersBefore);
    expect(indexingSlot.queueLength).toBe(0);
    release();
    expect(await first).toEqual({ status: 'ok', value: 'first' });
    expect(campaignIndexSlot.holders).toBe(0);
  });

  it('campaignIndexSlot and indexingSlot are independent: holding one does not change the holder count or queue length of the other', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const c = campaignIndexSlot.tryRun(() => gate);
    expect(campaignIndexSlot.holders).toBe(1);
    expect(indexingSlot.holders).toBe(0);
    const i = await indexingSlot.acquire();
    expect(i.status).toBe('ok');
    expect(indexingSlot.holders).toBe(1);
    expect(campaignIndexSlot.holders).toBe(1);
    expect(indexingSlot.queueLength).toBe(0);
    release();
    await c;
    expect(campaignIndexSlot.holders).toBe(0);
    expect(indexingSlot.holders).toBe(1);
    if (i.status === 'ok') i.permit.release();
    expect(indexingSlot.holders).toBe(0);
  });

  it('campaignIndexSlot.tryRun releases in finally: holder count is 0 after fn throws', async () => {
    const r = campaignIndexSlot.tryRun(async () => { throw new Error('boom'); });
    await expect(r).rejects.toThrow('boom');
    expect(campaignIndexSlot.holders).toBe(0);
    expect(campaignIndexSlot.tryRun(() => 1)).toBeInstanceOf(Promise);
  });

  it("doclingSlot is a FIFO semaphore of 1: a second acquire resolves only after the first release; a waiter at 7200001 ms is still queued and one past DOCLING_SLOT_WAIT_MS (fake timers, 21600001 ms; iteration 10, O22) resolves { status: 'timeout' } and leaves the queue; a nested acquire inside doclingSlot.run throws 'doclingSlot: nested acquire' before enqueuing", async () => {
    vi.useFakeTimers();
    const a = await doclingSlot.acquire();
    let bResolved: unknown = null;
    const b = doclingSlot.acquire().then((r) => { bResolved = r; return r; });
    await vi.advanceTimersByTimeAsync(7_200_001);
    expect(bResolved).toBeNull();
    expect(doclingSlot.queueLength).toBe(1);
    await vi.advanceTimersByTimeAsync(21_600_001 - 7_200_001);
    expect(bResolved).toMatchObject({ status: 'timeout' });
    expect((bResolved as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(21_600_000);
    expect(doclingSlot.queueLength).toBe(0);
    let cResolved: unknown = null;
    const c = doclingSlot.acquire().then((r) => { cResolved = r; if (r.status === 'ok') r.permit.release(); return r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(cResolved).toBeNull();
    if (a.status === 'ok') a.permit.release();
    await c;
    expect(cResolved).toMatchObject({ status: 'ok' });
    await b;
    vi.useRealTimers();
    await doclingSlot.run(async () => {
      expect(() => doclingSlot.acquire()).toThrow('doclingSlot: nested acquire');
      expect(doclingSlot.queueLength).toBe(0);
    });
    expect(doclingSlot.holders).toBe(0);
  });
});

describe('iteration-10 caps, assertion 9b and slot tokens (#273 P0, O21, O22, O23, F9-1, F9-2, architect iteration 9 fixes 1, 3, 4)', () => {
  afterEach(() => { vi.useRealTimers(); ragUploadGate._reset(); });

  it('DOCLING_SLOT_WAIT_MS is 21600000 (6 h) and INDEXING_SLOT_WAIT_MS stays 7200000 (2 h); doclingSlot.acquire with the default cap is still queued at 7200001 ms', async () => {
    expect(caps.DOCLING_SLOT_WAIT_MS).toBe(21_600_000);
    expect(caps.INDEXING_SLOT_WAIT_MS).toBe(7_200_000);
    vi.useFakeTimers();
    const a = await doclingSlot.acquire();
    let resolved: unknown = null;
    const b = doclingSlot.acquire().then((r) => { resolved = r; if (r.status === 'ok') r.permit.release(); return r; });
    await vi.advanceTimersByTimeAsync(7_200_001);
    expect(resolved).toBeNull();
    if (a.status === 'ok') a.permit.release();
    expect((await b).status).toBe('ok');
  });

  it('MAX_RAG_UPLOADS_IN_FLIGHT (public pool) is 2, RAG_UPLOAD_ADMIN_SLOTS is 1 (iteration 11, O26) and RAG_UPLOAD_BODY_TIMEOUT_MS is 120000', () => {
    expect(caps.MAX_RAG_UPLOADS_IN_FLIGHT).toBe(2);
    expect(caps.RAG_UPLOAD_ADMIN_SLOTS).toBe(1);
    expect(caps.RAG_UPLOAD_BODY_TIMEOUT_MS).toBe(120_000);
  });

  it("ragUploadGate public pool: two tryEnter({ admin: false }) calls return true, a third returns false without queuing anything; calling one admitted request's release twice lowers the count by 1 only; count is 0 after both admitted requests release", () => {
    const r1 = ragUploadGate.tryEnter({ admin: false });
    const r2 = ragUploadGate.tryEnter({ admin: false });
    expect(r1).toBeTypeOf('function');
    expect(r2).toBeTypeOf('function');
    expect(ragUploadGate.tryEnter({ admin: false })).toBeNull();
    expect(ragUploadGate.publicInFlight).toBe(2);
    r1!();
    r1!();
    expect(ragUploadGate.publicInFlight).toBe(1);
    r2!();
    expect(ragUploadGate.publicInFlight).toBe(0);
    expect(ragUploadGate.adminInFlight).toBe(0);
  });

  it("ALS { held } token: a promise started inside indexingSlot.run(fn) that calls indexingSlot.acquire() after fn returned and the slot was released does not throw 'indexingSlot: nested acquire' and is granted (holder count 1, then 0 after its release)", async () => {
    let released!: () => void;
    const releasedGate = new Promise<void>((r) => { released = r; });
    let later!: Promise<unknown>;
    await indexingSlot.run(async () => {
      later = releasedGate.then(() => indexingSlot.acquire());
      return 'first';
    });
    expect(indexingSlot.holders).toBe(0);
    released();
    const r = (await later) as { status: string; permit?: { release(): void } };
    expect(r.status).toBe('ok');
    expect(indexingSlot.holders).toBe(1);
    r.permit!.release();
    expect(indexingSlot.holders).toBe(0);
  });

  it("ALS { held } token: the same false-nested continuation on doclingSlot does not throw 'doclingSlot: nested acquire' and is granted", async () => {
    let released!: () => void;
    const releasedGate = new Promise<void>((r) => { released = r; });
    let later!: Promise<unknown>;
    await doclingSlot.run(async () => {
      later = releasedGate.then(() => doclingSlot.run(async () => 'again'));
    });
    released();
    expect(await later).toMatchObject({ status: 'ok', value: 'again' });
    expect(doclingSlot.holders).toBe(0);
  });

  it("ALS { held } token: a true nested acquire inside indexingSlot.run (held === true) still throws 'indexingSlot: nested acquire' synchronously before enqueuing", async () => {
    await indexingSlot.run(async () => {
      await new Promise((r) => setTimeout(r, 5));
      expect(indexingSlot.heldByCurrentContext).toBe(true);
      expect(() => indexingSlot.acquire()).toThrow('indexingSlot: nested acquire');
      expect(indexingSlot.queueLength).toBe(0);
    });
    expect(indexingSlot.heldByCurrentContext).toBe(false);
  });
});

describe('iteration-11 assertion 9b, measured Docling caps and gate pools (#273 P0, O25, O26, F10-1, F10-2, architect iteration-10 9b finding)', () => {
  afterEach(() => ragUploadGate._reset());

  it('assertion 9b (O25) holds at C = 32 for P = 100 (DOCLING_MAX_RESPONSE_BYTES 41943040 x DOCLING_RESPONSE_HEAP_PER_BYTE 2.5) and B = 64: 12 x 32 + 352 + max(4 x 32 = 128, 2 x 32 + 100 = 164) + 64 = 964 <= 1024 (decision d: the 9a sum is 608)', () => {
    const fx = { ...CAP_VALUES, DOCLING_MAX_RESPONSE_BYTES: 41_943_040, DOCLING_RESPONSE_HEAP_PER_BYTE: 2.5, BACKEND_BASELINE_HEAP_MB: 64 };
    expect(doclingResponsePeakMb(fx)).toBe(100);
    expect(() => assertCapInvariants(fx)).not.toThrow();
  });

  it('assertion 9b holds at the boundary P = 64, B = 136 (736 + max(128, 128) + 136 + 24 overlay = 1024 since #332; was B = 160) and throws at B = 137 (1025 > 1024)', () => {
    const fx = { ...CAP_VALUES, DOCLING_MAX_RESPONSE_BYTES: 64 * MiB, DOCLING_RESPONSE_HEAP_PER_BYTE: 1, BACKEND_BASELINE_HEAP_MB: 136 };
    expect(doclingResponsePeakMb(fx)).toBe(64);
    expect(() => assertCapInvariants(fx)).not.toThrow();
    expect(() => assertCapInvariants({ ...fx, BACKEND_BASELINE_HEAP_MB: 137 })).toThrow(/assertion 9b/);
  });

  it('assertion 9b throws for the inverted fixture B = 200 with P = 50 (736 + max(128, 114) + 200 = 1064 > 1024)', () => {
    const fx = { ...CAP_VALUES, DOCLING_MAX_RESPONSE_BYTES: 50 * MiB, DOCLING_RESPONSE_HEAP_PER_BYTE: 1, BACKEND_BASELINE_HEAP_MB: 200 };
    expect(doclingResponsePeakMb(fx)).toBe(50);
    expect(() => assertCapInvariants(fx)).toThrow(/assertion 9b/);
  });

  it('assertion 9b throws for the inverted fixture P = 200 with B = 64 (736 + max(128, 264) + 64 = 1064 > 1024)', () => {
    const fx = { ...CAP_VALUES, DOCLING_MAX_RESPONSE_BYTES: 200 * MiB, DOCLING_RESPONSE_HEAP_PER_BYTE: 1, BACKEND_BASELINE_HEAP_MB: 64 };
    expect(doclingResponsePeakMb(fx)).toBe(200);
    expect(() => assertCapInvariants(fx)).toThrow(/assertion 9b/);
  });

  it('assertion 9b holds with the measured constants (C = 32, P = 53, B = 70; decision d; #332 overlay 3 x 8): 608 + 128 + max(128, 117) + 70 + 24 = 958 <= 1024', () => {
    expect(caps.DOCLING_RESPONSE_PEAK_MB).toBe(53);
    const slot = caps.HEAP_PER_MD_BYTE * (caps.MAX_INDEX_MD_BYTES + caps.MAX_CAMPAIGN_MD_BYTES) + caps.RECOVERY_PARENT_HEAP_MAX;
    const all = slot + 4 * caps.MAX_INDEX_MD_BYTES + Math.max(4 * caps.MAX_INDEX_MD_BYTES, 2 * caps.MAX_INDEX_MD_BYTES + caps.DOCLING_RESPONSE_PEAK_MB * MiB) + caps.BACKEND_BASELINE_HEAP_MB * MiB + 3 * caps.LLM_ASSIST_OVERLAY_MAX_BYTES;
    expect(all).toBe(958 * MiB);
    expect(all).toBeLessThanOrEqual(caps.MAIN_HEAP_MB * MiB);
  });

  it('DOCLING_RESPONSE_PEAK_MB is derived: ceil(DOCLING_MAX_RESPONSE_BYTES x DOCLING_RESPONSE_HEAP_PER_BYTE / MiB); a fixture with a 41943040-byte cap and 2.5 per byte gives 100, one with a 41943041-byte cap gives 101', () => {
    expect(doclingResponsePeakMb({ DOCLING_MAX_RESPONSE_BYTES: 41_943_040, DOCLING_RESPONSE_HEAP_PER_BYTE: 2.5 })).toBe(100);
    expect(doclingResponsePeakMb({ DOCLING_MAX_RESPONSE_BYTES: 41_943_041, DOCLING_RESPONSE_HEAP_PER_BYTE: 2.5 })).toBe(101);
    expect(caps.DOCLING_RESPONSE_PEAK_MB).toBe(doclingResponsePeakMb(CAP_VALUES));
    expect(caps.DOCLING_RESPONSE_PEAK_MB).toBe(Math.ceil((caps.DOCLING_MAX_RESPONSE_BYTES * caps.DOCLING_RESPONSE_HEAP_PER_BYTE) / MiB));
  });

  it('DOCLING_RESPONSE_HEAP_PER_BYTE is a positive multiple of 0.5 and DOCLING_MAX_RESPONSE_BYTES is a positive whole number of MiB; both are exported from caps.ts', () => {
    expect(caps.DOCLING_RESPONSE_HEAP_PER_BYTE).toBeGreaterThan(0);
    expect((caps.DOCLING_RESPONSE_HEAP_PER_BYTE * 2) % 1).toBe(0);
    expect(caps.DOCLING_MAX_RESPONSE_BYTES).toBeGreaterThan(0);
    expect(caps.DOCLING_MAX_RESPONSE_BYTES % MiB).toBe(0);
    expect(caps.BACKEND_BASELINE_HEAP_MB).toBeGreaterThan(0);
    expect(Number.isInteger(caps.BACKEND_BASELINE_HEAP_MB)).toBe(true);
  });

  it('caps.ts no longer exports DOCLING_NORMALIZE_PEAK_MB (undefined on the module namespace)', () => {
    expect((caps as Record<string, unknown>).DOCLING_NORMALIZE_PEAK_MB).toBeUndefined();
  });

  it('the 9b assertion reads the named constants, not literals: an inverted import fixture that only changes BACKEND_BASELINE_HEAP_MB to 300 throws at import', () => {
    expect(() => assertCapInvariants({ ...CAP_VALUES, BACKEND_BASELINE_HEAP_MB: 300 })).toThrow(/assertion 9b/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, DOCLING_RESPONSE_HEAP_PER_BYTE: 100 })).toThrow(/assertion 9b/);
    expect(() => assertCapInvariants({ ...CAP_VALUES, DOCLING_MAX_RESPONSE_BYTES: 300 * MiB })).toThrow(/assertion 9b/);
  });

  it('ragUploadGate admin pool: with the public pool full (2 admitted), tryEnter({ admin: true }) returns true; a second tryEnter({ admin: true }) while the admin slot is held and the public pool is full returns false; releasing the admin request frees the admin slot only (public count stays 2)', () => {
    const p1 = ragUploadGate.tryEnter({ admin: false });
    const p2 = ragUploadGate.tryEnter({ admin: false });
    expect(p1 && p2).toBeTruthy();
    const a1 = ragUploadGate.tryEnter({ admin: true });
    expect(a1).toBeTypeOf('function');
    expect(ragUploadGate.adminInFlight).toBe(1);
    expect(ragUploadGate.tryEnter({ admin: true })).toBeNull();
    a1!();
    expect(ragUploadGate.adminInFlight).toBe(0);
    expect(ragUploadGate.publicInFlight).toBe(2);
    p1!();
    p2!();
  });

  it('ragUploadGate: tryEnter({ admin: true }) with the admin slot held and a public slot free takes the public slot; its release returns that slot to the public pool', () => {
    const a1 = ragUploadGate.tryEnter({ admin: true });
    const a2 = ragUploadGate.tryEnter({ admin: true });
    expect(a1 && a2).toBeTruthy();
    expect(ragUploadGate.adminInFlight).toBe(1);
    expect(ragUploadGate.publicInFlight).toBe(1);
    a2!();
    expect(ragUploadGate.adminInFlight).toBe(1);
    expect(ragUploadGate.publicInFlight).toBe(0);
    a1!();
    expect(ragUploadGate.adminInFlight).toBe(0);
  });
});

describe('FifoSlot (#273 P0) and the recovery grep rule (appendix §B.3)', () => {
  it('a fresh FifoSlot grants immediately and reports waitedMs 0', async () => {
    const slot = new FifoSlot('test', 100);
    const r = await slot.acquire();
    expect(r).toMatchObject({ status: 'ok', waitedMs: 0 });
    if (r.status === 'ok') r.permit.release();
    expect(slot.holders).toBe(0);
  });

  it('no localeCompare, Intl, Date or Math.random in src/main/services/recovery/ sources', () => {
    const dir = path.resolve('src/main/services/recovery');
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue;
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      expect(text, f).not.toMatch(/localeCompare|Intl\.|Date\.|Math\.random/);
    }
  });
});

/**
 * #334 / #426 heap gate: every case's no-GC peak (`runHeapWorker`, no forced GC; the max over the samples after
 * parseSections, after the join, after chunkSections and inside the stubbed add) is <= HEAP_PER_MD_BYTE (8), no
 * allowance. #426 closed the overruns of (b), (c), (c2), (d), (f), (g) (they were gated on the live heap) and added
 * the hostile shapes below (long and dense lines, whitespace-only lines, over-cap nonce lines, null-nonce runs,
 * heading density at the cap, long section paths). A miss is a stop: the gate and the measurement never move.
 */
describe('#334 nonce heap cases (plan Phase 1, heap soundness)', () => {
  const ok = (r: ReturnType<typeof runHeapWorker>) => {
    expect(r.status, r.stderr).toBe(0);
    expect(r.report).not.toBeNull();
    expect(r.report!.mdBytes).toBeGreaterThanOrEqual(20 * MiB);
    return r.report! as Record<string, number> & { mode: string };
  };
  const maxRatio = (rep: Record<string, number>) =>
    Math.max(...Object.entries(rep).filter(([k]) => k.startsWith('ratio')).map(([, v]) => v));

  it('(7.62 + TABLE_HEAP_COEFF) x MAX_INDEX_MD_BYTES + TABLE_HEAP_SLACK_BYTES <= HEAP_PER_MD_BYTE x MAX_INDEX_MD_BYTES (7.87 x 32 MiB + 1 MiB = 252.84 MiB <= 256 MiB)', () => {
    expect(TABLE_HEAP_COEFF).toBe(0.25);
    expect(TABLE_HEAP_SLACK_BYTES).toBe(MiB);
    const lhs = (7.62 + TABLE_HEAP_COEFF) * caps.MAX_INDEX_MD_BYTES + TABLE_HEAP_SLACK_BYTES;
    expect(lhs / MiB).toBeCloseTo(252.84, 2);
    expect(lhs).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE * caps.MAX_INDEX_MD_BYTES);
  });

  it('#426: heapFixture(\'d\') at 20 MiB is byte-identical to the pre-move fixture (1746 pages, sha256 pinned at 95d6bc1), so the N 19206 / W 23998 asserts keep their meaning', () => {
    const md = heapFixture('d', 20 * MiB);
    expect(md.split('\n## Page ').length).toBe(1746);
    expect(crypto.createHash('sha256').update(md).digest('hex')).toBe('1215bc4f16166941c73fe034f0c56a815777c431c76591a17c13e421cf3b884e');
  });

  it('nonce heap worker (a), 20 MiB md with one real 3-row table every 16 blocks -> mode "captions", 0 warns, > 0 table chunks, heap ratio <= 8', () => {
    const rep = ok(runNonceHeapCase('a'));
    expect(rep.mode).toBe('captions');
    expect(rep.warns).toBe(0);
    expect(rep.tables).toBeGreaterThan(0);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);

  it('nonce heap worker (b), 20 MiB md half filled with "| a | b |\\n|---|---|\\nx\\n" -> mode "off", one warn, heap ratio <= 8 (#426)', () => {
    const rep = ok(runNonceHeapCase('b', 0));
    expect(rep.mode).toBe('off');
    expect(rep.warns).toBe(1);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);

  it('nonce heap worker (c), 20 MiB two-byte md of only T1 tables of ~430 chars -> mode "off" (H), one warn; (c2) same with 2500-char tables (split copies) -> mode "off"; heap ratios <= 8 (#426)', () => {
    const rep = ok(runNonceHeapCase('c', 0));
    expect(rep.mode).toBe('off');
    expect(rep.warns).toBe(1);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
    const rep2 = ok(runNonceHeapCase('c2', 0));
    expect(rep2.mode).toBe('off');
    expect(rep2.warns).toBe(1);
    expect(maxRatio(rep2)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 360_000);

  it('nonce heap worker (d), 20 MiB md of 1746 pages "## Page i\\n" + 2400 lines alternating "| | |" / "|||" (T2, no label -> empty prefix: 10 slice parts of 1199 chars per page, 0 built chars) -> mode "captions", 0 warns, H = 0 (N 19206 < W 23998 when fullText = pages joined by "\\n"), heap ratio heap ratio <= 8 (#426) (re-derived iteration 4, advisory 2)', () => {
    const rep = ok(runNonceHeapCase('d', 0));
    expect(rep.mode).toBe('captions');
    expect(rep.warns).toBe(0);
    expect(rep.H).toBe(0);
    expect(rep.N).toBe(19206);
    expect(rep.W).toBe(23998);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);

  it('nonce heap worker (e), near budget: table density tuned so the captions pass ends with 0.85 x maxH <= H <= maxH -> mode "captions", heap ratio <= 8', () => {
    // 3500 captioned 3-row tables, one after every second block (found by a search over the count; 3657 is the last
    // count that stays in `captions`).
    const rep = ok(runNonceHeapCase('e', 3500));
    expect(rep.mode).toBe('captions');
    expect(rep.H).toBeGreaterThanOrEqual(0.85 * rep.maxH);
    expect(rep.H).toBeLessThanOrEqual(rep.maxH);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);

  it('nonce heap worker (f), worst input for both replaces: 20 MiB two-byte md, "\\r\\n" line ends throughout, every section with lone "| ---- | ---- |" rows (4+ dashes, padded; never a table); processUpload gets the nonce so parseSections normalises -> mode "captions", 0 table chunks, 0 warns, H = 0; heap sampled by opts.heapProbe right after the join and at the existing points: heap ratio <= 8 (#426) (iteration 5, item 1c/1d)', () => {
    // On processUpload the CRLF is gone before parsing (#426: stripped on the read Buffer), so this md parses into 654
    // sections at 20 MiB; only reindexFromMarkdown (no CRLF step) would see it as one section.
    const rep = ok(runNonceHeapCase('f', 0));
    expect(rep.mode).toBe('captions');
    expect(rep.tables).toBe(0);
    expect(rep.warns).toBe(0);
    expect(rep.H).toBe(0);
    expect(rep.ratio_after_join).toBeGreaterThan(0);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);

  it('nonce heap worker (g), block-dense: 20 MiB two-byte md, each page "## Page i\\n" + a recovered block (~900 chars, one fullwidth char per line) + 40-char caption line + 3-row T1 table -> H trips in captions and noCaptions -> mode "off", 1 warn, heap ratio heap ratio <= 8 (#426) (iteration 4, advisory 3)', () => {
    const rep = ok(runNonceHeapCase('g', 0));
    expect(rep.mode).toBe('off');
    expect(rep.warns).toBe(1);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  }, 180_000);
  // #426 hostile shapes (synthetic [EXAMPLE] data, `__fixtures__/heapFixtures.ts`), each <= 8 with no allowance.
  // Mode and warns are as observed on the first run of the #426 code.
  const hostile = (kind: HeapKind, nonce: string | null, twoByte: boolean, mode: string | null, warns: number) => {
    const rep = ok(runNonceHeapCase(kind, 0, nonce, { twoByte }));
    expect(rep.mode).toBe(mode);
    expect(rep.warns).toBe(warns);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  };
  const N426 = HEAP_NONCE;
  it('#426 (h) nonce: one headerless section, a 70 000-char line, then two-byte short lines with a padded 4-dash row per 64 (compactSeparatorRows over-cap branch) -> mode "captions", 0 warns, heap ratio <= 8', () => hostile('h', N426, false, 'captions', 0), 180_000);
  it('#426 (i) nonce: shape d where every line changes ("|  | |" / "|||\\r\\r") -> heap ratio <= 8', () => hostile('i', N426, false, 'captions', 0), 180_000);
  it('#426 (i2) nonce: "  " / " \\t" lines only, no headings (no chunks) -> heap ratio <= 8', () => hostile('i2', N426, false, null, 0), 180_000);
  it('#426 (i2u) nonce: i2 plus one U+FF03 line per 64 (two-byte) -> heap ratio <= 8', () => hostile('i2u', N426, false, 'captions', 0), 180_000);
  it('#426 (il) nonce, one-byte: 65 535-char "a  " lines -> heap ratio <= 8', () => hostile('il', N426, false, 'captions', 0), 180_000);
  it('#426 (il) nonce, two-byte -> heap ratio <= 8', () => hostile('il', N426, true, 'captions', 0), 180_000);
  it('#426 (jwn) nonce: half "  " lines, then one ~10 MiB "a  " line (over-cap nonce line, streamed) -> heap ratio <= 8', () => hostile('jwn', N426, false, 'captions', 0), 180_000);
  it('#426 (jb) null nonce: shape b with a double space in every table line -> heap ratio <= 8', () => hostile('jb', null, false, null, 0), 180_000);
  it('#426 (jd) null nonce: shape d with a double space in every table line -> heap ratio <= 8', () => hostile('jd', null, false, null, 0), 180_000);
  it('#426 (jw) null nonce: half "  " lines, then one ~10 MiB "a  " line -> heap ratio <= 8', () => hostile('jw', null, false, null, 0), 180_000);
  it('#426 (jl) null nonce, one-byte: 20-64 KiB lines dense with "  " runs -> heap ratio <= 8', () => hostile('jl', null, false, null, 0), 180_000);
  it('#426 (jl) null nonce, two-byte -> heap ratio <= 8', () => hostile('jl', null, true, null, 0), 180_000);
  it('#426 (k) nonce: H1/H2 lines exactly at the heading cap max(4096, len/256) -> heap ratio <= 8', () => hostile('k', N426, false, 'captions', 0), 180_000);
  it('#426 (k) null nonce, at the heading cap -> heap ratio <= 8', () => hostile('k', null, false, null, 0), 180_000);
  it('#426 (k-longpath) nonce, one-byte 500-char H1, H2 count at the cap -> heap ratio <= 8', () => hostile('k-longpath', N426, false, 'captions', 0), 180_000);
  it('#426 (k-longpath) nonce, two-byte H1 -> heap ratio <= 8', () => hostile('k-longpath', N426, true, 'captions', 0), 180_000);
  it('#426 (k-longpath) null nonce, one-byte H1 -> heap ratio <= 8', () => hostile('k-longpath', null, false, null, 0), 180_000);
  it('#426 (k-longpath) null nonce, two-byte H1 -> heap ratio <= 8', () => hostile('k-longpath', null, true, null, 0), 180_000);
  it('#426 (k-longH2) nonce, one-byte: 640-char sections under distinct 500-char H2s (paths 1000 chars) -> mode "off", 1 warn, heap ratio <= 8', () => hostile('k-longH2', N426, false, 'off', 1), 180_000);
  it('#426 (k-longH2) nonce, two-byte H1 -> mode "off", 1 warn, heap ratio <= 8', () => hostile('k-longH2', N426, true, 'off', 1), 180_000);
  it('#426 (k-longH2) null nonce, one-byte H1 -> heap ratio <= 8', () => hostile('k-longH2', null, false, null, 0), 180_000);
  it('#426 (k-longH2) null nonce, two-byte H1 -> heap ratio <= 8', () => hostile('k-longH2', null, true, null, 0), 180_000);

  // #457 recovered blocks with a wide prefix (synthetic [EXAMPLE] data; bw/bx are outside HEAP_KINDS). The exact chunk count
  // is asserted with the ratio: the peak is sampled with no forced GC and varies run to run (plan A11). Titles give the
  // ratios this worker measured (isolated runs); master: bw killed, bx P=600 66 830 chunks (two-byte 11.50, ASCII 7.54).
  // The cap is 250 (owner decision 2026-12-09): at 300 the P=300 two-byte case read 7.73-7.84 alone and 8.04 once under
  // the parallel full suite. Recorded only (not gated): bx P=250 two-byte at 32 MiB (MAX_INDEX_MD_BYTES) -> 70 520 chunks,
  // ratio 7.68, exit 0. The 8 gate never moves; if the P=600 two-byte ratio flakes, rely on its chunk count and keep <= 8
  // on P=250.
  const blockCase = (kind: HeapKind, param: number, twoByte: boolean, chunks: number) => {
    const rep = ok(runNonceHeapCase(kind, param, N426, { twoByte }));
    expect(rep.mode).toBe('captions');
    expect(rep.warns).toBe(0);
    expect(rep.chunks).toBe(chunks);
    expect(maxRatio(rep)).toBeLessThanOrEqual(caps.HEAP_PER_MD_BYTE);
  };
  it('#457: heapFixture bx makes label + header + separator exactly P chars (250, 600) and rows of floor((1199 - P) / 2) + 1 chars (475, 300)', () => {
    for (const [P, W] of [[250, 475], [600, 300]]) {
      for (const twoByte of [false, true]) {
        const lines = heapFixture('bx', 1, { param: P, twoByte }).split('\n');
        expect(lines.slice(2, 5).join('\n').length).toBe(P);
        expect(lines[4]).toBe('|---|');
        expect(lines.slice(5, 45).every((l) => l.length === W)).toBe(true);
        expect(lines[5].includes('\uFF03')).toBe(twoByte);
      }
    }
  });
  it('#457 (bw) nonce: 61-column recovered table blocks (prefix > 1200 chars) -> exits 0, 24 349 chunks, heap ratio <= 8 (measured 4.28-4.39)', () => blockCase('bw', 0, false, 24_349), 180_000);
  it('#457 (bx) nonce, P=600 two-byte: one row per part at the old prefix -> 24 450 chunks, heap ratio <= 8 (measured 7.53-7.72)', () => blockCase('bx', 600, true, 24_450), 180_000);
  it('#457 (bx) nonce, P=600 ASCII -> 24 600 chunks, heap ratio <= 8 (measured 4.64-4.77)', () => blockCase('bx', 600, false, 24_600), 180_000);
  it('#457 (bx) nonce, P=250 two-byte (regression guard, cap worst case) -> 44 075 chunks, heap ratio <= 8 (measured 7.40-7.60)', () => blockCase('bx', 250, true, 44_075), 180_000);
  it('#457 (bx) nonce, P=250 ASCII (regression guard) -> 44 239 chunks, heap ratio <= 8 (measured 4.78-4.85)', () => blockCase('bx', 250, false, 44_239), 180_000);
});
