import { ChromaClient, Collection } from 'chromadb';
import path from 'path';
import { ValidationError } from '../../../shared/errors.js';

// I-3: ChromaDB collection name constraints
const COLLECTION_NAME_REGEX = /^[a-zA-Z0-9_-]{1,63}$/;

export class ChromaDBService {
  private client: ChromaClient;
  private collections: Map<string, Collection> = new Map();

  constructor(persistPath: string = './vector-db') {
    this.client = new ChromaClient({
      path: path.resolve(persistPath)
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
      metadata: { 'hnsw:space': 'cosine' }
    });

    this.collections.set(name, collection);
    return collection;
  }

  async addDocuments(
    collectionName: string,
    documents: string[],
    metadatas: Record<string, string>[],
    ids: string[]
  ): Promise<void> {
    const collection = await this.getOrCreateCollection(collectionName);
    await collection.add({
      documents,
      metadatas,
      ids
    });
  }

  async query(
    collectionName: string,
    queryText: string,
    nResults: number = 5
  ): Promise<unknown> {
    const clampedResults = Math.min(Math.max(1, nResults), 100);
    const collection = await this.getOrCreateCollection(collectionName);
    return await collection.query({
      queryTexts: [queryText],
      nResults: clampedResults
    });
  }

  async reset(): Promise<void> {
    await this.client.reset();
    this.collections.clear();
  }
}
