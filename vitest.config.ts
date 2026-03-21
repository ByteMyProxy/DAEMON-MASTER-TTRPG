import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer'),
      '@shared': resolve(__dirname, 'src/shared'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Run test files sequentially to prevent SQLite contention across files
    // that share the app singleton. RAGSearchService.search() now has an async
    // HyDE await before Promise.all, which adds an extra yield point that
    // changes concurrency interleaving and triggers intermittent SQLITE_BUSY.
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    env: {
      RATE_LIMIT_MAX: '10000',
      RATE_LIMIT_WRITE_MAX: '10000',
      RATE_LIMIT_READ_MAX: '10000',
      RATE_LIMIT_LLM_MAX: '10000'
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/main/services/rag/**']
    }
  }
});
