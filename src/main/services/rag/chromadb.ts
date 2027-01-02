import { ChromaClient, ChromaClientError, ChromaNotFoundError, Collection, EmbeddingFunction } from 'chromadb';
import { ValidationError } from '../../../shared/errors.js';
import { wellFormed } from '../../../shared/utils/wellFormed.js';

const COLLECTION_NAME_REGEX = /^[a-zA-Z0-9_-]{1,63}$/;
/** #273: page size of `countByDocumentId` (plan P4). */
const COUNT_PAGE_LIMIT = 10_000;
/** #273: largest page `listDocumentIds` accepts (plan P4). */
export const LIST_DOCUMENT_IDS_MAX_LIMIT = 1000;

/** SEC: a filter value is non-empty and at most 100 chars, so a malformed filter never matches unintended vectors. */
function toChromaWhere(where: Record<string, string>, label: string): Record<string, unknown> {
  const entries = Object.entries(where);
  if (entries.length === 0) throw new Error(`Invalid ${label} filter: empty`);
  for (const [key, value] of entries) {
    if (typeof value !== 'string' || value === '' || value.length > 100) {
      throw new Error(`Invalid ${label} filter: key "${key}" has empty or oversized value`);
    }
  }
  // ChromaDB v2 requires $and for multi-field filters; single fields use direct equality
  return entries.length === 1
    ? { [entries[0][0]]: { $eq: entries[0][1] } }
    : { $and: entries.map(([k, v]) => ({ [k]: { $eq: v } })) };
}

/** #460: one half character anywhere would make ChromaDB refuse the whole batch. */
function wellFormedRecords(ids: string[], documents: string[], metadatas: Record<string, string>[]): { ids: string[]; documents: string[]; metadatas: Record<string, string>[] } {
  return {
    ids: ids.map(wellFormed),
    documents: documents.map(wellFormed),
    metadatas: metadatas.map((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'string' ? wellFormed(v) : v]))),
  };
}

export interface ChromaQueryResult {
  ids: string[][];
  documents: (string | null)[][];
  metadatas: (Record<string, string> | null)[][];
  distances: number[][] | null;
}

// TEI embed endpoint wrapping ChromaDB's EmbeddingFunction interface.
// Used as the collection's fallback embedding function (ChromaDB design intent)
// and as the implementation backing generateEmbeddings() — single source of truth.
class TEIEmbeddingFunction implements EmbeddingFunction {
  readonly name = 'tei-embed';

  constructor(private url: string, private timeoutMs: number) {}

  // chromadb 3.x serializes the collection's embedding function as type "known"
  // (name + getConfig()) only when the class has a static buildFromConfig;
  // without it the stored config silently degrades to type "legacy".
  static buildFromConfig(config: Record<string, unknown>): TEIEmbeddingFunction {
    return new TEIEmbeddingFunction(String(config.url), Number(config.timeoutMs));
  }

  getConfig(): Record<string, unknown> {
    return { url: this.url, timeoutMs: this.timeoutMs };
  }

  async generate(texts: string[]): Promise<number[][]> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.url}/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inputs: texts.map(wellFormed), truncate: true }), // #460
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) {
        // As RerankService (#350, A09): fixed text plus the status only; the body is never read (released unread).
        res.body?.cancel().catch(() => {});
        throw new Error(`TEI /embed HTTP ${res.status}`);
      }
      // SEC: streaming size guard before JSON.parse — rejects oversized responses
      // without buffering the full body into memory first (defense-in-depth against
      // a malicious/misbehaving TEI sidecar on the internal network).
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.length > 1_048_576) {
          reader.cancel().catch(() => {});
          throw new Error('TEI /embed response too large');
        }
      }
      text += decoder.decode(); // flush remaining bytes
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        // Node's SyntaxError message quotes the body: fixed text only.
        throw new Error('TEI /embed returned invalid JSON');
      }
      // One vector per input, all the same non-zero length, finite numbers only.
      const dim = Array.isArray(body) && Array.isArray(body[0]) ? body[0].length : 0;
      if (!Array.isArray(body) || body.length !== texts.length || !body.every(v => Array.isArray(v) && dim > 0
        && v.length === dim && v.every(x => typeof x === 'number' && Number.isFinite(x)))) {
        throw new Error('TEI /embed returned unexpected response shape');
      }
      return body as number[][];
    } catch (err) {
      clearTimeout(timeout);
      throw err;
    }
  }
}

export class ChromaDBService {
  private client: ChromaClient;
  private collections: Map<string, Collection> = new Map();
  private embeddingFunction: TEIEmbeddingFunction;
  private embeddingTimeoutMs: number;

  constructor(serverUrl: string = 'http://localhost:8000') {
    let parsedServerUrl: URL;
    try {
      parsedServerUrl = new URL(serverUrl);
    } catch {
      throw new ValidationError('ChromaDB server URL must be a valid URL');
    }

    const teiEmbedUrl = process.env.TEI_EMBED_URL ?? 'http://localhost:8080';
    try {
      const parsed = new URL(teiEmbedUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
    } catch {
      throw new ValidationError('TEI_EMBED_URL must be a valid HTTP(S) URL');
    }

    const rawEmbedTimeout = parseInt(process.env.TEI_EMBED_TIMEOUT_MS || '', 10);
    this.embeddingTimeoutMs = (rawEmbedTimeout && rawEmbedTimeout >= 1_000) ? rawEmbedTimeout : 120_000;

    this.embeddingFunction = new TEIEmbeddingFunction(teiEmbedUrl, this.embeddingTimeoutMs);

    // chromadb 3.x: `path` is deprecated (and maps a port-less URL to port 0), and the
    // deprecated `auth` option drops AUTHORIZATION tokens — pass host/port/ssl and the
    // bearer token header explicitly instead.
    const ssl = parsedServerUrl.protocol === 'https:';
    this.client = new ChromaClient({
      host: parsedServerUrl.hostname,
      port: parsedServerUrl.port ? Number(parsedServerUrl.port) : (ssl ? 443 : 80),
      ssl,
      ...(process.env.CHROMADB_TOKEN && {
        headers: { Authorization: `Bearer ${process.env.CHROMADB_TOKEN}` },
      })
    });
  }

  async initialize(): Promise<void> {
    await this.client.heartbeat();
    // TEI loads model at container startup — no pull needed
  }

  private validateCollectionName(name: string): void {
    if (!COLLECTION_NAME_REGEX.test(name)) {
      throw new ValidationError('Invalid collection name: must be 1-63 alphanumeric, underscore, or hyphen characters');
    }
  }

  async getOrCreateCollection(name: string): Promise<Collection> {
    this.validateCollectionName(name);
    if (this.collections.has(name)) {
      return this.collections.get(name)!;
    }

    const collection = await this.client.getOrCreateCollection({
      name,
      metadata: { 'hnsw:space': 'cosine' },
      embeddingFunction: this.embeddingFunction,
    });

    this.collections.set(name, collection);
    return collection;
  }

  /**
   * #273 (R2): the collection if it exists, else `null`. Never creates one (unlike `getOrCreateCollection`).
   * A missing collection is a 404 (`ChromaNotFoundError`); any other failure is thrown.
   */
  private async getExistingCollection(name: string): Promise<Collection | null> {
    this.validateCollectionName(name);
    const cached = this.collections.get(name);
    if (cached) return cached;
    try {
      const collection = await this.client.getCollection({ name, embeddingFunction: this.embeddingFunction });
      this.collections.set(name, collection);
      return collection;
    } catch (err) {
      if (err instanceof ChromaNotFoundError) return null;
      if (err instanceof ChromaClientError && /does not exist/i.test(err.message)) return null;
      throw err;
    }
  }

  async addDocuments(
    collectionName: string,
    documents: string[],
    metadatas: Record<string, string>[],
    ids: string[],
    embeddings?: number[][]
  ): Promise<void> {
    const collection = await this.getOrCreateCollection(collectionName);
    const records = wellFormedRecords(ids, documents, metadatas);
    if (embeddings) {
      // Pre-computed embeddings: pass both documents (stored clean) and embeddings (indexed)
      await collection.add({ embeddings, ...records });
    } else {
      // Let collection's embeddingFunction generate embeddings from documents
      await collection.add(records);
    }
  }

  async upsertDocuments(
    collectionName: string,
    documents: string[],
    metadatas: Record<string, string>[],
    ids: string[],
    embeddings?: number[][]
  ): Promise<void> {
    const collection = await this.getOrCreateCollection(collectionName);
    const records = wellFormedRecords(ids, documents, metadatas);
    if (embeddings) {
      await collection.upsert({ embeddings, ...records });
    } else {
      await collection.upsert(records);
    }
  }

  async deleteWhere(
    collectionName: string,
    where: Record<string, string>
  ): Promise<void> {
    // SEC: Reject empty-string values and enforce max length to prevent
    // malformed ChromaDB filters from matching unintended documents.
    const chromaWhere = toChromaWhere(where, 'deleteWhere');
    const collection = await this.getOrCreateCollection(collectionName);
    await collection.delete({ where: chromaWhere as never });
  }

  /**
   * #273 (R2): `deleteWhere` without creating a missing collection. The filter is validated first (same rule);
   * a missing collection is a no-op. Failures are thrown.
   */
  async deleteWhereIfExists(collectionName: string, where: Record<string, string>): Promise<void> {
    const chromaWhere = toChromaWhere(where, 'deleteWhereIfExists');
    const collection = await this.getExistingCollection(collectionName);
    if (!collection) return;
    await collection.delete({ where: chromaWhere as never });
  }

  /**
   * #273 (R3): number of vectors whose metadata `document_id` equals `documentId`, paged with limit 10000.
   * A missing collection counts 0 and is not created.
   */
  async countByDocumentId(collectionName: string, documentId: string): Promise<number> {
    const where = toChromaWhere({ document_id: documentId }, 'countByDocumentId');
    const collection = await this.getExistingCollection(collectionName);
    if (!collection) return 0;
    let total = 0;
    for (let offset = 0; ; offset += COUNT_PAGE_LIMIT) {
      const page = await collection.get({ where: where as never, include: [], limit: COUNT_PAGE_LIMIT, offset });
      total += page.ids.length;
      if (page.ids.length < COUNT_PAGE_LIMIT) return total;
    }
  }

  /**
   * #273 (orphan sweep): one page of the collection's records, as the distinct `document_id`s it holds and whether
   * more records follow. `limit` is clamped to 1..1000. A missing collection gives `{ documentIds: [], hasMore: false }`
   * and is not created.
   */
  async listDocumentIds(
    collectionName: string,
    opts: { offset: number; limit: number }
  ): Promise<{ documentIds: string[]; hasMore: boolean }> {
    const limit = Math.min(Math.max(1, Math.floor(opts.limit) || 1), LIST_DOCUMENT_IDS_MAX_LIMIT);
    const offset = Math.max(0, Math.floor(opts.offset) || 0);
    const collection = await this.getExistingCollection(collectionName);
    if (!collection) return { documentIds: [], hasMore: false };
    const page = await collection.get({ include: ['metadatas'] as never, limit, offset });
    const ids = new Set<string>();
    for (const meta of page.metadatas ?? []) {
      const id = (meta as Record<string, unknown> | null)?.document_id;
      if (typeof id === 'string' && id !== '') ids.add(id);
    }
    return { documentIds: [...ids], hasMore: page.ids.length === limit };
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    return this.embeddingFunction.generate(texts);
  }

  async query(
    collectionName: string,
    queryText: string,
    nResults: number = 5,
    where?: Record<string, string>
  ): Promise<ChromaQueryResult> {
    const clampedResults = Math.min(Math.max(1, nResults), 20);
    const collection = await this.getOrCreateCollection(collectionName);

    // Pre-compute the query embedding via our truncation-safe path (truncate:true)
    // rather than passing queryTexts and relying on the collection's embeddingFunction,
    // which does not use truncate:true and would fail on long query strings.
    const queryEmbeddings = await this.generateEmbeddings([queryText]);

    const result = await collection.query({
      queryEmbeddings,
      nResults: clampedResults,
      ...(where ? { where } : {})
    });
    return result as unknown as ChromaQueryResult;
  }

  async deleteDocuments(
    collectionName: string,
    ids: string[]
  ): Promise<void> {
    const collection = await this.getOrCreateCollection(collectionName);
    await collection.delete({ ids });
  }

  async deleteCollection(collectionName: string): Promise<void> {
    this.validateCollectionName(collectionName);
    await this.client.deleteCollection({ name: collectionName });
    this.collections.delete(collectionName);
  }

  async countDocuments(collectionName: string): Promise<number> {
    const collection = await this.getOrCreateCollection(collectionName);
    return await collection.count();
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.client.heartbeat();
      return true;
    } catch {
      return false;
    }
  }

  async reset(): Promise<void> {
    const allowedEnvs = ['test', 'development'];
    if (!allowedEnvs.includes(process.env.NODE_ENV || '')) {
      throw new Error('reset() is only allowed in test/development environments');
    }
    await this.client.reset();
    this.collections.clear();
  }
}
