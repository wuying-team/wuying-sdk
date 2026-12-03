import { defineConfig } from 'vitest/config';

// 与默认src单测隔离；文件内还要求WUYING_RUNTIME_LIVE=1才允许真实请求。
export default defineConfig({
  test: { environment: 'node', include: ['tests/runtime-data.live.test.ts', 'tests/runtime-auth.test.ts'], fileParallelism: false },
});
