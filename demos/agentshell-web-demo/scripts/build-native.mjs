import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { selectedBackend } from './native-backend-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(path.join(root, 'upstream.lock.json'), 'utf8'));
const run = (command, args, cwd, extra = {}) => {
  const result = spawnSync(command, args, { cwd, maxBuffer: 64 * 1024 * 1024, ...extra });
  if (result.status !== 0) { process.stderr.write(String(result.stdout ?? '').slice(-12000)); process.stderr.write(result.stderr ?? ''); throw new Error(`Native SDK build failed: ${path.basename(command)}`); }
  return result.stdout;
};
function files(directory) { return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]); }
function javaHome() {
  const choices = [process.env.WY_JDK11_HOME, process.env.JAVA_HOME, path.join(os.homedir(), '.cache/wuying-java-build/jdk11/Contents/Home')].filter(Boolean);
  for (const home of choices) if (existsSync(path.join(home, 'bin/javac'))) {
    const result = spawnSync(path.join(home, 'bin/java'), ['-version']);
    if (result.status === 0 && /version "11\./.test(String(result.stderr))) return home;
  }
  throw new Error('Set WY_JDK11_HOME to a JDK 11 installation');
}
async function buildNativeUnlocked(backend) {
  if (!['go', 'java'].includes(backend)) throw new Error('Select --sdk=go|java');
  const baseDirectory=path.join(root,'.cache/native',backend);mkdirSync(baseDirectory,{recursive:true});
  const hash = createHash('sha256').update(lock.nativeSdkCommit);
  for (const file of [fileURLToPath(import.meta.url), path.join(root,'.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/cloud-resources.ts'), ...files(path.join(root, 'native'))].sort()) hash.update(path.relative(root, file)).update(readFileSync(file));
  const fingerprint=hash.digest('hex'),directory=path.join(baseDirectory,'builds',fingerprint),saved=path.join(directory,'build.json');
  const publishLaunch=()=>writeFileSync(path.join(baseDirectory,'launch.json'),readFileSync(path.join(directory,'launch.json')));
  if (existsSync(saved) && JSON.parse(readFileSync(saved, 'utf8')).fingerprint === fingerprint && verifiedCache(directory)) {publishLaunch();console.log(`Reused ${backend} SDK host (${fingerprint.slice(0,12)})`);return;}
  if(existsSync(saved))throw new Error('Native build cache changed; stop its processes and remove this build directory before rebuilding: '+directory);
  mkdirSync(directory,{recursive:true});
  const source = path.join(directory, 'source'); rmSync(source, { recursive: true, force: true }); mkdirSync(source);
  const repository = process.env.WUYING_SDK_SOURCE_REPO || path.resolve(root, '../..');
  const paths = backend === 'go' ? ['wuying-sdk-go'] : ['wuying-sdk-java'];
  const archive = run('git', ['archive', lock.nativeSdkCommit, '--', ...paths], repository);
  run('tar', ['-xf', '-', '-C', source], root, { input: archive });
  // Native additions are authored in this demo, never edits to production worktrees.
  const { prepareNativeSDK } = await import('../native/prepare-sdk.mjs');
  const api = await prepareNativeSDK(backend, source);
  let launch;
  if (backend === 'go') {
    const module = path.join(source, 'wuying-sdk-go'), host = path.join(module, 'cmd/agentshell-demo-host'); mkdirSync(host, { recursive: true });
    copyFileSync(path.join(root, 'native/go/main.go'), path.join(host, 'main.go')); copyFileSync(path.join(root, 'native/go/wire.go'), path.join(host, 'wire.go')); writeFileSync(path.join(host, 'native-api.json'), JSON.stringify(api));
    copyFileSync(path.join(root,'native/go/contract_test.go'),path.join(module,'internal/business/native_contract_test.go'));
    copyFileSync(path.join(root,'native/go/wire_test.go'),path.join(host,'wire_test.go'));
    copyFileSync(path.join(root,'native/go/stream_budget_test.go'),path.join(module,'manager/native_stream_budget_test.go'));
    const command = path.join(directory, process.platform === 'win32' ? 'sdk-host.exe' : 'sdk-host');
    run('go', ['build', '-o', command, './cmd/agentshell-demo-host'], module);
    launch = { command, args: [], cwd: module };
  } else {
    const module = path.join(source, 'wuying-sdk-java'), home = javaHome();
    writeFileSync(path.join(module, '.toolchains.xml'), `<?xml version="1.0"?><toolchains><toolchain><type>jdk</type><provides><version>11</version></provides><configuration><jdkHome>${home.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</jdkHome></configuration></toolchain></toolchains>`);
    const host = path.join(module, 'src/main/java/com/aliyun/wuying/demo'); mkdirSync(host, { recursive: true });
    copyFileSync(path.join(root, 'native/java/NativeHost.java'), path.join(host, 'NativeHost.java'));
    copyFileSync(path.join(root,'native/java/NativeWire.java'),path.join(host,'NativeWire.java'));
    writeFileSync(path.join(module, 'src/main/resources/native-api.json'), JSON.stringify(api));
    run(process.platform === 'win32' ? 'mvnw.cmd' : './mvnw', ['-B', '-ntp', '-t', '.toolchains.xml', '-Dmaven.test.skip=true', 'package'], module, { env: { ...process.env, JAVA_HOME: home } });
    const testDir=path.join(module,'src/test/java/com/aliyun/wuying/sdk/internal/business');mkdirSync(testDir,{recursive:true});copyFileSync(path.join(root,'native/java/NativeContractTest.java'),path.join(testDir,'NativeContractTest.java'));const wireTestDir=path.join(module,'src/test/java/com/aliyun/wuying/demo');mkdirSync(wireTestDir,{recursive:true});copyFileSync(path.join(root,'native/java/NativeWireTest.java'),path.join(wireTestDir,'NativeWireTest.java'));
    copyFileSync(path.join(root,'native/java/NativeRuntimeHeartbeatTest.java'),path.join(testDir,'NativeRuntimeHeartbeatTest.java'));
    const streamTestDir=path.join(module,'src/test/java/com/aliyun/wuying/sdk/manager');mkdirSync(streamTestDir,{recursive:true});copyFileSync(path.join(root,'native/java/NativeStreamBudgetTest.java'),path.join(streamTestDir,'NativeStreamBudgetTest.java'));
    const classpath = readFileSync(path.join(module, 'target/runtime-classpath.txt'), 'utf8').trim();
    launch = { command: path.join(home, 'bin/java'), args: ['-Dfile.encoding=UTF-8', '-cp', path.join(module, 'target/classes') + path.delimiter + classpath, 'com.aliyun.wuying.demo.NativeHost'], cwd: module };
  }
  writeFileSync(path.join(directory, 'launch.json'), JSON.stringify(launch, null, 2) + '\n');
  writeFileSync(saved, JSON.stringify({ backend, sdkCommit: lock.nativeSdkCommit, fingerprint, files:cacheFiles(directory) }, null, 2) + '\n');
  publishLaunch();console.log(`Built ${backend} SDK host from ${lock.nativeSdkCommit.slice(0,12)}`);
}
function cacheFiles(directory) {return Object.fromEntries(files(directory).filter(file=>path.basename(file)!=='build.json'&&(!file.includes('/target/')||file.includes('/target/classes/')||file.endsWith('/target/runtime-classpath.txt'))).sort().map(file=>[path.relative(directory,file),createHash('sha256').update(readFileSync(file)).digest('hex')]));}
function verifiedCache(directory){try{const saved=JSON.parse(readFileSync(path.join(directory,'build.json'),'utf8'));return JSON.stringify(saved.files)===JSON.stringify(cacheFiles(directory));}catch{return false}}
export async function buildNative(backend){if(!['go','java'].includes(backend))throw new Error('Select --sdk=go|java');const lock=path.join(root,'.cache',`native-${backend}.lock`);mkdirSync(path.dirname(lock),{recursive:true});try{mkdirSync(lock)}catch{throw new Error(`Another ${backend} SDK build is active; remove ${lock} only after it exits`)}try{await buildNativeUnlocked(backend)}finally{rmSync(lock,{recursive:true,force:true})}}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildNative(selectedBackend());
