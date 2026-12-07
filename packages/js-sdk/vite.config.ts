import { defineConfig } from 'vite';
import path from 'path';
import nodePolyfills from 'rollup-plugin-node-polyfills';
import fs from 'fs';
import { sdkBuildInfo } from './scripts/sdk-build-info.mjs';

// 读取 WuyingWebSDK.js 的内容（用于开发模式）
const wuyingWebSDKPath = path.join(__dirname, 'src/internal/integrate/websdk/WuyingWebSDK.js');
const wuyingWebSDKSource = fs.readFileSync(wuyingWebSDKPath, 'utf-8');

export default defineConfig({
  root: 'examples',
  plugins: [
    nodePolyfills(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: '../dist-browser',
    rollupOptions: {
      input: {
        asp: path.resolve(__dirname, 'examples/asp-manager-demo.html'),
      },
      output: {
        // 禁用代码分割，将所有代码打包到一个文件中
        manualChunks: undefined,
        inlineDynamicImports: true,
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      define: {
        global: 'globalThis',
      },
    },
  },
  define: {
    __WUYING_SDK_BUILD__: JSON.stringify(sdkBuildInfo()),
    global: 'globalThis',
    'process.env': {},
    WUYING_WEB_SDK_SOURCE_PLACEHOLDER: JSON.stringify(wuyingWebSDKSource),
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'https://appstream-center.cn-hangzhou.aliyuncs.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
        secure: true,
      },
      // ECD API 代理（Skill 管理）
      '/ecd-api': {
        target: 'https://ecd.cn-shanghai.aliyuncs.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ecd-api/, ''),
        secure: true,
      },
    },
  },
});
