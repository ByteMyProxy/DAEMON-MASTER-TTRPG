import { ChromaClient, Collection, EmbeddingFunction } from 'chromadb';
import { ValidationError } from '../../../shared/errors.js';

const COLLECTION_NAME_REGEX = /^[a-zA-Z0-9_-]{1,63}$/;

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
        body: JSON.stringify({ inputs: texts, truncate: true }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`TEI /embed HTTP ${res.status}: ${errText.slice(0, 200)}`);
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
      const body = JSON.parse(text) as number[][];
      if (!Array.isArray(body) || body.length !== texts.length) {
        throw new Error('TEI /embed returned unexpected response shape');
      }
      return body;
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

  async addDocuments(
    collectionName: string,
    documents: string[],
    metadatas: Record<string, string>[],
    ids: string[],
    embeddings?: number[][]
  ): Promise<void> {
    const collection = await this.getOrCreateCollection(collectionName);
    if (embeddings) {
      // Pre-computed embeddings: pass both documents (stored clean) and embeddings (indexed)
      await collection.add({ ids, embeddings, documents, metadatas });
    } else {
      // Let collection's embeddingFunction generate embeddings from documents
      await collection.add({ ids, documents, metadatas });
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
    if (embeddings) {
      await collection.upsert({ ids, embeddings, documents, metadatas });
    } else {
      await collection.upsert({ ids, documents, metadatas });
    }
  }

  async deleteWhere(
    collectionName: string,
    where: Record<string, string>
  ): Promise<void> {
    // SEC: Reject empty-string values and enforce max length to prevent
    // malformed ChromaDB filters from matching unintended documents.
    for (const [key, value] of Object.entries(where)) {
      if (value === '' || value.length > 100) {
        throw new Error(`Invalid deleteWhere filter: key "${key}" has empty or oversized value`);
      }
    }
    const collection = await this.getOrCreateCollection(collectionName);
    // ChromaDB v2 requires $and for multi-field filters; single fields use direct equality
    const entries = Object.entries(where);
    const chromaWhere = entries.length === 1
      ? { [entries[0][0]]: { $eq: entries[0][1] } }
      : { $and: entries.map(([k, v]) => ({ [k]: { $eq: v } })) };
    await collection.delete({ where: chromaWhere as never });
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
