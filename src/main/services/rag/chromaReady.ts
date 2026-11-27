import type { ChromaDBService } from './chromadb.js';

/**
 * Wait for ChromaDB to become healthy. ChromaDB initialization is fire-and-forget in server.ts,
 * so startup work may begin before it is ready.
 */
export async function waitForChromaDB(chromadb: Pick<ChromaDBService, 'isHealthy'>, maxRetries = 3, delayMs = 5000): Promise<boolean> {
  for (let i = 0; i < maxRetries; i++) {
    const healthy = await chromadb.isHealthy();
    if (healthy) return true;
    if (i < maxRetries - 1) {
      console.log(`[Chroma] ChromaDB not ready (attempt ${i + 1}/${maxRetries}), retrying in ${delayMs / 1000}s...`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return false;
}
