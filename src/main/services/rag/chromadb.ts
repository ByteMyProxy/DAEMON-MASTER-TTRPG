import { ChromaClient, Collection, OllamaEmbeddingFunction } from 'chromadb';
import { ValidationError } from '../../../shared/errors.js';

const COLLECTION_NAME_REGEX = /^[a-zA-Z0-9_-]{1,63}$/;

export interface ChromaQueryResult {
  ids: string[][];
  documents: (string | null)[][];
  metadatas: (Record<string, string> | null)[][];
  distances: number[][] | null;
}

export class ChromaDBService {
  private client: ChromaClient;
  private collections: Map<string, Collection> = new Map();
  private embeddingFunction: OllamaEmbeddingFunction;
  private ollamaUrl: string;
  private pullTimeoutMs: number;
  private modelPullPromise: Promise<void> | null = null;

  constructor(serverUrl: string = 'http://localhost:8000') {
    try {
      new URL(serverUrl);
    } catch {
      throw new ValidationError('ChromaDB server URL must be a valid URL');
    }

    this.ollamaUrl = process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
    try {
      const parsed = new URL(this.ollamaUrl);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol');
    } catch {
      throw new ValidationError('OLLAMA_BASE_URL must be a valid HTTP(S) URL');
    }

    const rawTimeout = parseInt(process.env.OLLAMA_PULL_TIMEOUT_MS || '', 10);
    this.pullTimeoutMs = (rawTimeout && rawTimeout >= 30_000) ? rawTimeout : 900_000;

    this.embeddingFunction = new OllamaEmbeddingFunction({
      url: this.ollamaUrl,
      model: 'mxbai-embed-large',
    });

    this.client = new ChromaClient({
      path: serverUrl,
      ...(process.env.CHROMADB_TOKEN && {
        auth: {
          provider: 'token' as const,
          credentials: process.env.CHROMADB_TOKEN,
          tokenHeaderType: 'AUTHORIZATION' as const,
        }
      })
    });
  }

  async initialize(): Promise<void> {
    await this.client.heartbeat();
    // Fire model pull in background — does not block server startup or health check
    this.ensureOllamaModel().catch(err =>
      console.warn('[ChromaDB] Background Ollama model pull failed:',
        err instanceof Error ? err.message : String(err))
    );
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

  private async ensureOllamaModel(): Promise<void> {
    if (this.modelPullPromise) return this.modelPullPromise;
    this.modelPullPromise = this._pullIfNeeded().catch(err => {
      this.modelPullPromise = null; // allow retry on next call
      throw err;
    });
    return this.modelPullPromise;
  }

  private async _pullIfNeeded(): Promise<void> {
    // Check if model is already available
    let modelExists = false;
    try {
      const tagsRes = await fetch(`${this.ollamaUrl}/api/tags`);
      if (tagsRes.ok) {
        const text = await tagsRes.text();
        if (text.length > 1_048_576) throw new Error('Ollama /api/tags response too large');
        const body = JSON.parse(text) as { models?: unknown[] };
        const models = Array.isArray(body?.models) ? body.models : [];
        modelExists = (models as { name?: string }[]).some(
          m => typeof m.name === 'string' && m.name.split(':')[0] === 'mxbai-embed-large'
        );
      }
    } catch {
      // Ollama may not be reachable yet (cold start) — proceed to pull attempt
    }

    if (modelExists) {
      console.log('[ChromaDB] Ollama model mxbai-embed-large already available');
      return;
    }

    console.log('[ChromaDB] Pulling Ollama model mxbai-embed-large...');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.pullTimeoutMs);
    try {
      const res = await fetch(`${this.ollamaUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'mxbai-embed-large', stream: false }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`Ollama pull failed with HTTP ${res.status}`);
      console.log('[ChromaDB] Ollama model mxbai-embed-large ready');
    } catch (err) {
      clearTimeout(timeout);
      throw err;
    }
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    await this.ensureOllamaModel();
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
    const result = await collection.query({
      queryTexts: [queryText],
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
