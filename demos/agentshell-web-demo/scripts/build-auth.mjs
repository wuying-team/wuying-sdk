import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
rmSync(path.join(root, 'dist-server/auth-sdk.cjs'), { force: true });
await build({
  absWorkingDir: root,
  entryPoints: ['src/server/password-provider.ts'], outfile: 'dist-server/password-provider.cjs',
  bundle: true, platform: 'node', target: 'node20', format: 'cjs',
  alias: { '@aliyun/wuying-sdk': path.join(root, '.cache/sdk/wuying-sdk-nodejs/src/index.ts') },
  logLevel: 'warning', sourcemap: false,
});
console.log('Built server-only password authentication adapter (no credentials embedded).');
