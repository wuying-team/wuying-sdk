import path from 'node:path';
import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginTailwindcss } from '@rsbuild/plugin-tailwindcss';
import { TanStackRouterRspack } from '@tanstack/router-plugin/rspack';
// @ts-expect-error The reviewed Node HTTP transport is not a browser module.
import { createPreviewResourceService } from './scripts/preview-resource-service.mjs';

const root = import.meta.dirname;
const shell = path.resolve(root, '.cache/shell');
const source = path.join(shell, 'src');
const local = (file: string) => path.resolve(root, 'src', file);
const aliases: Record<string, string> = {
  '@aliyun/wuying-sdk$': path.resolve(root, '.cache/sdk-compat/wuying-sdk-nodejs/src/index.ts'),
  '@agenticcomputer/product-brand$': path.join(shell, 'packages/product-brand/index.mjs'),
  '@agenticcomputer/installer-status$': path.join(shell, 'packages/installer-status/index.mjs'),
  '@agenticcomputer/installer-status/checkpoint$': path.join(shell, 'packages/installer-status/checkpoint.mjs'),
  '@agenticcomputer/plugin-agent-contract$': path.join(shell, 'packages/plugin-agent-contract/src/index.ts'),
  '@agenticcomputer/suite-contracts$': path.join(shell, 'packages/suite-contracts/src/index.ts'),
};
for (const [module, file] of Object.entries({
  'api/core': 'core', 'api/event': 'event', 'api/window': 'window', 'api/webviewWindow': 'webview-window',
  'api/path': 'path', 'api/app': 'app', 'plugin-os': 'os', 'plugin-dialog': 'dialog',
  'plugin-fs': 'fs', 'plugin-store': 'store',
})) aliases[`@tauri-apps/${module}$`] = local(`platform/${file}.ts`);
// Specific facade aliases must win before the generic source prefix.
aliases['@'] = source;

export default defineConfig({
  plugins: [pluginReact(), pluginTailwindcss()],
  source: { entry: { index: local('bootstrap.ts') }, define: {
    'import.meta.env.VITE_AGENT_SHELL_E2E': JSON.stringify(''),
    'import.meta.env.VITE_ISLAND_LEGACY_TOMBSTONE': JSON.stringify('1'),
  } },
  resolve: { alias: aliases, aliasStrategy: 'prefer-alias' },
  html: { template: path.join(shell, 'index.html'), title: 'AgentShell · Web Demo' },
  output: { distPath: { root: path.join(root, 'dist') }, copy: [
    { from: path.join(shell, 'public'), to: '.' },
    { from: path.resolve(root, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts'), to: 'excalidraw-assets/fonts' },
  ] },
  server: { host: '127.0.0.1', port: 3016, strictPort: true, publicDir: { name: path.join(shell, 'public') }, setup: ({ server }) => {
    const previews = createPreviewResourceService({ port: 3016 });
    server.middlewares.use((request, response, next) => {
      void previews(request, response).then((handled: boolean) => { if (!handled) next(); }).catch(() => { response.writeHead(500, { 'Cache-Control': 'no-store' }); response.end(); });
    });
  } },
  dev: { lazyCompilation: false },
  tools: { rspack: config => {
    config.plugins ??= [];
    config.plugins.push(TanStackRouterRspack({
      target: 'react',
      autoCodeSplitting: true,
      routesDirectory: path.join(source, 'routes'),
      generatedRouteTree: path.join(source, 'routeTree.gen.ts'),
      routeFileIgnorePattern: '\\.test\\.(ts|tsx)$',
    }));
    config.module ??= {};
    config.module.rules ??= [];
    config.module.rules.unshift({ resourceQuery: /url/, type: 'asset/resource' });
    config.module.rules.push({ resourceQuery: /raw/, type: 'asset/source' });
    config.resolve ??= {};
    config.resolve.fallback = { ...config.resolve.fallback, crypto: false, fs: false, path: false };
    config.watchOptions = { ignored: ['**/src-tauri/**', '**/dist/**', '**/evidence/**'] };
    return config;
  } },
});
