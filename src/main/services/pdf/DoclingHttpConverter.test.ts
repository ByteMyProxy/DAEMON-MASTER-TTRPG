import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import { execFile } from 'child_process';
import { DoclingHttpConverter, computeImageDominantPages, stripBase64Images, splitPdf, normalizeDoclingHeadings, PDF_CHUNK_SLACK_BYTES } from './DoclingHttpConverter.js';
import fsSync from 'fs';
import { getDataDir } from '../../utils/dataDir.js';
import { doclingHangSeen, recordDoclingTimeout, resetDoclingHangForTest } from './doclingHang.js';

// #430 (Adv-8): a timeout now writes the Docling hang record; every test starts and ends without one.
const HANG_FILE = path.resolve(getDataDir(), 'docling-hang.json');
afterEach(() => {
  resetDoclingHangForTest();
  fsSync.rmSync(HANG_FILE, { force: true });
});

// ALLOWED_BASE_DIR is resolved at module load time from UPLOAD_TEMP_DIR || './temp-uploads'.
// Tests must use a path inside that directory. We derive it the same way the module does.
const TEST_UPLOAD_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');
const TEST_FILE = path.join(TEST_UPLOAD_DIR, 'test.pdf');
// #273: the per-conversion page-break sentinel (opts.nonce); Docling emits it as its own paragraph.
const NONCE = '0123456789abcdef';
const SENTINEL = `__DM_PAGE_BREAK_${NONCE}__`;

// ---- Minimal Docling response fixture ----
// Page 2: picture covering 100% of 100x200 page → ratio = 1.0 → isImageDominant=true
// NOTE: pages is a Record<string, {size}> (object keyed by page number string), not an array.
const MOCK_DOCLING_RESPONSE = {
  document: {
    md_content: '## Page 1\n\nText here.\n\n## Page 2\n\n![img](data:image/png;base64,abc)\n\n## Page 3\n\nMore text.',
    json_content: {
      pictures: [
        {
          label: 'picture',
          prov: [{ page_no: 2, bbox: { l: 0, t: 0, r: 100, b: 200 }, charspan: [0, 0] as [number, number] }],
        },
      ],
      pages: {
        '1': { size: { width: 100, height: 200 } },
        '2': { size: { width: 100, height: 200 } },
        '3': { size: { width: 100, height: 200 } },
      },
    },
  },
  status: 'success',
};

function makeFetchResponse(body: unknown, status = 200) {
  const jsonString = JSON.stringify(body);
  const arrayBuffer = new TextEncoder().encode(jsonString).buffer as ArrayBuffer;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (_: string) => null },
    arrayBuffer: async () => arrayBuffer,
    text: async () => jsonString,
  };
}

// Needed because DoclingHttpConverter reads and unlinks chunk files from fs
vi.mock('fs/promises', () => ({
  default: {
    readFile: vi.fn().mockResolvedValue(Buffer.from('%PDF-fake')),
    unlink: vi.fn().mockResolvedValue(undefined),
    stat: vi.fn().mockResolvedValue({ size: 9 }),
    // #333 (S9): multi-chunk scratch lives in a private mkdtemp dir under UPLOAD_TEMP_DIR, removed with rm
    mkdir: vi.fn().mockResolvedValue(undefined),
    mkdtemp: vi.fn(async (prefix: string) => `${prefix}test`),
    rm: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock child_process.execFile so qpdf is never invoked.
// Default: --show-npages returns '1\n' → single-chunk fast path.
// Tests that exercise multi-chunk paths override via mockImplementationOnce.
vi.mock('child_process', () => ({
  execFile: vi.fn((_cmd: string, args: string[], cb: (err: null, stdout: string, stderr: string) => void) => {
    if (args.includes('--show-npages')) {
      cb(null, '1\n', '');
    } else {
      cb(null, '', '');
    }
  }),
}));

describe('DoclingHttpConverter.convert()', () => {
  beforeEach(() => {
    process.env.DOCLING_URL = 'http://localhost:5001';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('T1 – normal path (no pictures): returns markdown and empty imagePageAnalysis', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: '## Page 1\n\nSome text.',
        json_content: {
          pictures: [],
          pages: { '1': { size: { width: 100, height: 200 } } },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.markdown).toContain('## Page 1');
    expect(result.imagePageAnalysis).toEqual([]);
  });

  it('T2 – area-ratio filtering: page with ratio > 0.5 has isImageDominant=true', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse(MOCK_DOCLING_RESPONSE)));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    const page2 = result.imagePageAnalysis.find(p => p.pageNo === 2);
    expect(page2).toBeDefined();
    expect(page2!.isImageDominant).toBe(true);
    expect(page2!.pictureAreaRatio).toBeGreaterThan(0.5);
  });

  it('T3 – below-threshold page: ratio=0.3 appears in metadata but isImageDominant=false', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        // picture covers 30x100 = 3000 of 100x100 = 10000 → ratio=0.3
        md_content: '## Page 1\n\nText here.',
        json_content: {
          pictures: [
            { label: 'picture', prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 30, b: 100 }, charspan: [0, 0] as [number, number] }] },
          ],
          pages: { '1': { size: { width: 100, height: 100 } } },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.imagePageAnalysis.length).toBe(1);
    expect(result.imagePageAnalysis[0].pictureAreaRatio).toBeCloseTo(0.3, 2);
    expect(result.imagePageAnalysis[0].isImageDominant).toBe(false);
    // Page 1 should be retained in markdown (not dominant)
    expect(result.markdown).toContain('## Page 1');
  });

  it('T4 – sub-threshold picture: ratio=0.1 is not dominant (area ratio is sole criterion)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        // Page 1: picture covers 10x100 = 1000 of 100x100 = 10000 → ratio=0.1 → not dominant
        md_content: `Map content.\n\n${SENTINEL}\n\nText content.`,
        json_content: {
          pictures: [
            {
              prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 10, b: 100 }, charspan: [0, 0] as [number, number] }],
            },
          ],
          pages: {
            '1': { size: { width: 100, height: 100 } },
            '2': { size: { width: 100, height: 100 } },
          },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE, { nonce: NONCE });

    const page1 = result.imagePageAnalysis.find(p => p.pageNo === 1);
    expect(page1).toBeDefined();
    expect(page1!.pictureAreaRatio).toBeCloseTo(0.1, 2);
    expect(page1!.isImageDominant).toBe(false);
    // Both pages retained — page 1 is not dominant
    expect(result.markdown).toContain('## Page 1');
    expect(result.markdown).toContain('## Page 2');
  });

  it('T5 – #273: an image-dominant page and its neighbours are all kept (no page-section stripping)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        ...MOCK_DOCLING_RESPONSE.document,
        md_content: `Text here.\n\n${SENTINEL}\n\nDominant page text.\n\n${SENTINEL}\n\nMore text.`,
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE, { nonce: NONCE });

    // Page 2 is dominant (ratio=1.0) and keeps its section; pages 1 and 3 too (formula markers: no body in the mock)
    expect(result.imagePageAnalysis.find(p => p.pageNo === 2)?.isImageDominant).toBe(true);
    expect(result.markdown).toBe('## Page 1\n\nText here.\n\n## Page 2\n\nDominant page text.\n\n## Page 3\n\nMore text.');
  });

  it('T6 – pre-page preamble preserved: text before first ## Page N marker is retained', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: '# Cyberpunk Red Core Rulebook\n\nPublished by R. Talsorian.\n\n## Page 1\n\nContent.',
        json_content: {
          pictures: [],
          pages: { '1': { size: { width: 100, height: 200 } } },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.markdown).toContain('# Cyberpunk Red Core Rulebook');
    expect(result.markdown).toContain('Published by R. Talsorian');
  });

  it('T7 – base64 stripping: inline base64 data URIs removed from returned markdown', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: '## Page 1\n\nSome text. ![img](data:image/png;base64,iVBORw0KGgo=) More text.',
        json_content: {
          pictures: [],
          pages: { '1': { size: { width: 100, height: 200 } } },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.markdown).not.toContain('data:image/png;base64');
    expect(result.markdown).toContain('Some text.');
    expect(result.markdown).toContain('More text.');
  });

  it('T8 – #273: a dominant page holding base64 keeps its section; only the base64 literal is stripped', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        ...MOCK_DOCLING_RESPONSE.document,
        md_content: `Text here.\n\n${SENTINEL}\n\nCaption ![img](data:image/png;base64,abc) end.\n\n${SENTINEL}\n\nMore text.`,
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE, { nonce: NONCE });

    expect(result.markdown).toContain('## Page 2\n\nCaption  end.');
    expect(result.markdown).not.toContain('data:image/png;base64');
  });

  it('T9 – area ratio is the sole dominance criterion: ratio=1.0 → isImageDominant=true', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        // Page 1: picture covers 100% of page — dominant by area ratio alone
        // Page 2: text only — retained so output is non-empty
        md_content: '## Page 1\n\nImage content.\n\n## Page 2\n\nText content.',
        json_content: {
          pictures: [
            {
              prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 100, b: 200 }, charspan: [0, 0] as [number, number] }],
            },
          ],
          pages: {
            '1': { size: { width: 100, height: 200 } },
            '2': { size: { width: 100, height: 200 } },
          },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    const page1 = result.imagePageAnalysis.find(p => p.pageNo === 1);
    expect(page1?.isImageDominant).toBe(true);
    expect(page1?.pictureAreaRatio).toBeCloseTo(1.0, 2);
  });

  it('T10 – missing json_content: falls back to imagePageAnalysis=[] without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: '## Page 1\n\nContent.',
        // json_content absent
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.imagePageAnalysis).toEqual([]);
    expect(result.markdown).toContain('## Page 1');
  });

  it('T11 – #273: a single image-dominant page is kept (no filtering, so no empty-markdown error)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        // Only page 1 exists, and it's dominant → filtered out → empty
        md_content: '## Page 1\n\nPicture content.',
        json_content: {
          pictures: [
            { label: 'picture', prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 100, b: 200 }, charspan: [0, 0] as [number, number] }] },
          ],
          pages: { '1': { size: { width: 100, height: 200 } } },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);
    expect(result.imagePageAnalysis[0].isImageDominant).toBe(true);
    expect(result.markdown).toContain('Picture content.');
  });

  it('T12 – path validation: throws for paths outside UPLOAD_TEMP_DIR', async () => {
    const converter = new DoclingHttpConverter();
    await expect(converter.convert('/etc/passwd')).rejects.toThrow(
      'file path outside allowed directory'
    );
  });

  it('T13 – HTTP 502 retry: retries once on 502, succeeds on second attempt', async () => {
    // Use a short retry delay by mocking setTimeout to resolve immediately
    vi.useFakeTimers();

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 502, text: async () => 'bad gateway', headers: { get: () => null } })
      .mockResolvedValueOnce(makeFetchResponse(MOCK_DOCLING_RESPONSE));

    vi.stubGlobal('fetch', fetchMock);

    const converterPromise = new DoclingHttpConverter().convert(TEST_FILE);
    // Advance fake timers to skip the 5s retry delay
    await vi.runAllTimersAsync();
    const result = await converterPromise;

    vi.useRealTimers();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.markdown).toContain('## Page 1');
  });

  it('#311 – a dropped sidecar connection waits for /health, then retries the chunk', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return { ok: true, status: 200 };
      if (fetchMock.mock.calls.filter(([u]) => !String(u).endsWith('/health')).length === 1) {
        throw new TypeError('fetch failed');
      }
      return makeFetchResponse(MOCK_DOCLING_RESPONSE);
    });
    vi.stubGlobal('fetch', fetchMock);
    const p = new DoclingHttpConverter().convert(TEST_FILE);
    await vi.runAllTimersAsync();
    const result = await p;
    vi.useRealTimers();
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.filter(u => u.endsWith('/v1/convert/file'))).toHaveLength(2);
    expect(urls.some(u => u.endsWith('/health'))).toBe(true);
    expect(result.markdown).toContain('## Page 1');
  });

  it('#311 – a sidecar that keeps dropping the connection fails after 3 attempts', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/health')) return { ok: true, status: 200 };
      throw new TypeError('fetch failed');
    });
    vi.stubGlobal('fetch', fetchMock);
    const p = new DoclingHttpConverter().convert(TEST_FILE);
    const settled = p.then(() => 'resolved', (e: Error) => e.message);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(await settled).toBe('fetch failed');
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/v1/convert/file'))).toHaveLength(3);
  });

  it('#311 – a timeout abort is not retried', async () => {
    // the per-attempt timer fired: the request's own controller reports aborted
    const fetchMock = vi.fn(async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(AbortController.prototype, 'signal', 'get').mockReturnValue({ aborted: true } as AbortSignal);
    await expect(new DoclingHttpConverter().convert(TEST_FILE)).rejects.toThrow('aborted');
    vi.restoreAllMocks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // #430 Phase 6 (plan A12; Adv-1, Adv-5, Adv-7): what sets and clears the Docling hang record.
  const TIMEOUT_MS = 1_800_000;
  const convertFetches = (m: ReturnType<typeof vi.fn>) => m.mock.calls.filter(([u]) => String(u).endsWith('/v1/convert/file')).length;

  it('#430 – a client timeout abort records the hang', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
        init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
      vi.stubGlobal('fetch', fetchMock);
      const settled = new DoclingHttpConverter().convert(TEST_FILE).then(() => 'resolved', (e: Error) => e.message);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);
      expect(await settled).toBe('aborted');
      expect(convertFetches(fetchMock)).toBe(1);
      expect(doclingHangSeen()).toBe(true);
      expect(fsSync.existsSync(HANG_FILE)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#430 – an undici headers timeout in err.cause records the hang and is not retried', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(async (url: string) => {
        if (url.endsWith('/health')) return { ok: true, status: 200 };
        throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) });
      });
      vi.stubGlobal('fetch', fetchMock);
      const settled = new DoclingHttpConverter().convert(TEST_FILE).then(() => 'resolved', (e: Error) => e.message);
      await vi.runAllTimersAsync();
      expect(await settled).toBe('fetch failed');
      expect(convertFetches(fetchMock)).toBe(1);
      expect(doclingHangSeen()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('#430 – an undici body timeout while reading the answer records the hang', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true, status: 200, headers: { get: () => null }, text: async () => '',
      arrayBuffer: async () => { throw Object.assign(new TypeError('terminated'), { cause: Object.assign(new Error('Body Timeout Error'), { code: 'UND_ERR_BODY_TIMEOUT' }) }); },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new DoclingHttpConverter().convert(TEST_FILE)).rejects.toThrow('terminated');
    expect(doclingHangSeen()).toBe(true);
  });

  it('#430 (Adv-7) – a non-2xx answer after the full wait records the hang, whatever the status, without a retry', async () => {
    for (const status of [504, 502]) {
      resetDoclingHangForTest();
      fsSync.rmSync(HANG_FILE, { force: true });
      vi.useFakeTimers();
      try {
        const fetchMock = vi.fn(async () => {
          vi.setSystemTime(Date.now() + TIMEOUT_MS - 30_000);
          return { ok: false, status, text: async () => 'timeout', headers: { get: () => null } };
        });
        vi.stubGlobal('fetch', fetchMock);
        const settled = new DoclingHttpConverter().convert(TEST_FILE).then(() => 'resolved', (e: Error) => e.message);
        await vi.runAllTimersAsync();
        expect(await settled).toBe(`DoclingHttpConverter: sidecar returned HTTP ${status}`);
        expect(convertFetches(fetchMock)).toBe(1);
        expect(doclingHangSeen()).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('#430 – a quick 504 or 500 does not record the hang', async () => {
    for (const status of [504, 500]) {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status, text: async () => 'err', headers: { get: () => null } })));
      await expect(new DoclingHttpConverter().convert(TEST_FILE)).rejects.toThrow(`HTTP ${status}`);
      expect(doclingHangSeen()).toBe(false);
      expect(fsSync.existsSync(HANG_FILE)).toBe(false);
    }
  });

  it('#430 (Adv-1) – 502 then a valid 200 -> not recorded, and a previous record is cleared', async () => {
    recordDoclingTimeout();
    expect(fsSync.existsSync(HANG_FILE)).toBe(true);
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 502, text: async () => 'bad gateway', headers: { get: () => null } })
        .mockResolvedValueOnce(makeFetchResponse(MOCK_DOCLING_RESPONSE));
      vi.stubGlobal('fetch', fetchMock);
      const p = new DoclingHttpConverter().convert(TEST_FILE);
      await vi.runAllTimersAsync();
      await p;
    } finally {
      vi.useRealTimers();
    }
    expect(doclingHangSeen()).toBe(false);
    expect(fsSync.existsSync(HANG_FILE)).toBe(false);
  });

  it('#430 (Adv-1) – a 2xx answer with an empty md_content does not clear the record', async () => {
    recordDoclingTimeout();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({ document: { md_content: '' }, status: 'success' })));
    await expect(new DoclingHttpConverter().convert(TEST_FILE)).rejects.toThrow('empty md_content');
    expect(doclingHangSeen()).toBe(true);
  });

  it('T15 – dispatcher option: fetch is called with dispatcher set to the undici Agent', async () => {
    let capturedOptions: RequestInit | undefined;
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, options: RequestInit) => {
      capturedOptions = options;
      return Promise.resolve(makeFetchResponse(MOCK_DOCLING_RESPONSE));
    }));

    const converter = new DoclingHttpConverter();
    await converter.convert(TEST_FILE);

    expect(capturedOptions).toBeDefined();
    expect((capturedOptions as any).dispatcher).toBeDefined();
  });

  it('T14 – structural guard (A1): json_content with >10000 pictures is skipped gracefully', async () => {
    const hugePics = Array.from({ length: 10_001 }, (_, i) => ({
      label: 'picture',
      prov: [{ page_no: i + 1, bbox: { l: 0, t: 0, r: 100, b: 200 }, charspan: [0, 0] as [number, number] }],
    }));

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: '## Page 1\n\nContent.',
        json_content: {
          pictures: hugePics,
          pages: { '1': { size: { width: 100, height: 200 } } },
        },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    // Structural guard bypasses computation → imagePageAnalysis is empty
    expect(result.imagePageAnalysis).toEqual([]);
    expect(result.markdown).toContain('## Page 1');
  });
});

// ---- Unit tests for pure functions ----

describe('computeImageDominantPages()', () => {
  it('returns [] for null input (A4 guard)', () => {
    expect(computeImageDominantPages(null)).toEqual([]);
  });

  it('returns [] when pictures is not an array (A4 guard)', () => {
    expect(computeImageDominantPages({ pictures: 'bad', pages: {} })).toEqual([]);
  });

  it('returns [] when pages is an array instead of object (A4 guard)', () => {
    // pages must be a Record<string,{size}>, not an array
    expect(computeImageDominantPages({ pictures: [], pages: [] })).toEqual([]);
  });

  it('skips pictures with non-finite bbox values (A4 guard)', () => {
    const doc = {
      pictures: [
        { label: 'picture', prov: [{ page_no: 1, bbox: { l: NaN, t: 0, r: 100, b: 200 }, charspan: [0, 0] as [number, number] }] },
      ],
      pages: { '1': { size: { width: 100, height: 200 } } },
    };
    const result = computeImageDominantPages(doc);
    // Picture was skipped due to invalid bbox → page 1 has no data → no result
    expect(result).toEqual([]);
  });

  it('multiple pictures on same page: totalPictureArea is summed correctly', () => {
    const doc = {
      pictures: [
        // Two pictures on page 1, each 10x10 = 100 area → total 200 of 100x100 = 10000 → ratio=0.02
        { prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 10, b: 10 }, charspan: [0, 0] as [number, number] }] },
        { prov: [{ page_no: 1, bbox: { l: 20, t: 0, r: 30, b: 10 }, charspan: [0, 0] as [number, number] }] },
      ],
      pages: { '1': { size: { width: 100, height: 100 } } },
    };
    const result = computeImageDominantPages(doc);
    expect(result).toHaveLength(1);
    expect(result[0].pictureAreaRatio).toBeCloseTo(0.02, 3);
    expect(result[0].isImageDominant).toBe(false);
  });
});

describe('stripBase64Images()', () => {
  it('removes inline base64 data URIs', () => {
    const md = 'Before. ![alt](data:image/png;base64,iVBORw0KGgo=) After.';
    expect(stripBase64Images(md)).toBe('Before.  After.');
  });

  it('leaves regular image links unchanged', () => {
    const md = '![alt](https://example.com/image.png)';
    expect(stripBase64Images(md)).toBe(md);
  });

  it('handles multiple base64 images in one pass', () => {
    const md = '![a](data:image/png;base64,abc) text ![b](data:image/gif;base64,def)';
    const result = stripBase64Images(md);
    expect(result).not.toContain('data:image');
    expect(result).toContain('text');
  });
});

// ---- splitPdf() unit tests ----

describe('splitPdf()', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('T27 – returns single buffer for PDF within chunk size (fast path)', async () => {
    // Default mock: --show-npages returns '1\n' → 1 page ≤ 50 → fast path reads file directly
    const result = await splitPdf(TEST_FILE, 50);
    expect(result).toHaveLength(1);
    expect(Buffer.isBuffer(result[0])).toBe(true);
  });

  it('T28 – splits 100-page PDF into 2 chunks of 50 pages each', async () => {
    // Override: --show-npages returns 100; subsequent qpdf split calls use default (succeed silently)
    vi.mocked(execFile).mockImplementationOnce((_cmd: any, _args: any, cb: any) => cb(null, '100\n', ''));

    const result = await splitPdf(TEST_FILE, 50);

    expect(result).toHaveLength(2);
    expect(Buffer.isBuffer(result[0])).toBe(true);
    expect(Buffer.isBuffer(result[1])).toBe(true);
    // qpdf called 3 times: 1 --show-npages + 2 split operations
    expect(vi.mocked(execFile)).toHaveBeenCalledTimes(3);
  });

  it('T29 – throws for PDF exceeding MAX_PDF_PAGES (S1 security guard)', async () => {
    vi.mocked(execFile).mockImplementationOnce((_cmd: any, _args: any, cb: any) => cb(null, '10001\n', ''));

    await expect(splitPdf(TEST_FILE, 50)).rejects.toThrow(
      'splitPdf: PDF has 10001 pages (max 10000)'
    );
  });
});

// ---- Multi-chunk convert() integration tests ----

describe('DoclingHttpConverter.convert() – multi-chunk path', () => {
  // Helper: override execFile so --show-npages returns `totalPages`.
  // Subsequent qpdf split calls fall through to the default mock (succeed silently).
  function mockQpdfForChunks(totalPages: number) {
    vi.mocked(execFile).mockImplementationOnce((_cmd: any, _args: any, cb: any) => cb(null, `${totalPages}\n`, ''));
  }

  beforeEach(() => {
    process.env.DOCLING_URL = 'http://localhost:5001';
    // Default execFile mock returns '1\n' (single-chunk path) — no reset needed here.
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('produces each qpdf chunk only after the previous chunk was sent (at most one chunk Buffer alive; security run-1 lead)', async () => {
    const base = vi.mocked(execFile).getMockImplementation()!; // the default, captured before any Once is queued
    const events: string[] = [];
    vi.mocked(execFile).mockImplementation(((cmd: any, args: any, cb: any) => {
      if (Array.isArray(args) && args.includes('--pages')) events.push('split');
      if (Array.isArray(args) && args.includes('--show-npages')) return cb(null, '150\n', ''); // 3 chunks of 50
      return (base as any)(cmd, args, cb);
    }) as any);
    try {
      const page = { document: { md_content: '## Page 1\n\nx', json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } } } } }, status: 'success' };
      vi.stubGlobal('fetch', vi.fn(async () => { events.push('send'); return makeFetchResponse(page); }));
      await new DoclingHttpConverter().convert(TEST_FILE);
      expect(events).toEqual(['split', 'send', 'split', 'send', 'split', 'send']);
    } finally {
      vi.mocked(execFile).mockImplementation(base as any);
    }
  });

  it('rejects a qpdf chunk larger than the input PDF plus PDF_CHUNK_SLACK_BYTES (shared-resource amplification)', async () => {
    const fsp = (await import('fs/promises')).default as unknown as { stat: ReturnType<typeof vi.fn> };
    mockQpdfForChunks(100);
    fsp.stat.mockResolvedValueOnce({ size: 1000 }).mockResolvedValueOnce({ size: 1000 + PDF_CHUNK_SLACK_BYTES + 1 });
    vi.stubGlobal('fetch', vi.fn());
    await expect(new DoclingHttpConverter().convert(TEST_FILE)).rejects.toThrow('chunk larger than the PDF itself');
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it('T30 – joins chunk markdowns with \\n\\n and merges imagePageAnalysis', async () => {
    mockQpdfForChunks(100); // 100 pages → 2 chunks of 50

    const chunk1Response = {
      document: {
        md_content: '## Page 1\n\nChunk one text.',
        json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } } } },
      },
      status: 'success',
    };
    const chunk2Response = {
      document: {
        md_content: '## Page 1\n\nChunk two text.',
        json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } } } },
      },
      status: 'success',
    };

    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(makeFetchResponse(chunk1Response))
      .mockResolvedValueOnce(makeFetchResponse(chunk2Response)));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.markdown).toContain('Chunk one text.');
    expect(result.markdown).toContain('Chunk two text.');
    // The two chunk markdowns are joined with \n\n
    const joinIndex = result.markdown.indexOf('Chunk one text.');
    const twoIndex = result.markdown.indexOf('Chunk two text.');
    expect(twoIndex).toBeGreaterThan(joinIndex);
    // #273: chunk 2 opens with its absolute marker (formula: pageOffset 50 + 1); the mock's own '## Page 1' line is
    // Docling text, so it is neutralised to fullwidth.
    expect(result.markdown.slice(joinIndex + 'Chunk one text.'.length, twoIndex)).toBe('\n\n## Page 51\n\n＃＃ Page 1\n\n');
  });

  it('T31 – FormData includes json format, do_picture_classification, md_page_break_placeholder', async () => {
    // Default mock: countPages=1 → single chunk (one fetch call to capture)
    let capturedFormData: FormData | undefined;
    vi.stubGlobal('fetch', vi.fn().mockImplementation((_url: string, options: RequestInit) => {
      capturedFormData = options.body as FormData;
      return Promise.resolve(makeFetchResponse({
        document: {
          md_content: '## Page 1\n\nContent.',
          json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } } } },
        },
        status: 'success',
      }));
    }));

    const converter = new DoclingHttpConverter();
    await converter.convert(TEST_FILE, { nonce: NONCE });

    expect(capturedFormData).toBeDefined();
    expect(capturedFormData!.getAll('to_formats')).toContain('json');
    expect(capturedFormData!.get('do_picture_classification')).toBe('false');
    // #273: the per-conversion nonce sentinel, sent bare (multipart turns newlines into \r\n)
    expect(capturedFormData!.get('md_page_break_placeholder')).toBe(SENTINEL);
  });

  it('T32 – page offset: chunk 2 imagePageAnalysis pageNos are shifted by CHUNK_SIZE_PAGES (50)', async () => {
    mockQpdfForChunks(100); // 100 pages → 2 chunks of 50

    // Chunk 1: picture on chunk-relative page 1; offset=0 → full-doc pageNo=1
    const chunk1Response = {
      document: {
        md_content: '## Page 1\n\nText.\n\n## Page 2\n\nMore.',
        json_content: {
          pictures: [
            { label: 'picture', prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 10, b: 10 }, charspan: [0, 0] as [number, number] }] },
          ],
          pages: {
            '1': { size: { width: 100, height: 100 } },
            '2': { size: { width: 100, height: 100 } },
          },
        },
      },
      status: 'success',
    };
    // Chunk 2: picture on chunk-relative page 1; offset=50 → full-doc pageNo=51
    const chunk2Response = {
      document: {
        md_content: '## Page 1\n\nText.\n\n## Page 2\n\nMore.',
        json_content: {
          pictures: [
            { label: 'picture', prov: [{ page_no: 1, bbox: { l: 0, t: 0, r: 10, b: 10 }, charspan: [0, 0] as [number, number] }] },
          ],
          pages: {
            '1': { size: { width: 100, height: 100 } },
            '2': { size: { width: 100, height: 100 } },
          },
        },
      },
      status: 'success',
    };

    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(makeFetchResponse(chunk1Response))
      .mockResolvedValueOnce(makeFetchResponse(chunk2Response)));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    // Chunk 1: chunk-relative pageNo=1, offset=0 → full-doc pageNo=1
    const page1Entries = result.imagePageAnalysis.filter(p => p.pageNo === 1);
    expect(page1Entries).toHaveLength(1);

    // Chunk 2: chunk-relative pageNo=1, offset=50 → full-doc pageNo=51
    const page51Entries = result.imagePageAnalysis.filter(p => p.pageNo === 51);
    expect(page51Entries).toHaveLength(1);

    // Total: 2 entries (one from each chunk)
    expect(result.imagePageAnalysis).toHaveLength(2);
  });

  it('T33 – sentinel replacement: each __DM_PAGE_BREAK_<nonce>__ line in md_content is replaced with ## Page N', async () => {
    // Simulate Docling returning the sentinel verbatim (as it actually does)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: `Section one.\n\n${SENTINEL}\n\nSection two.`,
        json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } }, '2': { size: { width: 100, height: 200 } } } },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE, { nonce: NONCE });

    expect(result.markdown).toBe('## Page 1\n\nSection one.\n\n## Page 2\n\nSection two.');
    expect(result.markdown).not.toContain('__DM_PAGE_BREAK');
  });

  it('N9 – mixed-case headers in merged multi-chunk output are normalized', async () => {
    mockQpdfForChunks(100);
    const makeChunk = (header: string) => ({
      document: {
        md_content: `## ${header}\n\nContent.`,
        json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } } } },
      },
      status: 'success',
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(makeFetchResponse(makeChunk('nAtionAl seCuRity')))
      .mockResolvedValueOnce(makeFetchResponse(makeChunk('CentRAl intelliGenCe'))));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.markdown).toContain('## National Security');
    expect(result.markdown).toContain('## Central Intelligence');
    expect(result.markdown).not.toMatch(/nAtionAl|seCuRity|CentRAl|intelliGenCe/);
  });
});

// ---- normalizeDoclingHeadings() unit tests ----

describe('normalizeDoclingHeadings()', () => {
  it('N1 – mixed-case artifact words are normalized to Titlecase', () => {
    // nAtionAl=4 changes, seCuRity=3, CounCil=3 → all ≥3 → normalized
    // T=single-char skip; hE=1 change, nEw=2 changes → both below threshold → unchanged
    // sTrEeT=5 changes → normalized
    const input = '## nAtionAl seCuRity CounCil\n\nBody text unchanged.\n\n## T hE nEw sTrEeT';
    const result = normalizeDoclingHeadings(input);
    expect(result).toContain('## National Security Council');
    expect(result).toContain('## T hE nEw Street');
    expect(result).toContain('Body text unchanged.');
  });

  it('N2 – all-caps acronyms are preserved unchanged', () => {
    expect(normalizeDoclingHeadings('## NPC Combat Rules')).toBe('## NPC Combat Rules');
    expect(normalizeDoclingHeadings('## ICE and NET Architecture')).toBe('## ICE and NET Architecture');
    expect(normalizeDoclingHeadings('## CHOOH2 Economy')).toBe('## CHOOH2 Economy');
  });

  it('N3 – already-correct title-case headers are unchanged', () => {
    expect(normalizeDoclingHeadings('## Weapons and Armor')).toBe('## Weapons and Armor');
    expect(normalizeDoclingHeadings('## The New Street Economy')).toBe('## The New Street Economy');
  });

  it('N4 – ## Page N markers pass through unchanged (1 case change = below threshold)', () => {
    const md = '## Page 1\n\nContent.\n\n## Page 42\n\nMore.';
    expect(normalizeDoclingHeadings(md)).toBe(md);
  });

  it('N5 – single-character tokens (drop-cap fragments) are not touched', () => {
    expect(normalizeDoclingHeadings('## W eapons')).toBe('## W eapons');
    expect(normalizeDoclingHeadings('## V EHICLE COMBAT')).toBe('## V EHICLE COMBAT');
  });

  it('N6 – per-word detection: only artifact words are normalized, clean words unchanged', () => {
    const result = normalizeDoclingHeadings('## nAtionAl Security CounCil');
    expect(result).toBe('## National Security Council');
  });

  it('N7 – non-header lines (body text, H4+, code) are unchanged', () => {
    expect(normalizeDoclingHeadings('#### H4 Header')).toBe('#### H4 Header');
    expect(normalizeDoclingHeadings('nAtionAl')).toBe('nAtionAl');
    expect(normalizeDoclingHeadings('    nAtionAl')).toBe('    nAtionAl');
  });

  it('N8 – H1 and H3 headers are also normalized', () => {
    expect(normalizeDoclingHeadings('# nAtionAl seCuRity')).toBe('# National Security');
    expect(normalizeDoclingHeadings('### seCuRity CounCil')).toBe('### Security Council');
  });

  it('N10 – hyphenated compound words: short compounds pass through, multi-segment compounds normalize', () => {
    // High-End: H→i(1), -skip, E→n(1) = 2 total changes < 3 → unchanged
    expect(normalizeDoclingHeadings('## High-End Weapons')).toBe('## High-End Weapons');
    // State-Of-The-Art: S→t(1), O→f(1), T→h(1), A→r(1) = 4 changes ≥ 3 → normalized.
    // Each title-case segment start (Of, The, Art) contributes a transition.
    // Normalized form is acceptable — multi-segment hyphenated title-case in a PDF header
    // is an unusual pattern; the corpus contains no confirmed examples.
    expect(normalizeDoclingHeadings('## State-Of-The-Art Cyberware')).toBe('## State-of-the-art Cyberware');
  });

  it('N11 – digit-containing words pass through unchanged', () => {
    expect(normalizeDoclingHeadings('## 2D6 Weapons')).toBe('## 2D6 Weapons');
    expect(normalizeDoclingHeadings('## DV6 vs DV12')).toBe('## DV6 vs DV12');
    expect(normalizeDoclingHeadings('## CHOOH2 Fuel Economy')).toBe('## CHOOH2 Fuel Economy');
  });
});
