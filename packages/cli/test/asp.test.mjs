import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createAspHost, openAspDesktop } from '../src/asp.mjs';
import { main } from '../src/main.mjs';
import { Profile } from '../src/profile.mjs';

const login = { clientId: 'fixture-client', loginToken: 'private-login', sessionId: 'private-session', endUserId: 'fixture-user' };
const request = { resourceId: 'desktop-a', regionId: 'cn-shanghai' };
const assets = { html: '<html>viewer</html>', script: 'export {}', sdk: 'export {}' };
async function host(t, options = {}) {
  const value = await createAspHost({ login, config: { clientId: login.clientId }, request, assets, saveCredentials: async () => {}, ...options });
  t.after(async () => { value.close(); await value.done.catch(() => {}); });
  return value;
}
function call(value, path, body = {}, headers = {}) {
  const url = new URL(value.url);
  return fetch(url.origin + path, { method: 'POST', headers: { Origin: url.origin, Authorization: 'Bearer ' + url.hash.slice(1), 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
test('ASP host serves static files without credentials; protects single-use handoff and peer origin', async t => {
  const value = await host(t), url = new URL(value.url);
  assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.search, '');
  const page = await fetch(url.origin);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.ok(!(await page.text()).includes(login.loginToken));
  assert.equal((await call(value, '/bootstrap', {}, { Origin: 'https://other.invalid' })).status, 403);
  assert.equal((await call(value, '/bootstrap', {}, { Authorization: 'Bearer wrong' })).status, 403);
  const hostileHost = await new Promise((yes, no) => {
    const req = httpRequest(url.origin + '/bootstrap', { method: 'POST', headers: { Host: 'evil.example' } }, res => { res.resume(); yes(res.statusCode); });
    req.on('error', no); req.end('{}');
  });
  assert.equal(hostileHost, 403);
  const claims = await Promise.all([call(value, '/bootstrap'), call(value, '/bootstrap')]);
  assert.deepEqual(claims.map(r => r.status).sort(), [200, 410]);
  const seed = await claims.find(r => r.status === 200).json();
  assert.deepEqual(seed.login, login); assert.deepEqual(seed.request, request);
  assert.equal((await call(value, '/bootstrap')).status, 410);
  assert.equal((await call(value, '/state', { revision: 1, status: 'connected', login: { ...login, endUserId: 'other' } })).status, 403);
});
test('browser rotation is saved in order; stale reports cannot roll credentials or status back', async t => {
  const saved = [], events = [];
  const value = await host(t, { saveCredentials: async v => saved.push(v), emit: async v => events.push(v) });
  await call(value, '/bootstrap');
  await call(value, '/state', { revision: 2, status: 'connected', login: { ...login, loginToken: 'rotated' } });
  assert.deepEqual(await (await call(value, '/state', { revision: 1, status: 'error', login })).json(), { ignored: true });
  await call(value, '/state', { revision: 3, status: 'connected', login: { ...login, loginToken: 'rotated' } });
  assert.equal(saved.length, 1); assert.equal(saved[0].loginToken, 'rotated');
  assert.equal(events.length, 1); assert.ok(!JSON.stringify(events).includes('rotated'));
  await call(value, '/state', { revision: 4, status: 'disconnected', login: { ...login, loginToken: 'rotated' } });
  assert.equal((await value.done).status, 'closed');
});
test('local cancellation closes the lifetime socket and preserves a typed local result', async t => {
  const controller = new AbortController();
  const value = await host(t, { signal: controller.signal });
  await call(value, '/bootstrap');
  const response = await call(value, '/lifetime');
  const reader = response.body.getReader(); const closed = reader.read().catch(() => ({ done: true }));
  controller.abort();
  await assert.rejects(value.done, { code: 'CANCELLED' });
  assert.equal((await closed).done, true);
});
test('administrator credentials and invalid target fail before browser, user storage or networking', async () => {
  let opened = false;
  const profile = { credentials: async () => ({ value: { accessKeyID: 'fixture-ak', accessKeySecret: 'fixture-sk' } }) };
  await assert.rejects(openAspDesktop(profile, request, { openBrowser() { opened = true; } }), { code: 'UNSUPPORTED' });
  await assert.rejects(openAspDesktop(profile, { ...request, regionId: 'bad/region' }), { code: 'INVALID_ARGUMENT' });
  assert.equal(opened, false);
});
test('renderer loss without a terminal report closes hosting instead of holding the profile for an hour', { timeout: 3000 }, async t => {
  const value = await host(t);
  await call(value, '/bootstrap');
  const response = await call(value, '/lifetime');
  await response.body.cancel();
  await assert.rejects(value.done, { code: 'ASP_VIEWER_CLOSED', outcome: 'unknown' });
});

const directory = await mkdtemp(join(tmpdir(), 'wuying-asp-cli-'));
async function invoke(extra, openBrowser) {
  const profile = new Profile({ dataDir: directory }, {});
  await profile.saveCredentials(login);
  let out = '', err = '';
  const code = await main(['asp', 'open', '--desktop', request.resourceId, '--region', request.regionId, '--output', 'jsonl', '--data-dir', directory, ...extra], {
    env: {}, stdin: Readable.from([]), stdout: { write(v) { out += v; } }, stderr: { write(v) { err += v; } },
  }, { openBrowser });
  return { code, events: out.trim().split('\n').map(v => JSON.parse(v)), out, err };
}
test('real CLI hands off the final user tuple with browser assets and persists only owner snapshots', async () => {
  const result = await invoke([], async url => {
    const value = { url };
    const seed = await (await call(value, '/bootstrap')).json();
    assert.equal(seed.login.loginToken, login.loginToken);
    assert.equal('password' in seed.login, false); assert.equal('authCode' in seed.login, false);
    const html = await (await fetch(new URL(url).origin)).text();
    assert.ok(html.includes('id="desktop"')); assert.ok(!html.includes(login.loginToken));
    const sdk = await fetch(new URL(url).origin + '/sdk.mjs'); assert.equal(sdk.status, 200); assert.ok((await sdk.text()).length > 100000);
    await call(value, '/state', { revision: 1, status: 'connected', login: { ...login, loginToken: 'browser-rotated' } });
    await call(value, '/state', { revision: 2, status: 'disconnected', login: { ...login, loginToken: 'browser-rotated' } });
  });
  assert.equal(result.code, 0, result.out);
  assert.deepEqual(result.events.filter(e => e.type === 'asp-session').map(e => e.data.status), ['connected', 'disconnected']);
  assert.equal(result.events.at(-1).status, 'closed');
  assert.ok(!(result.out + result.err).includes(login.loginToken));
  const saved = JSON.parse(await readFile(join(directory, 'profiles/default/credentials.json'), 'utf8'));
  assert.equal(saved.loginToken, 'browser-rotated');
});
test('ASP deadline closes local hosting and preserves explicit timeout semantics', async () => {
  const result = await invoke(['--timeout', '1000'], async url => { await call({ url }, '/bootstrap'); });
  assert.equal(result.code, 6); assert.equal(result.events.at(-1).error.code, 'TIMEOUT');
});
test('browser launcher failure closes the host without disclosing the capability or login', async () => {
  let url;
  const result = await invoke([], async value => { url = value; throw new Error('private-launcher-error'); });
  assert.equal(result.code, 5); assert.ok(!result.out.includes('private-launcher-error'));
  assert.ok(!result.out.includes(new URL(url).hash.slice(1)));
  await assert.rejects(fetch(new URL(url).origin));
});
test('viewer uses public AspManager methods, removes URL capability, and stops the session', async () => {
  const source = (await readFile(new URL('../src/asp-viewer.mjs', import.meta.url), 'utf8')).replace("import { Client } from '/sdk.mjs';", '');
  const calls = [], listeners = {}, timers = [], posts = [], removed = [];
  const status = { textContent: '' }, button = { addEventListener(name, fn) { listeners[name] = fn; } };
  let finishStop, finishClose;
  const manager = { startAspStream: async (_ctx, r) => calls.push(['start', r]), getAspStreamSession: () => ({ status: 'connected' }), stopAspStream: async () => { calls.push(['stop']); await new Promise(yes => { finishStop = yes; }); } };
  const client = { buildAspManager: async () => manager, getAuthCodeCredential: () => ({ getLoginToken: () => login.loginToken, getSessionId: () => login.sessionId, getEndUserId: () => login.endUserId }), close: async () => { calls.push(['close']); await new Promise(yes => { finishClose = yes; }); } };
  let replaced;
  await runInNewContext('(async()=>{' + source + '})()', {
    Client: { create(credentials, config) { calls.push(['create', credentials, config]); return client; } },
    location: { hash: '#local-capability' }, history: { replaceState(...args) { replaced = args; } },
    localStorage: { removeItem: key => removed.push(key) },
    document: { getElementById: id => id === 'state' ? status : button }, window: { addEventListener() {} },
    AbortController, AbortSignal, setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    fetch: async (path, options) => {
      posts.push({ path, options });
      if (path === '/lifetime') return new Promise(() => {});
      return new Response(JSON.stringify(path === '/bootstrap' ? { login, config: { clientId: login.clientId }, request } : { ok: true }));
    },
  });
  assert.equal(replaced[2], '/');
  assert.equal(calls[0][0], 'create'); assert.equal(calls[0][2].logger.debug(), undefined);
  assert.equal(calls[1][1].containerElementId, 'desktop');
  assert.equal(calls[1][1].streamType, 'desktop');
  assert.equal(status.textContent, '桌面已连接');
  await listeners.click();
  const terminalReports = () => posts.filter(p => p.path === '/state' && JSON.parse(p.options.body).status === 'disconnected');
  assert.equal(terminalReports().length, 0);
  finishStop();
  await new Promise(yes => setTimeout(yes, 10));
  assert.equal(terminalReports().length, 0);
  finishClose();
  await new Promise(yes => setTimeout(yes, 10));
  assert.ok(calls.some(c => c[0] === 'stop')); assert.ok(calls.some(c => c[0] === 'close'));
  assert.equal(terminalReports().length, 1);
  assert.equal(removed.filter(key => key === 'applicationItem').length, 2);
  assert.ok(posts.every(p => !p.path.includes(login.loginToken)));
});

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('disconnect during startup also clears compatibility keys written by late native creation', async () => {
  const source = (await readFile(new URL('../src/asp-viewer.mjs', import.meta.url), 'utf8')).replace("import { Client } from '/sdk.mjs';", '');
  const storage = new Map(), listeners = {};
  let created;
  const owner = { getLoginToken: () => login.loginToken, getSessionId: () => login.sessionId, getEndUserId: () => login.endUserId, stopAutoRefresh() {} };
  const manager = { startAspStream: async () => { await new Promise(yes => { created = yes; }); storage.set('applicationItem', 'late-native-cache'); }, stopAspStream: async () => {}, getAspStreamSession: () => ({ status: 'connecting' }) };
  const client = { getAuthCodeCredential: () => owner, buildAspManager: async () => manager, close: async () => {} };
  const pending = runInNewContext('(async()=>{' + source + '})()', {
    Client: { create: () => client }, location: { hash: '#capability' }, history: { replaceState() {} },
    document: { getElementById: () => ({ addEventListener(name, fn) { listeners[name] = fn; } }) },
    window: { addEventListener() {} }, localStorage: { removeItem: key => storage.delete(key) },
    AbortController, AbortSignal, setTimeout, clearTimeout,
    fetch: async path => path === '/lifetime' ? new Promise(() => {}) : new Response(JSON.stringify(path === '/bootstrap' ? { login, config: {}, request } : {})),
  });
  await new Promise(yes => setTimeout(yes, 10));
  assert.equal(typeof created, 'function');
  listeners.click();
  await new Promise(yes => setTimeout(yes, 10));
  created(); await pending;
  assert.equal(storage.has('applicationItem'), false);
});
test('real browser artifact connects and stops through public AspManager with a fixture WebSDK', { skip: !existsSync(chrome), timeout: 25000 }, async t => {
  const html = (await readFile(new URL('../src/asp-viewer.html', import.meta.url), 'utf8')).replace('<script type="module"', '<script>window.Wuying={WebSDK:{createSession(type,p){const handlers={};if(type==="desktop"&&p.desktopInfo.desktopId==="desktop-a"&&p.userInfo.loginToken)document.documentElement.dataset.aspFixture="started";return{addHandle(n,f){handlers[n]=f},start(){handlers.onConnected({});setTimeout(()=>document.getElementById("stop").click(),300)},stop(){document.documentElement.dataset.aspStopped="true"}}}}};</script><script type="module"');
  const value = await host(t, { assets: { html, script: await readFile(new URL('../src/asp-viewer.mjs', import.meta.url)), sdk: await readFile(new URL('../node_modules/@wuying-team/wuying-sdk/dist-browser/index.mjs', import.meta.url)) } });
  const browserProfile = await mkdtemp(join(tmpdir(), 'wuying-asp-chrome-'));
  const result = await new Promise((yes, no) => {
    const child = spawn(chrome, ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-component-update',
      '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost',
      '--user-data-dir=' + browserProfile, '--dump-dom', '--virtual-time-budget=2000', value.url], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; const timer = setTimeout(() => { child.kill(); no(new Error('Browser fixture timed out')); }, 20000);
    child.stdout.on('data', v => { out += v; });
    child.on('error', no); child.on('exit', code => { clearTimeout(timer); yes({ code, out }); });
  });
  assert.equal(result.code, 0);
  assert.ok(result.out.includes('data-asp-fixture="started"'), 'Browser did not reach actual public ASP start');
  assert.ok(result.out.includes('data-asp-stopped="true"'), 'Browser did not release actual ASP session');
  assert.equal((await value.done).status, 'closed');
});
