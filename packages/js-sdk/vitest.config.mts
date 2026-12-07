import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

const hostParallelism = availableParallelism();
const maxWorkers = Math.min(4, hostParallelism);
if (process.env.CI || process.env.AONE_CI_SOURCE || process.env.GITHUB_ACTIONS) {
  console.info(`Vitest workers: cap=${maxWorkers}, hostParallelism=${hostParallelism}`);
}

export default defineConfig({
  test: {
    // Per-directory environments are declared with a `// @vitest-environment <env>`
    // docblock at the top of each test file. The `environmentMatchGlobs` option was
    // removed in vitest 4 and was being silently ignored here.
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // 对齐最小 4 核 Runner 配额，不以容器可见的宿主 CPU 数启动全部 worker。
    // 保留全部用例、隔离、断言与原有超时，只限制并发测试文件数。
    maxWorkers,
    globals: false,
  },
});
