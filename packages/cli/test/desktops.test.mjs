import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, access, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { main } from '../src/main.mjs';
import { Profile, validateCredentials } from '../src/profile.mjs';

const keys = { accessKeyID: 'fixture-ak', accessKeySecret: 'fixture-sk' };
const target = { regionId: 'cn-hangzhou', desktopIds: ['a'] };
async function invoke(args, { env = {}, input = '', directory, dependencies } = {}) {
  directory ||= await mkdtemp(join(tmpdir(), 'wuying-cli-desktops-'));
  let out = '', err = '';
  const code = await main([...args, '--data-dir', directory], {
    env, stdin: Readable.from([input]), stdout: { write(s) { out += s; } }, stderr: { write(s) { err += s; } },
  }, dependencies);
  return { code, value: JSON.parse(out), out, err, directory };
}
function mockCloud(t, { failed = false, partial = false, incomplete = false } = {}) {
  const original = globalThis.fetch, requests = [];
  globalThis.fetch = async (url, options) => {
    const params = new URLSearchParams(options.body); requests.push({ url: String(url), params });
    let body = { RequestId: 'r' };
    if (failed) body = { Code: 'Timeout', Message: 'fixture-sk fixture-login' };
    else switch (params.get('Action')) {
      case 'DescribeBundles': body = { Bundles: [{ BundleId: 'default-2025', BundleType: 'SYSTEM', OsType: 'Windows', ProtocolType: 'ASP', Platform: 'Windows Server 2025', ImageStatus: 'Available', StockState: 'Sufficient', Language: 'zh-CN', DesktopTypeAttribute: { CpuCount: 4, MemorySize: 8192, GpuCount: 0 } }] }; break;
      case 'CreateDesktops': body = { ...body, DesktopId: ['a'] }; break;
      case 'DescribeDesktops': body = { ...body, Desktops: [{ DesktopId: 'a', DesktopStatus: 'Running' }] }; break;
      case 'GetAuthCode': body = { ...body, AuthModel: { AuthCode: 'one-use-fixture' } }; break;
      case 'GetStsToken': body = { ...body, StsTokenModel: { SessionId: 'session', EndUserId: 'user', LoginToken: 'exchanged-login' } }; break;
      case 'RefreshLoginToken': body = { ...body, LoginToken: 'refreshed-login' }; break;
      case 'RebuildDesktops': body = { ...body, RebuildResults: incomplete ? [] : [{ DesktopId: 'a', Code: partial ? 'IncorrectDesktopStatus' : 'Success' }] }; break;
      case 'StartDesktops': case 'StopDesktops': case 'RebootDesktops': case 'DeleteDesktops': break;
      default: throw new Error('Unexpected credential/IM request: ' + params.get('Action'));
    }
    return new Response(JSON.stringify(body), { status: failed ? 504 : 200 });
  };
  t.after(() => { globalThis.fetch = original; });
  return requests;
}

test('AK/SK credential inputs reject incomplete or mixed identities and preserve environment precedence', async () => {
  assert.deepEqual(validateCredentials(keys), { ...keys, clientId: 'sdk-client' });
  for (const value of [{ accessKeyID: 'a' }, { ...keys, accessKeySecret: '' }, { ...keys, authCode: 'secret' }, { ...keys, loginRegionId: 'r' }])
    assert.throws(() => validateCredentials(value), { code: 'INVALID_ARGUMENT' });
  const p = new Profile({}, { WUYING_ACCESS_KEY_ID: 'a', WUYING_ACCESS_KEY_SECRET: 's' });
  assert.equal((await p.credentials()).value.accessKeyID, 'a');
  await assert.rejects(new Profile({}, { WUYING_ACCESS_KEY_ID: 'a' }).credentials(), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(new Profile({}, { ...p.env, WUYING_AUTH_CODE: 'secret' }).credentials(), { code: 'INVALID_ARGUMENT' });
  const json = new Profile({}, { ...p.env, WUYING_CREDENTIALS: JSON.stringify({ authCode: 'explicit' }) });
  assert.equal((await json.credentials()).value.authCode, 'explicit');
});

test('auth import initializes an administrator profile without revealing its keys', async () => {
  const r = await invoke(['auth', 'import', '--stdin', '--profile', 'admin'], { input: JSON.stringify(keys) });
  assert.equal(r.code, 0); assert.ok(!r.out.includes('fixture-'));
  const status = await invoke(['auth', 'status', '--profile', 'admin'], { directory: r.directory });
  assert.equal(status.value.data.credentialMode, 'aksk'); assert.ok(!status.out.includes('fixture-'));
  const saved = JSON.parse(await readFile(join(r.directory, 'profiles/admin/credentials.json'), 'utf8'));
  assert.equal(saved.accessKeyID, keys.accessKeyID);
});

test('real public AK/SK Client handles all desktop commands and authCode without user storage or IM', async t => {
  const requests = mockCloud(t);
  const directory = await mkdtemp(join(tmpdir(), 'wuying-cli-admin-'));
  const env = { WUYING_ACCESS_KEY_ID: keys.accessKeyID, WUYING_ACCESS_KEY_SECRET: keys.accessKeySecret,
    WUYING_SALES_ENDPOINT: 'https://sales.example.invalid', WUYING_APP_STREAM_ENDPOINT: 'https://auth.example.invalid' };
  const create = { regionId: target.regionId, officeSiteId: 'office', bundleId: 'bundle', endUserIds: ['user'], autoPay: false };
  const path = join(directory, 'target.json'); await writeFile(path, JSON.stringify(target));
  const created = await invoke(['desktops', 'create', '--stdin', '--wait'], { env, directory, input: JSON.stringify(create) });
  assert.equal(created.code, 0); assert.equal(created.value.data.ready, true); assert.equal(created.value.status, 'succeeded');
  for (const method of ['wait', 'start', 'stop', 'reboot', 'reset', 'delete']) {
    const request = method === 'stop' ? { ...target, osUpdate: false } : target;
    const r = await invoke(['desktops', method, ...(method === 'start' ? ['--request-file', path] : ['--stdin'])], { env, directory, input: JSON.stringify(request) });
    assert.equal(r.code, 0, r.out); assert.equal(r.value.status, method === 'wait' ? 'succeeded' : 'accepted');
  }
  const code = await invoke(['auth', 'code', '--stdin'], { env, directory, input: JSON.stringify({ endUserId: 'user' }) });
  assert.equal(code.value.data.authCode, 'one-use-fixture');
  for (const { url, params } of requests) {
    assert.equal(params.get('AccessKeyId'), keys.accessKeyID); assert.ok(params.get('Signature'));
    assert.equal(params.get('Version'), params.get('Action') === 'GetAuthCode' ? '2021-02-18' : '2020-09-30');
    assert.equal(url, params.get('Action') === 'GetAuthCode' ? 'https://auth.example.invalid/' : 'https://sales.example.invalid/');
    assert.equal(params.has('LoginToken'), false); assert.equal(params.has('SessionId'), false);
  }
  assert.equal(requests.filter(r => r.params.get('Action') === 'CreateDesktops').length, 1);
  assert.equal(requests.find(r => r.params.get('Action') === 'RebuildDesktops').params.has('ImageId'), false);
  assert.equal(requests.find(r => r.params.get('Action') === 'StopDesktops').params.get('OsUpdate'), 'false');
  await assert.rejects(access(join(directory, 'profiles/default/database')), { code: 'ENOENT' });
  await assert.rejects(access(join(directory, 'profiles/default/credentials.json')), { code: 'ENOENT' });
});

test('unknown writes are attempted once and partial reset receipts produce a nonzero exit', async t => {
  const env = { WUYING_CREDENTIALS: JSON.stringify(keys) };
  const requests = mockCloud(t, { failed: true });
  const r = await invoke(['desktops', 'start', '--stdin'], { env, input: JSON.stringify(target) });
  assert.equal(r.code, 6); assert.equal(r.value.error.outcome, 'unknown'); assert.equal(requests.length, 1);
  assert.ok(!r.out.includes('fixture-')); assert.ok(!r.err.includes('fixture-'));
});

test('partial reset rejection preserves the individual receipt without success status', async t => {
  mockCloud(t, { partial: true });
  const r = await invoke(['desktops', 'reset', '--stdin'], { env: { WUYING_CREDENTIALS: JSON.stringify(keys) }, input: JSON.stringify(target) });
  assert.equal(r.code, 5); assert.equal(r.value.error.code, 'DESKTOP_REJECTED');
  assert.equal(r.value.error.details.results[0].accepted, false); assert.equal(r.value.error.details.requestId, 'r');
});

test('an incomplete reset receipt is an unknown outcome with exit 6 and no retry', async t => {
  const requests = mockCloud(t, { incomplete: true });
  const r = await invoke(['desktops', 'reset', '--stdin'], { env: { WUYING_CREDENTIALS: JSON.stringify(keys) }, input: JSON.stringify(target) });
  assert.equal(r.code, 6); assert.equal(r.value.error.code, 'PROTOCOL_ERROR');
  assert.equal(r.value.error.outcome, 'unknown'); assert.equal(requests.length, 1);
});

test('user desktop operations use 1002 credentials without an IM preflight and reject delete locally', async t => {
  const requests = mockCloud(t), directory = await mkdtemp(join(tmpdir(), 'wuying-cli-user-desktop-'));
  const env = { WUYING_CREDENTIALS: JSON.stringify({ loginToken: 'fixture-login', sessionId: 'session', endUserId: 'user' }) };
  const started = await invoke(['desktops', 'start', '--stdin'], { env, directory, input: JSON.stringify(target) });
  assert.equal(started.code, 0, started.out); assert.equal(requests.length, 1);
  assert.equal(requests[0].params.get('Version'), '2020-10-02'); assert.equal(requests[0].params.get('LoginToken'), 'fixture-login');
  assert.equal(requests[0].params.has('AccessKeyId'), false);
  const deleted = await invoke(['desktops', 'delete', '--stdin'], { env, directory, input: JSON.stringify(target) });
  assert.equal(deleted.value.error.code, 'UNSUPPORTED'); assert.equal(requests.length, 1);
  const code = await invoke(['auth', 'code', '--stdin'], { directory, env: { WUYING_CREDENTIALS: JSON.stringify(keys) }, input: '{"endUserId":"user"}' });
  const imported = await invoke(['auth', 'import', '--stdin'], { directory, input: JSON.stringify({ authCode: code.value.data.authCode }) });
  assert.equal(imported.code, 0);
  const fromCode = await invoke(['desktops', 'start', '--stdin'], { directory, input: JSON.stringify(target) });
  assert.equal(fromCode.code, 0, fromCode.out);
  const userCall = requests.at(-1).params;
  assert.equal(userCall.get('Action'), 'StartDesktops'); assert.equal(userCall.get('LoginToken'), 'refreshed-login');
  assert.equal(userCall.get('Version'), '2020-10-02'); assert.equal(userCall.has('AccessKeyId'), false);
  assert.equal(requests.filter(r => r.params.get('Action') === 'GetStsToken').length, 1);
  assert.equal(requests.filter(r => r.params.get('Action') === 'RefreshLoginToken').length, 1);
  const stored = JSON.parse(await readFile(join(directory, 'profiles/default/credentials.json'), 'utf8'));
  assert.equal(stored.loginToken, 'refreshed-login'); assert.equal(stored.authCode, undefined);
});

test('interrupting an in-flight resource write aborts the request without retrying or claiming rollback', async t => {
  const original = globalThis.fetch; let calls = 0, reached;
  const received = new Promise(resolve => { reached = resolve; });
  globalThis.fetch = async (_url, options) => {
    calls++; reached();
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  };
  t.after(() => { globalThis.fetch = original; });
  const pending = invoke(['desktops', 'reset', '--stdin'], { env: { WUYING_CREDENTIALS: JSON.stringify(keys) }, input: JSON.stringify(target) });
  await received; process.emit('SIGINT');
  const result = await pending;
  assert.equal(result.code, 130); assert.equal(result.value.error.outcome, 'unknown'); assert.equal(calls, 1);
});

test('invalid JSON, missing/ambiguous sources and oversized files fail before opening an SDK session', async () => {
  let sessions = 0;
  const dependencies = { withSession() { sessions++; throw new Error('Unexpected session'); } };
  for (const [args, input] of [[[], ''], [['--stdin'], '[]'], [['--stdin'], 'bad'], [['--stdin', '--request-file', '/missing'], '{}'], [['--request-file', '/missing'], '']]) {
    const r = await invoke(['desktops', 'start', ...args], { input, dependencies }); assert.equal(r.code, 2);
  }
  const directory = await mkdtemp(join(tmpdir(), 'wuying-cli-json-')), path = join(directory, 'request.json');
  await writeFile(path, ' '.repeat(65537));
  assert.equal((await invoke(['desktops', 'create', '--request-file', path], { directory, dependencies })).code, 2);
  assert.equal(sessions, 0);
});


test('desktops create accepts no resource request file and uses SDK defaults', async t => {
  const requests = mockCloud(t);
  const r = await invoke(['desktops', 'create'], { env: { WUYING_ACCESS_KEY_ID: keys.accessKeyID, WUYING_ACCESS_KEY_SECRET: keys.accessKeySecret } });
  assert.equal(r.code, 0);
  assert.deepEqual(requests.map(r => r.params.get('Action')), ['DescribeBundles', 'CreateDesktops']);
  assert.equal(requests[1].params.get('OfficeSiteId'), 'default');
  assert.equal(requests[1].params.get('BundleId'), 'default-2025');
});


test('an explicit empty request path never falls back to default creation or opens a session', async () => {
  let sessions = 0, writes = 0;
  const dependencies = { withSession() { sessions++; writes++; throw new Error('Unexpected session'); } };
  for (const args of [['--request-file', ''], ['--request-file', '   '], ['--request-file', '', '--stdin']]) {
    const result = await invoke(['desktops', 'create', ...args], { input: '{}', dependencies });
    assert.equal(result.code, 2);
    assert.equal(result.value.error.code, 'INVALID_ARGUMENT');
  }
  assert.equal(sessions, 0);
  assert.equal(writes, 0);
});
