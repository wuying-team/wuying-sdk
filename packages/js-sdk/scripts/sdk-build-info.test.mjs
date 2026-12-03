import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, basename } from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import { sdkBuildInfo } from './sdk-build-info.mjs';

const sdkDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const revision = 'a'.repeat(40);
// monorepo 布局：<仓库根>/packages/js-sdk。
const repoRoot = dirname(dirname(sdkDir));
// 只模拟本地 Git 输出，不创建仓库、不联网，不读取真实远端凭据。
function fakeGit({ root = repoRoot, origin = 'git@example.test:team/wuying-sdk.git', dirty = '', head = revision } = {}) {
  return (command, args, options) => {
    assert.equal(command, 'git'); assert.equal(resolve(options.cwd), sdkDir);
    if (args.join(' ') === 'rev-parse --show-toplevel') return root;
    if (args.join(' ') === 'config --get remote.origin.url') return origin;
    if (args.join(' ') === 'rev-parse HEAD') return head;
    assert.deepEqual(args, ['status', '--porcelain', '--untracked-files=normal', '--', '.']);
    return dirty;
  };
}
test('SDK monorepo and standalone package use their own commit', () => {
  assert.equal(sdkBuildInfo(fakeGit()), revision);
  assert.equal(sdkBuildInfo(fakeGit({ root: dirname(sdkDir) })), revision);
  assert.equal(sdkBuildInfo(fakeGit({ root: sdkDir, origin: 'https://example.test/team/wuying-sdk-nodejs.git' })), revision);
});
test('untracked SDK source marks a dirty build', () => {
  assert.equal(sdkBuildInfo(fakeGit({ dirty: '?? src/new-feature.ts' })), revision + '-dirty');
});
test('SDK copied into a host application never reports the host commit', () => {
  assert.equal(sdkBuildInfo(fakeGit({ origin: 'git@example.test:team/customer-app.git' })), 'unknown');
});
test('nested installed package, missing Git and malformed commit are unknown', () => {
  assert.equal(sdkBuildInfo(fakeGit({ root: dirname(repoRoot) })), 'unknown');
  assert.equal(sdkBuildInfo(() => { throw Error('no Git'); }), 'unknown');
  assert.equal(sdkBuildInfo(fakeGit({ head: 'not-a-git-hash' })), 'unknown');
});
test('actual tsup config loading preserves the same build identity before, during and after its temporary file',async t=>{
  // Resolve bundle-require through its owner tsup, including non-hoisted installs.
  const require=createRequire(import.meta.url),{bundleRequire}=createRequire(require.resolve('tsup/package.json'))('bundle-require');
  const before=sdkBuildInfo(),observed=[];
  for(const config of ['tsup.config.ts','tsup.node.config.ts'])await bundleRequire({filepath:resolve(sdkDir,config),require:async url=>{
    const file=fileURLToPath(url);assert(existsSync(file));
    assert.match(basename(file),/^tsup\.(?:node\.)?config\.bundled_[^/]+\.mjs$/);
    execFileSync('git',['check-ignore','--quiet','--',file],{cwd:sdkDir});
    const during=sdkBuildInfo(),loaded=await import(url),configs=Array.isArray(loaded.default)?loaded.default:[loaded.default];
    assert.equal(during,before);for(const value of configs)assert.equal(JSON.parse(value.define.__WUYING_SDK_BUILD__),before);
    observed.push({file,before,during});return loaded;
  }});
  for(const value of observed){assert(!existsSync(value.file));t.diagnostic(JSON.stringify({config:basename(value.file),before:value.before,during:value.during,after:sdkBuildInfo(),temporaryFileRemoved:true}));}
  assert.equal(sdkBuildInfo(),before);
});
test('tool config ignore rules preserve arbitrary untracked SDK source detection',()=>{
  const root=mkdtempSync(resolve(tmpdir(),'sdk-build-ignore-'));
  try{
    execFileSync('git',['init','--quiet',root]);
    writeFileSync(resolve(root,'.gitignore'),readFileSync(resolve(sdkDir,'.gitignore')));
    for(const name of ['tsup.config.bundled_contract.mjs','tsup.node.config.bundled_contract.mjs']){
      writeFileSync(resolve(root,name),'export default {};');execFileSync('git',['check-ignore','--quiet','--',name],{cwd:root});
    }
    mkdirSync(resolve(root,'src'));writeFileSync(resolve(root,'src/untracked-feature.ts'),'export {};');
    const status=execFileSync('git',['status','--porcelain','--untracked-files=all'],{cwd:root,encoding:'utf8'});
    assert(status.includes('src/untracked-feature.ts'));assert(!status.includes('bundled_contract'));
  }finally{rmSync(root,{recursive:true,force:true});}
});
