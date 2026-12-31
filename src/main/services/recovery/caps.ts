// #273 Phase 0: every cap of appendix §A, the measured constants, the nine module-load assertions and the parent
// budget (plan .omc/02_plans/resolved/issue-273.md Phase 0; appendix §A, §A.1). Read-only for P1-P6.
//
// Each cap is enforced where the data is produced and checked again by the receiver. The assertions below make the
// writer <= reader <= compose chain and the heap arithmetic a property of this file: an inconsistent edit fails at
// import, never at run time. The appendix §B.3 grep rule applies here (no locale comparison, Intl, Date or random).

export const MiB = 1024 * 1024;

// ---- Text-layer child and scheduler (appendix §A) ----
/** Pages per book read from the text layer; pages above it are not read (`partial`, reason `pages`). */
export const MAX_RECOVERY_PAGES = 1000;
/** Child run time per import; semaphore wait is excluded (N17). */
export const TEXTLAYER_IMPORT_BUDGET_MS = 15 * 60 * 1000;
/** `childSemaphore` wait per job (one chunk or one compose), not cumulative; breach is the transient `queue_timeout`. */
export const TEXTLAYER_QUEUE_WAIT_PER_JOB_MS = 10 * 60 * 1000;
/** Per 50-page chunk: SIGKILL, reason `timeout`. */
export const TEXTLAYER_CHUNK_TIMEOUT_MS = 90 * 1000;
/** RSS per child (text-layer and compose), watchdog on `/proc/<pid>/status` VmRSS every 250 ms. */
export const TEXTLAYER_RSS_CAP_BYTES = 1536 * MiB;
/** `--max-old-space-size` of the text-layer child. */
export const TEXTLAYER_HEAP_MB = 512;
export const MAX_LINES_PER_PAGE = 5000;
export const MAX_LINE_CHARS = 2000;
export const MAX_CHARS_PER_CHUNK = 2_000_000;
/** `v8.serialize(response).length` in the child before `process.send`. */
export const MAX_RESPONSE_BYTES_PER_CHUNK = 32 * MiB;
export const MAX_REGIONS_PER_PAGE = 200;
export const MAX_REGIONS_PER_BOOK = 5000;
/** One region encodes to at most this (appendix §B.1): over it `chars` is dropped, then lines and `error`. */
export const MAX_REGION_ENCODED_BYTES = 1 * MiB;

// ---- Book file and the parent (appendix §A, §A.1, O11, NEW-1) ----
/** Encoded JSON for the whole `<name>.textlayer.json.gz` (header + pages + regions). */
export const TEXTLAYER_BOOK_MAX_BYTES = 48 * MiB;
/**
 * V8 heap bytes per encoded JSON byte of the decoded regions the parent holds (integer tenths, decision (d)); the
 * P0 test measures the retained heap on the realistic chars-heavy fixture and asserts <= 5.
 */
export const HEAP_PER_JSON_BYTE = 5;
/**
 * The transient `v8.serialize` copy when the regions go to the compose child as `EncodedRegion[]` (positional
 * arrays, decision (d)); the P0 test measures it on the realistic chars-heavy fixture and asserts <= 1.
 */
export const IPC_COPY_PER_JSON_BYTE = 1;
/** Summed over every live import accumulator in the process (`parentBudget`). 288 MiB = 48 MiB x (4 + 2), decision (d). */
export const RECOVERY_PARENT_HEAP_MAX = 288 * MiB;

// ---- Compose child (appendix §A, §B.5) ----
export const COMPOSE_TIMEOUT_MS = 120 * 1000;
export const COMPOSE_HEAP_MB = 1024;
/**
 * #437: `prlimit --as` of the compose child (pure JS, no WASM), applied only to the built `.js` entry when
 * `/usr/bin/prlimit` exists (`utils/prlimit.ts`). Measured on the dist entry with the largest request the caps allow
 * (`__fixtures__/composeAsWorker.mts`: 32 MiB md cap, 5000 regions, 48 MiB encoded text layer; VmPeak read from
 * `/proc/<pid>/status` at the reply): worst VmPeak 2.093 GiB (import mode); `--as` 1.5 GiB and 2 GiB
 * abort, 2.5 / 3 / 3.25 GiB answer ok. Cap = worst x 1.5 rounded up to 256 MiB = 3328 MiB, under the 4 GiB cgroup
 * (`.omc/state/issue-437-measurements.md`).
 * The WASM children (textlayer, pagetext, maps render, OCR) are never wrapped: V8 reserves ~10 GiB of address space
 * per Wasm memory, so `--as=3G` fails at module load, and with the trap handler off the largest real chunk needs
 * >= 4 GiB, no tighter than the cgroup (#273 P2 spike). They stay on `--max-old-space-size` + the RSS poll + cgroup.
 */
export const COMPOSE_AS_CAP_BYTES = 3328 * MiB;
/** Docling markdown read by the compose child. */
export const COMPOSE_DOCLING_MD_MAX_BYTES = 32 * MiB;
/** Request, or decompressed file plus the Docling md plus the LLM overlay (#332). */
export const COMPOSE_INPUT_MAX_BYTES = 104 * MiB;
export const COMPOSE_OUTPUT_MAX_BYTES = 96 * MiB;
export const COMPOSE_REGION_OPS = 2_000_000;
/**
 * #422: grid ops all template high-grid checks of one compose may spend together (each check is also capped at
 * COMPOSE_REGION_OPS). Once spent, a remaining candidate counts as not high-grid; the first-copy keep still guards its
 * words.
 */
export const COMPOSE_TEMPLATE_GRID_OPS = 32 * COMPOSE_REGION_OPS;
/** Compressed bytes the compose child reader accepts. */
export const TEXTLAYER_GZ_MAX_READ = 52 * MiB;
/** `gunzipSync(buf, { maxOutputLength })`. */
export const TEXTLAYER_GZ_MAX_OUTPUT = 64 * MiB;

// ---- Indexing memory (O14-O19, O21, O22) ----
/** UTF-8 markdown per indexing job, checked on arrival before any wait (O21). */
export const MAX_INDEX_MD_BYTES = 32 * MiB;
/** UTF-8 markdown per campaign-scope job (O17). */
export const MAX_CAMPAIGN_MD_BYTES = 8 * MiB;
/** Chunk-overlap factor of `chunkSections` (chunk 1024, advance 874): the stored chunk bytes of a cap-sized md. */
const CHUNK_OVERLAP_NUM = 1024;
const CHUNK_OVERLAP_DEN = 874;
/** `ceil(MAX_INDEX_MD_BYTES x 1024/874)`: the global-scope manual-vectorize chunk-bytes limit (architect fix 2). */
export const MAX_INDEX_CHUNK_BYTES = Math.ceil((MAX_INDEX_MD_BYTES * CHUNK_OVERLAP_NUM) / CHUNK_OVERLAP_DEN);
/** `ceil(MAX_CAMPAIGN_MD_BYTES x 1024/874)`: the campaign-scope manual-vectorize chunk-bytes limit. */
export const MAX_CAMPAIGN_CHUNK_BYTES = Math.ceil((MAX_CAMPAIGN_MD_BYTES * CHUNK_OVERLAP_NUM) / CHUNK_OVERLAP_DEN);
/** `indexingSlot` wait for background jobs (O16). */
export const INDEXING_SLOT_WAIT_MS = 2 * 60 * 60 * 1000;
/** `indexingSlot` wait inside an HTTP request: the two global-scope rag routes (O18). */
export const INDEXING_SLOT_ROUTE_WAIT_MS = 30 * 1000;
/** `doclingSlot` wait per conversion (O22). */
export const DOCLING_SLOT_WAIT_MS = 6 * 60 * 60 * 1000;
/** #333: `doclingSlot` wait for a startup Phase D re-conversion, so a book's ingest claim is never held for hours (S3). */
export const PHASE_D_SLOT_WAIT_MS = 30_000;
/** V8 heap bytes per UTF-8 byte of md through `processUpload` + `chunkSections` + `vectorizeDocument` (P0, N5-1, N6-2). */
export const HEAP_PER_MD_BYTE = 8;
/** `--max-old-space-size` of the backend (Dockerfile CMD). Never raised (O25). */
export const MAIN_HEAP_MB = 1024;

// ---- Measured constants (O21, O25; .omc/state/issue-273-measurements.md) ----
/**
 * Always `ceil-MiB(1.3 x the largest measured chunk response with image_export_mode=placeholder)` over the Core
 * Rulebook, Night City 2045 600 dpi and Black Chrome v1.5 (M-3). Replaces the 200 MB literal of
 * `DoclingHttpConverter.convertChunk` (Opus A). The live gate records the size again and keeps the larger value.
 */
export const DOCLING_MAX_RESPONSE_BYTES = 5 * MiB;
/**
 * Heap delta per response byte of the whole per-chunk path after `arrayBuffer()` (decode, `JSON.parse`, marker
 * replace, dominant-page filter, base64 strip; C11-2), rounded up to the next 0.5.
 */
export const DOCLING_RESPONSE_HEAP_PER_BYTE = 10.5; // measured 10.06 (P1 C11-2 test, real non-Latin-1 fixture; P0 measured 6 with a Latin-1 fixture)
/** P, derived, never a literal: the heap peak of one chunk response's decode + parse at the enforced cap. */
export const DOCLING_RESPONSE_PEAK_MB = Math.ceil((DOCLING_MAX_RESPONSE_BYTES * DOCLING_RESPONSE_HEAP_PER_BYTE) / MiB);
/** B: backend `heapUsed` after module and catalog load, whole MiB, the larger of the P0 and live values. */
export const BACKEND_BASELINE_HEAP_MB = 70;

// ---- rag upload gate (O23, O26) ----
/** Public pool of in-flight `POST /api/rag/upload` requests. */
export const MAX_RAG_UPLOADS_IN_FLIGHT = 2;
/** Reserved in-flight slot for a request whose `Authorization` header passes the import-token check. */
export const RAG_UPLOAD_ADMIN_SLOTS = 1;
/** From gate admission until multer has stored the file. */
export const RAG_UPLOAD_BODY_TIMEOUT_MS = 120 * 1000;

// ---- Startup and persistence (appendix §A) ----
export const PHASE_S_CLEANUP_WAIT_MS = 30 * 1000;
export const PHASE_R_MAX_ATTEMPTS = 3;
export const SIDECAR_MAX_READ = 16 * MiB;
export const ROW_LINES_JSON_MAX = 1 * MiB;
export const ROW_FEATURES_JSON_MAX = 64 * 1024;
export const DOC_REGION_BYTES_MAX = 64 * MiB;
export const CHILD_STDERR_MAX_BYTES = 8 * 1024;
export const CHILD_STDERR_LINE_MAX = 512;

// ---- Map rendering (#50, plan .omc/02_plans/resolved/issue-50.md Phase 1, assumption A4) ----
/** Per render child (one batch): SIGKILL, reason `timeout`. */
export const MAP_RENDER_TIMEOUT_MS = 120 * 1000;
/** Regions per render child. */
export const MAP_RENDER_BATCH = 16;
/** Children per map-pass trigger beyond `ceil(N / MAP_RENDER_BATCH)` (retries, bisection, singles). */
export const MAP_PASS_EXTRA_CHILDREN = 20;
/** Rendered PNG size; over it the region is `too_large`. */
export const MAP_PNG_MAX_BYTES = 8 * MiB;
/** `class = 'map'` regions read per book; at most `MAX_REGIONS_PER_BOOK` (assertion 10). */
export const MAX_MAPS_PER_BOOK = 500;
/** RSS per render child (same watchdog as the text-layer child; stays under `TEXTLAYER_RSS_CAP_BYTES`). */
export const MAP_RENDER_RSS_CAP_BYTES = 768 * MiB;
/** Failed render attempts at one `MAP_RENDER_VERSION` before a region is `failed`. */
export const MAP_RENDER_MAX_ATTEMPTS = 2;

// ---- PDF page-text child (#423, the fallback converter and PDFExtractor; plan .omc/02_plans/resolved/issue-423.md) ----
/** Per page-text child (one whole book): SIGKILL, reason `timeout`. */
export const PAGETEXT_TIMEOUT_MS = 300 * 1000;
/** RSS per page-text child (same watchdog as the text-layer child; stays under `TEXTLAYER_RSS_CAP_BYTES`, assertion 16). */
export const PAGETEXT_RSS_CAP_BYTES = 768 * MiB;
/** V8 heap of the page-text child (`--max-old-space-size`). */
export const PAGETEXT_HEAP_MB = 512;
/** Pages per book the fallback converter reads; more is `over_cap` (reason `pages`) before any text is read. */
export const PAGETEXT_MAX_PAGES = 5000;
/** Pages whose text extraction throws, at most `min(this, ceil(10% of pages))`, else the book is `rejected`. */
export const PAGETEXT_MAX_FAILED_PAGES = 50;
/**
 * UTF-8 bytes of page text per reply. Heap (9b, no new term): the reply arrives under `doclingSlot` in place of a
 * Docling response; <= C bytes is <= 2C as V8 strings, IPC decode (buffer + strings) and the md build (parts + joined
 * md, page texts dropped as they are used) each peak at about 4C, inside the Docling term `max(4C, 2C + P)`.
 * #634: the stat block pages are read outside `doclingSlot`, with a cap of their own (`statBlockPages.ts`, 4 MiB).
 */
export const PAGETEXT_MAX_TEXT_BYTES = MAX_INDEX_MD_BYTES;

// ---- LLM region assist (#332, plan .omc/02_plans/resolved/issue-332.md Phase 1) ----
/** #436: prompt cap of the region-assist CLI client (`server.ts`), which also classifies replaced chunks (step 7). */
export const LLM_ASSIST_CLIENT_MAX_PROMPT_BYTES = 64 * 1024;
/** UTF-8 bytes of one region prompt; over it the region is cached `rejected/too_large` without a call. */
export const LLM_ASSIST_PROMPT_MAX_BYTES = 32 * 1024;
/** Characters of one stored accepted answer (`region_llm_answers.markdown` CHECK). */
export const LLM_ASSIST_ANSWER_MAX_CHARS = 65_536;
/** UTF-8 bytes of the overlay one compose request carries (and the parent holds). */
export const LLM_ASSIST_OVERLAY_MAX_BYTES = 8 * MiB;
/** Visible lines a region needs to be asked (#397: distinct encoded lines, never segments; `askLineCount`). */
export const LLM_ASSIST_MIN_LINES = 2;
/** #397: most gap segments one prompt line may split into; more -> the line stays whole. */
export const LLM_ASSIST_SEGMENTS_MAX = 16;
/** #397: a line splits where `DEN * gap > NUM * size` between consecutive non-blank glyphs (gap > 0.8 x size). */
export const LLM_ASSIST_SEGMENT_GAP_NUM = 8;
export const LLM_ASSIST_SEGMENT_GAP_DEN = 10;
/** #397: unused whole lines above the table the guard keeps as captions, at most. */
export const LLM_ASSIST_CAPTION_LINES_MAX = 2;
/** #397: a caption's bottom (`y + h`) must be more than this many points above every non-rotated used line. */
export const LLM_ASSIST_CAPTION_MARGIN_PT = 1;
/** Fallback poll and paused re-poll interval. */
export const LLM_ASSIST_POLL_MS = 600_000;
/** Quiet time after the last GM chat request before the queue asks again. */
export const LLM_ASSIST_GM_QUIET_MS = 120_000;
/** `complete()` throws per region before it is cached `failed/cli_error`. */
export const LLM_ASSIST_MAX_ATTEMPTS = 3;
/** #673: more asks of a region whose answer the guard rejected, before `rejected` is cached (3 asks in all). */
export const LLM_ASSIST_GUARD_REASKS = 2;
/** Back-off before the 2nd and 3rd attempt (each <= 30 min). */
export const LLM_ASSIST_BACKOFF_MS: readonly number[] = Object.freeze([60_000, 240_000]);
/** First cooldown of the `cli_unavailable` probe (#416); doubled after every probe that reaches the CLI. */
export const LLM_ASSIST_PROBE_MS = 15 * 60_000;
/** Longest cooldown between two `cli_unavailable` probes (#416). */
export const LLM_ASSIST_PROBE_MAX_MS = 6 * 3_600_000;
/** Consecutive unparsable answers that pause the queue `cli_unavailable`. */
export const LLM_ASSIST_NOT_JSON_PAUSE = 3;
/** Wait before re-running a `'busy'` apply. */
export const LLM_ASSIST_RETRY_MS = 30_000;
/** `'busy'` re-runs per apply. */
export const LLM_ASSIST_BUSY_RETRIES = 3;
/** Internal `LLMClient` retries for the region-assist client: 0, so each counted ask is exactly one CLI run. */
export const LLM_ASSIST_CLI_RETRIES = 0;
/** Heap bytes per UTF-8 md byte a replace holds (md + new md as UTF-16, worst case 4C). */
export const LLM_ASSIST_REPLACE_MD_FACTOR = 4;

// ---- OCR of no-text picture regions (#335, plan .omc/02_plans/resolved/issue-335.md Phase 1, A6, A7) ----
/** Regions per OCR child, at most. */
export const OCR_BATCH = 8;
/** Longest side of a rendered OCR crop in pixels (A6). */
export const OCR_MAX_SIDE_PX = 2400;
/** Render resolution of an OCR crop (A6). */
export const OCR_RENDER_DPI = 300;
/** Summed crop pixels per OCR child; a batch is cut by count or pixels, whichever is reached first. */
export const OCR_BATCH_MAX_PIXELS = (OCR_BATCH * OCR_MAX_SIDE_PX * OCR_MAX_SIDE_PX) / 2;
/** Per OCR child: SIGKILL, reason `timeout`. */
export const OCR_CHILD_TIMEOUT_MS = 120 * 1000;
/** The child starts no new recognition after it (the batch's first region is always processed) and replies `partial`. */
export const OCR_CHILD_SOFT_DEADLINE_MS = 90 * 1000;
/** RSS per OCR child (worker thread + WASM included; `--max-old-space-size` is per isolate). */
export const OCR_RSS_CAP_BYTES = 1024 * MiB;
/** Characters of one stored and sent OCR text. */
export const OCR_TEXT_MAX_CHARS = 4096;
/** Lines of one stored and sent OCR text. */
export const OCR_MAX_LINES = 200;
/** Regions read per OCR pass (per book); the rest are mapped `capped`. */
export const OCR_MAX_RENDERS_PER_BOOK = 1000;
/** Default engine runs per book (env `OCR_MAX_REGIONS_PER_BOOK`, A7). */
export const OCR_DEFAULT_MAX_REGIONS = 200;
/** Children per OCR pass beyond `ceil(N / OCR_BATCH)` (retries, bisection, singles). */
export const OCR_PASS_EXTRA_CHILDREN = 10;
/** Wall clock per OCR pass (one book). */
export const OCR_PASS_DEADLINE_MS = 20 * 60 * 1000;
/** Child run time of the separate OCR `ImportScheduler` (import, Phase D). */
export const OCR_IMPORT_BUDGET_MS = 10 * 60 * 1000;
/** Failed attempts at one engine key before a region is `failed`. */
export const OCR_MAX_ATTEMPTS = 2;
/** Cached crop hashes sent per OCR request (`skipHashes`). */
export const OCR_MAX_SKIP_HASHES = OCR_MAX_RENDERS_PER_BOOK;

// ---------------------------------------------------------------------------------------------------------------
// Module-load assertions (appendix §A, R1, O11, O14, O17, O21, O25)
// ---------------------------------------------------------------------------------------------------------------

/** The values the assertions read. Tests pass an inverted copy to `assertCapInvariants`. */
export interface CapValues {
  TEXTLAYER_BOOK_MAX_BYTES: number;
  TEXTLAYER_GZ_MAX_READ: number;
  TEXTLAYER_GZ_MAX_OUTPUT: number;
  COMPOSE_INPUT_MAX_BYTES: number;
  COMPOSE_OUTPUT_MAX_BYTES: number;
  COMPOSE_DOCLING_MD_MAX_BYTES: number;
  COMPOSE_HEAP_MB: number;
  MAX_RESPONSE_BYTES_PER_CHUNK: number;
  HEAP_PER_JSON_BYTE: number;
  IPC_COPY_PER_JSON_BYTE: number;
  RECOVERY_PARENT_HEAP_MAX: number;
  MAIN_HEAP_MB: number;
  HEAP_PER_MD_BYTE: number;
  MAX_INDEX_MD_BYTES: number;
  MAX_CAMPAIGN_MD_BYTES: number;
  DOCLING_MAX_RESPONSE_BYTES: number;
  DOCLING_RESPONSE_HEAP_PER_BYTE: number;
  BACKEND_BASELINE_HEAP_MB: number;
  MAX_REGIONS_PER_BOOK: number;
  MAX_MAPS_PER_BOOK: number;
  LLM_ASSIST_OVERLAY_MAX_BYTES: number;
  LLM_ASSIST_REPLACE_MD_FACTOR: number;
  LLM_ASSIST_PROBE_MS: number;
  LLM_ASSIST_PROBE_MAX_MS: number;
  LLM_ASSIST_BACKOFF_MAX_MS: number;
  TEXTLAYER_RSS_CAP_BYTES: number;
  OCR_RSS_CAP_BYTES: number;
  OCR_TEXT_MAX_CHARS: number;
  OCR_MAX_RENDERS_PER_BOOK: number;
  OCR_DEFAULT_MAX_REGIONS: number;
  PAGETEXT_RSS_CAP_BYTES: number;
}

export const CAP_VALUES: Readonly<CapValues> = Object.freeze({
  TEXTLAYER_BOOK_MAX_BYTES,
  TEXTLAYER_GZ_MAX_READ,
  TEXTLAYER_GZ_MAX_OUTPUT,
  COMPOSE_INPUT_MAX_BYTES,
  COMPOSE_OUTPUT_MAX_BYTES,
  COMPOSE_DOCLING_MD_MAX_BYTES,
  COMPOSE_HEAP_MB,
  MAX_RESPONSE_BYTES_PER_CHUNK,
  HEAP_PER_JSON_BYTE,
  IPC_COPY_PER_JSON_BYTE,
  RECOVERY_PARENT_HEAP_MAX,
  MAIN_HEAP_MB,
  HEAP_PER_MD_BYTE,
  MAX_INDEX_MD_BYTES,
  MAX_CAMPAIGN_MD_BYTES,
  DOCLING_MAX_RESPONSE_BYTES,
  DOCLING_RESPONSE_HEAP_PER_BYTE,
  BACKEND_BASELINE_HEAP_MB,
  MAX_REGIONS_PER_BOOK,
  MAX_MAPS_PER_BOOK,
  LLM_ASSIST_OVERLAY_MAX_BYTES,
  LLM_ASSIST_REPLACE_MD_FACTOR,
  LLM_ASSIST_PROBE_MS,
  LLM_ASSIST_PROBE_MAX_MS,
  LLM_ASSIST_BACKOFF_MAX_MS: Math.max(...LLM_ASSIST_BACKOFF_MS),
  TEXTLAYER_RSS_CAP_BYTES,
  OCR_RSS_CAP_BYTES,
  OCR_TEXT_MAX_CHARS,
  OCR_MAX_RENDERS_PER_BOOK,
  OCR_DEFAULT_MAX_REGIONS,
  PAGETEXT_RSS_CAP_BYTES,
});

/** `ceil(DOCLING_MAX_RESPONSE_BYTES x DOCLING_RESPONSE_HEAP_PER_BYTE / MiB)` for any value set (O25). */
export function doclingResponsePeakMb(c: Pick<CapValues, 'DOCLING_MAX_RESPONSE_BYTES' | 'DOCLING_RESPONSE_HEAP_PER_BYTE'>): number {
  return Math.ceil((c.DOCLING_MAX_RESPONSE_BYTES * c.DOCLING_RESPONSE_HEAP_PER_BYTE) / MiB);
}

function assert(cond: boolean, name: string): void {
  if (!cond) throw new Error(`recovery caps: assertion ${name} failed`);
}

/** The module-load assertions of appendix §A (1-9), #50 (10), #332 (11), #335 (12-15), #423 (16) and #416 (17); throws on the first failure. Called at import on `CAP_VALUES`. */
export function assertCapInvariants(c: CapValues): void {
  // 1. writer <= reader <= compose
  assert(c.TEXTLAYER_BOOK_MAX_BYTES <= c.TEXTLAYER_GZ_MAX_OUTPUT && c.TEXTLAYER_GZ_MAX_OUTPUT <= c.COMPOSE_INPUT_MAX_BYTES, '1 (writer <= reader <= compose)');
  // 2. gzip worst-case expansion
  assert(c.TEXTLAYER_GZ_MAX_READ >= c.TEXTLAYER_BOOK_MAX_BYTES + 2 * MiB, '2 (gz read >= book + 2 MiB)');
  // 3. compose input holds the file, the Docling md and the LLM overlay (#332)
  assert(c.COMPOSE_INPUT_MAX_BYTES >= c.TEXTLAYER_GZ_MAX_OUTPUT + c.COMPOSE_DOCLING_MD_MAX_BYTES + c.LLM_ASSIST_OVERLAY_MAX_BYTES, '3 (compose input)');
  // 4. compose output holds the Docling md and every recovered line
  assert(c.COMPOSE_OUTPUT_MAX_BYTES >= c.COMPOSE_DOCLING_MD_MAX_BYTES + c.TEXTLAYER_BOOK_MAX_BYTES, '4 (compose output)');
  // 5. compose heap (UTF-16 output strings, hence x 2)
  assert(c.COMPOSE_HEAP_MB * MiB >= c.COMPOSE_INPUT_MAX_BYTES * c.HEAP_PER_JSON_BYTE + c.COMPOSE_OUTPUT_MAX_BYTES * 2, '5 (compose heap)');
  // 6. one chunk response fits the book
  assert(c.MAX_RESPONSE_BYTES_PER_CHUNK <= c.TEXTLAYER_BOOK_MAX_BYTES, '6 (chunk response <= book)');
  // 7. a lone import never hits parent_budget (decoded objects + the IPC copy)
  assert(c.RECOVERY_PARENT_HEAP_MAX >= c.TEXTLAYER_BOOK_MAX_BYTES * (c.HEAP_PER_JSON_BYTE + c.IPC_COPY_PER_JSON_BYTE), '7 (parent budget >= book x (heap + ipc))');
  // 8. the parent budget is at most a third of the main heap (1/4 until decision (d): 288 MiB = 28.1% of 1024)
  assert(c.RECOVERY_PARENT_HEAP_MAX <= (c.MAIN_HEAP_MB * MiB) / 3, '8 (parent budget <= main heap / 3)');
  // 9a. slot holders: one indexingSlot md, one campaignIndexSlot md and the parent budget
  const slotHolders = c.HEAP_PER_MD_BYTE * (c.MAX_INDEX_MD_BYTES + c.MAX_CAMPAIGN_MD_BYTES) + c.RECOVERY_PARENT_HEAP_MAX;
  assert(slotHolders <= (c.MAIN_HEAP_MB * MiB * 11) / 16, '9a (slot holders <= 11/16 of the main heap)');
  // 9b. all bounded consumers: 9a + the compose md (4C) + the Docling peak max(4C, 2C + P) + the backend baseline B
  // + the parent-held LLM overlay (#332: UTF-16 string x 2 + the IPC copy x 1)
  const peakBytes = doclingResponsePeakMb(c) * MiB;
  const composeMd = 4 * c.MAX_INDEX_MD_BYTES;
  const doclingPeak = Math.max(4 * c.MAX_INDEX_MD_BYTES, 2 * c.MAX_INDEX_MD_BYTES + peakBytes);
  const overlayHeld = 3 * c.LLM_ASSIST_OVERLAY_MAX_BYTES;
  const all = slotHolders + composeMd + doclingPeak + c.BACKEND_BASELINE_HEAP_MB * MiB + overlayHeld;
  assert(all <= c.MAIN_HEAP_MB * MiB, '9b (12C + 320 + max(4C, 2C + P) + B + 3 x overlay <= MAIN_HEAP_MB)');
  // 10. a book never has more maps than regions (#50)
  assert(c.MAX_MAPS_PER_BOOK <= c.MAX_REGIONS_PER_BOOK, '10 (maps per book <= regions per book)');
  // 11. a replace (md + new md) fits the one indexingSlot md budget (#332)
  assert(c.LLM_ASSIST_REPLACE_MD_FACTOR <= c.HEAP_PER_MD_BYTE, '11 (replace md factor <= heap per md byte)');
  // 12. an OCR child stays under the text-layer child RSS cap (#335)
  assert(c.OCR_RSS_CAP_BYTES <= c.TEXTLAYER_RSS_CAP_BYTES, '12 (OCR RSS <= text-layer RSS)');
  // 13. one OCR text (UTF-8, at most 3 bytes per UTF-16 unit) fits the shared overlay budget (#335)
  assert(c.OCR_TEXT_MAX_CHARS * 3 <= c.LLM_ASSIST_OVERLAY_MAX_BYTES, '13 (OCR text <= overlay budget)');
  // 14. an OCR pass never reads more regions than a book holds (#335)
  assert(c.OCR_MAX_RENDERS_PER_BOOK <= c.MAX_REGIONS_PER_BOOK, '14 (OCR renders per book <= regions per book)');
  // 15. the default engine-run cap fits the render cap (#335)
  assert(c.OCR_DEFAULT_MAX_REGIONS <= c.OCR_MAX_RENDERS_PER_BOOK, '15 (OCR default runs <= OCR renders per book)');
  // 16. a page-text child stays under the text-layer child RSS cap (#423)
  assert(c.PAGETEXT_RSS_CAP_BYTES <= c.TEXTLAYER_RSS_CAP_BYTES, '16 (page-text RSS <= text-layer RSS)');
  // 17. the probe cooldown fits its cap and outlasts every per-doc backoff (#416; the backoff margin is defensive)
  assert(c.LLM_ASSIST_PROBE_MS <= c.LLM_ASSIST_PROBE_MAX_MS && c.LLM_ASSIST_PROBE_MS > c.LLM_ASSIST_BACKOFF_MAX_MS, '17 (backoff < probe <= probe max)');
}

assertCapInvariants(CAP_VALUES);

// ---------------------------------------------------------------------------------------------------------------
// Parent budget (appendix §A `RECOVERY_PARENT_HEAP_MAX`, NEW-1)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Process-wide reservation of decoded-region heap across every live import. The P5 accumulator reserves
 * `encodedBytes x (HEAP_PER_JSON_BYTE + IPC_COPY_PER_JSON_BYTE)` before admitting a region and releases the same
 * amount in `finally` after compose or `composeFallback`.
 */
export const parentBudget = {
  _used: 0,
  get used(): number {
    return this._used;
  },
  /** False (and nothing changed) when `used + bytes` would exceed `RECOVERY_PARENT_HEAP_MAX`. */
  reserve(bytes: number): boolean {
    if (!Number.isFinite(bytes) || bytes < 0) throw new Error('parentBudget.reserve: invalid byte count');
    if (this._used + bytes > RECOVERY_PARENT_HEAP_MAX) return false;
    this._used += bytes;
    return true;
  },
  release(bytes: number): void {
    if (!Number.isFinite(bytes) || bytes < 0) throw new Error('parentBudget.release: invalid byte count');
    this._used = Math.max(0, this._used - bytes);
  },
  /** Tests only. */
  _reset(): void {
    this._used = 0;
  },
};

/** The bytes one region reserves from `parentBudget` for its decoded objects and the compose IPC copy. */
export function regionReservationBytes(encodedBytes: number): number {
  return encodedBytes * (HEAP_PER_JSON_BYTE + IPC_COPY_PER_JSON_BYTE);
}
