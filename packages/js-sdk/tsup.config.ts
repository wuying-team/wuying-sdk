import { defineConfig } from 'tsup';
import { sdkBuildInfo } from './scripts/sdk-build-info.mjs';

const sdkDefines = { __WUYING_SDK_BUILD__: JSON.stringify(sdkBuildInfo()) };

export default defineConfig([
  // Node.js 构建配置
  {
    entry: ['src/index.ts'],
    define: sdkDefines,
    format: ['cjs', 'esm'],
    dts: { compilerOptions: { stripInternal: true } },
    clean: true,
    sourcemap: true,
    target: 'node18',
    treeshake: true,
    minify: true,
    splitting: false,
    outDir: 'dist',
    external: [],
    // 旧同步 crypto/fs 调用在 Node ESM 中也需要 require；仅注入 Node ESM，浏览器不受影响。
    banner: ({ format }) => format === 'esm' ? {
      js: "import { createRequire as __sdkCreateRequire } from 'node:module'; const require = __sdkCreateRequire(import.meta.url);",
    } : undefined,
  },
  // 浏览器构建配置（ESM 模块，用于 Demo 和浏览器集成）
  {
    entry: ['src/index.ts'],
    define: sdkDefines,
    format: ['esm'],
    dts: false,
    clean: true,
    sourcemap: true,
    target: 'es2020',
    treeshake: true,
    minify: true,
    splitting: false,
    outDir: 'dist-browser',
    external: [],
  },
]);
