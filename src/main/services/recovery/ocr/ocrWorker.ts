// #335 (plan .omc/02_plans/resolved/issue-335.md Phase 1): the tesseract.js `workerPath`, run as a worker thread
// inside the OCR child. It replaces `fetch` with a stub that rejects before the tesseract worker script binds it
// (`global.fetch || require('node-fetch')` at load), so the engine can never reach the network: the traineddata is
// read from the local `langPath` only. Every call of the stub is announced on `OCR_OFFLINE_CHANNEL` (a
// `BroadcastChannel`, same process) so tests can prove it was never called.
//
// Self-contained on purpose (no relative import): it must load as `.ts` under tsx or Node's type stripping, and as
// `.js` from dist.
import { createRequire } from 'module';
import { BroadcastChannel } from 'worker_threads';

const channel = new BroadcastChannel('dm-ocr-offline-fetch');
channel.unref();

globalThis.fetch = (() => {
  channel.postMessage('fetch');
  return Promise.reject(new Error('OCR is offline'));
}) as typeof fetch;

createRequire(import.meta.url)('tesseract.js/src/worker-script/node/index.js');
