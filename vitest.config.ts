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
  // Same JSX runtime as tsconfig.renderer.json (`react-jsx`), so jsdom tests can render .tsx components.
  esbuild: { jsx: 'automatic' },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Creates a throwaway temp dir and sets DATA_DIR to it (removed on teardown), so the suite
    // never touches the developer's real ./data (see src/main/utils/dataDir.ts).
    globalSetup: ['./vitest.global-setup.ts'],
    // Each test file gets its own DATA_DIR (and so its own SQLite database) from vitest.setup.ts,
    // so files can run in parallel. 12+ files import the server.ts app singleton; before #262 they
    // shared one database file and failed intermittently with "database is locked".
    setupFiles: ['./vitest.setup.ts'],
    pool: 'forks',
    env: {
      // Explicit, not inherited: the server.ts import-time guards key off NODE_ENV === 'test'.
      NODE_ENV: 'test',
      // Unreachable on purpose: a missed guard can never touch a real ChromaDB index.
      CHROMADB_URL: 'http://127.0.0.1:9',
      RATE_LIMIT_MAX: '10000',
      RATE_LIMIT_WRITE_MAX: '10000',
      RATE_LIMIT_READ_MAX: '10000',
      RATE_LIMIT_LLM_MAX: '10000'
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/main/services/rag/**', '**/__fixtures__/**']
    }
  }
});
