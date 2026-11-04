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
    // Creates a throwaway temp dir and sets DATA_DIR to it (removed on teardown), so the suite
    // never touches the developer's real ./data (see src/main/utils/dataDir.ts).
    globalSetup: ['./vitest.global-setup.ts'],
    // Run test files sequentially to prevent SQLite contention across files
    // that share the app singleton (11 test files open <DATA_DIR>/database.sqlite).
    // Vitest 4 removed `poolOptions` (the old `forks.singleFork` setting here was silently
    // ignored, so files ran in parallel and intermittently failed with "database is locked").
    // `fileParallelism: false` is the supported way to run files one at a time.
    // Per-file temp DB so files can run in parallel again is tracked in #262.
    pool: 'forks',
    fileParallelism: false,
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
