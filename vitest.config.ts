import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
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
