import path from 'node:path';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: { alias: {
    '@': path.resolve(import.meta.dirname, '.cache/shell/src'),
    '@aliyun/wuying-sdk': path.resolve(import.meta.dirname, '.cache/sdk-compat/wuying-sdk-nodejs/src/index.ts'),
  } },
  test: { include: ['src/**/*.test.ts', 'src/**/*.test.tsx'], environment: 'node' },
});
