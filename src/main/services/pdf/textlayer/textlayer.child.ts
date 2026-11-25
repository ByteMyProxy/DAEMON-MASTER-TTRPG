// #273 P2: the text-layer child entry (plan Phase 2; appendix §E). Spawned by `runTextLayer` through `runIsolated`;
// `childMain` writes 1000 to /proc/self/oom_score_adj, exits without an IPC channel, answers the one request and
// exits on disconnect. mupdf is loaded here only, never in the backend process.
import { childMain } from '../../../utils/isolatedChild.js';
import type { TextlayerRequest } from '../../recovery/types.js';
import { extractChunk, type TextlayerResult } from './extract.js';

childMain<TextlayerRequest, TextlayerResult>((request) => extractChunk(request));
