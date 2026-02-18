import { ChromaClient, Collection, TransformersEmbeddingFunction } from 'chromadb';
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
  private embeddingFunction: TransformersEmbeddingFunction;

  constructor(serverUrl: string = 'http://localhost:8000') {
    try {
      new URL(serverUrl);
    } catch {
      throw new ValidationError('ChromaDB server URL must be a valid URL');
    }

    // Revision pinned for supply-chain integrity (hash verified via HuggingFace API)
    this.embeddingFunction = new TransformersEmbeddingFunction({
      model: 'mixedbread-ai/mxbai-embed-large-v1',
      revision: 'b33106f585b9ce46904ad7443a3b52b7a63e231c',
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
