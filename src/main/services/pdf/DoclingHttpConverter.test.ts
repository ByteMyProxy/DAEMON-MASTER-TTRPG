import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import { execFile } from 'child_process';
import { DoclingHttpConverter, computeImageDominantPages, filterImageDominantPages, stripBase64Images, splitPdf, normalizeDoclingHeadings } from './DoclingHttpConverter.js';

// ALLOWED_BASE_DIR is resolved at module load time from UPLOAD_TEMP_DIR || './temp-uploads'.
// Tests must use a path inside that directory. We derive it the same way the module does.
const TEST_UPLOAD_DIR = path.resolve(process.env.UPLOAD_TEMP_DIR || './temp-uploads');
const TEST_FILE = path.join(TEST_UPLOAD_DIR, 'test.pdf');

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
        md_content: '## Page 1\n\nMap content.\n\n## Page 2\n\nText content.',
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
    const result = await converter.convert(TEST_FILE);

    const page1 = result.imagePageAnalysis.find(p => p.pageNo === 1);
    expect(page1).toBeDefined();
    expect(page1!.pictureAreaRatio).toBeCloseTo(0.1, 2);
    expect(page1!.isImageDominant).toBe(false);
    // Both pages retained — page 1 is not dominant
    expect(result.markdown).toContain('## Page 1');
    expect(result.markdown).toContain('## Page 2');
  });

  it('T5 – page-section stripping: dominant pages absent from markdown, non-dominant pages present', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse(MOCK_DOCLING_RESPONSE)));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    // Page 2 is dominant (ratio=1.0) → must be removed
    expect(result.markdown).not.toContain('## Page 2');
    // Pages 1 and 3 are non-dominant → must be retained
    expect(result.markdown).toContain('## Page 1');
    expect(result.markdown).toContain('## Page 3');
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

  it('T8 – order of operations: page-section filter runs before base64 strip', async () => {
    // Page 2 is dominant and contains base64. After filtering, page 2 section is dropped first.
    // Then base64 strip runs on remaining content (page 1 and 3).
    // If order was reversed, page 1 would lose its base64 but page 2 section would remain.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse(MOCK_DOCLING_RESPONSE)));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    // Page 2 was dropped by section filter (not just stripped)
    expect(result.markdown).not.toContain('## Page 2');
    // No base64 anywhere in output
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

  it('T11 – empty markdown after filtering: throws rather than returning empty string', async () => {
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
    await expect(converter.convert(TEST_FILE)).rejects.toThrow(
      'markdown is empty after filtering'
    );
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

describe('filterImageDominantPages()', () => {
  it('returns original markdown when no dominant pages', () => {
    const md = '## Page 1\n\nText.\n\n## Page 2\n\nMore.';
    expect(filterImageDominantPages(md, new Set())).toBe(md);
  });

  it('removes dominant page sections', () => {
    const md = '## Page 1\n\nKeep.\n\n## Page 2\n\nDrop.\n\n## Page 3\n\nKeep.';
    const result = filterImageDominantPages(md, new Set([2]));
    expect(result).toContain('## Page 1');
    expect(result).not.toContain('## Page 2');
    expect(result).toContain('## Page 3');
  });

  it('preserves pre-page preamble text', () => {
    const md = '# Title\n\nIntro.\n\n## Page 1\n\nContent.';
    const result = filterImageDominantPages(md, new Set([1]));
    expect(result).toContain('# Title');
    expect(result).toContain('Intro.');
    expect(result).not.toContain('## Page 1');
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
    expect(result.markdown.slice(joinIndex + 'Chunk one text.'.length, twoIndex)).toBe('\n\n## Page 1\n\n');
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
    await converter.convert(TEST_FILE);

    expect(capturedFormData).toBeDefined();
    expect(capturedFormData!.getAll('to_formats')).toContain('json');
    expect(capturedFormData!.get('do_picture_classification')).toBe('false');
    expect(capturedFormData!.get('md_page_break_placeholder')).toBe('\n__DM_PAGE_BREAK__\n');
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

  it('T33 – sentinel replacement: __DM_PAGE_BREAK__ in md_content is replaced with ## Page N', async () => {
    // Simulate Docling returning the sentinel verbatim (as it actually does)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeFetchResponse({
      document: {
        md_content: '__DM_PAGE_BREAK__\n\nSection one.\n\n__DM_PAGE_BREAK__\n\nSection two.',
        json_content: { pictures: [], pages: { '1': { size: { width: 100, height: 200 } }, '2': { size: { width: 100, height: 200 } } } },
      },
      status: 'success',
    })));

    const converter = new DoclingHttpConverter();
    const result = await converter.convert(TEST_FILE);

    expect(result.markdown).toContain('## Page 1');
    expect(result.markdown).toContain('## Page 2');
    expect(result.markdown).not.toContain('__DM_PAGE_BREAK__');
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
