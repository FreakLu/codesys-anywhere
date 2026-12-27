import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@codesys-anywhere/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      '@codesys-anywhere/agent-tools': path.resolve(__dirname, 'packages/agent-tools/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    environment: 'node',
  },
});
