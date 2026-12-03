// Build a root-only distribution without retired native IM libraries or demos.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const release = path.join(root, 'dist-release/wuying-sdk-release');
execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });
fs.rmSync(release, { recursive: true, force: true });
const copy = (from, to) => { const target = path.join(release, to); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(root, from), target); };
for (const ext of ['js', 'js.map', 'mjs', 'mjs.map', 'd.ts', 'd.mts']) copy(`dist/index.${ext}`, `sdk/nodejs/wuying-sdk.${ext}`);
for (const ext of ['mjs', 'mjs.map']) copy(`dist-browser/index.${ext}`, `sdk/browser/wuying-sdk.${ext}`);
for (const file of ['asp-manager-demo.html', 'streaming-only-demo.html']) {
  const target = path.join(release, 'demos', file); fs.mkdirSync(path.dirname(target), {recursive:true});
  fs.writeFileSync(target, fs.readFileSync(path.join(root, 'examples', file), 'utf8').replaceAll('../dist-browser/index.mjs', './wuying-sdk.mjs'));
}
copy('dist-browser/index.mjs', 'demos/wuying-sdk.mjs');
for (const file of ['SDK-目录与导出.md', 'JS-OpenIM退役与迁移.md', 'JS-新版交互接入.md']) copy('docs/' + file, 'docs/' + file);
copy('examples/conversation-workflow.mts', 'examples/conversation-workflow.mts');
fs.writeFileSync(path.join(release, 'README.md'), '# Wuying JS SDK\n\nOnly the root Client is public. Native OpenIM and its Session/Legacy APIs have been retired. See docs/JS-新版交互接入.md and docs/JS-OpenIM退役与迁移.md. The TypeScript workflow example imports types from the installed @wuying-team/wuying-sdk root package.\n\nSDK outputs are under sdk/nodejs and sdk/browser. ASP demos use the local wuying-sdk.mjs. No production credentials are packaged.\n');
console.log('Built distribution:', release);
