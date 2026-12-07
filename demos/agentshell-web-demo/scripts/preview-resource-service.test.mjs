import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createPreviewResourceService } from './preview-resource-service.mjs';

const closes = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });
async function fixture(options = {}) {
  let handler;
  const server = createServer(async (request, response) => { if (!await handler(request, response)) { response.writeHead(404); response.end(); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, origin = `http://127.0.0.1:${port}`;
  handler = createPreviewResourceService({ port, ...options });
  const host = 'a'.repeat(32), nonce = 'b'.repeat(32), handle = 'c'.repeat(32), token = 'd'.repeat(32);
  const auth = { 'X-Demo-Preview': 'preview-v1', 'X-Preview-Host': host, 'X-Preview-Nonce': nonce, Origin: origin };
  const control = (action, input = {}, headers = auth) => fetch(origin + '/api/preview-host/' + action, { method: 'POST', headers, body: JSON.stringify(input) });
  const registered = await control('register', { handle, token }); assert.equal(registered.status, 200);
  closes.push(async () => { await control('reset'); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const url = origin + `/__agentshell_preview__/remote/${handle}/${token}/`;
  return { origin, auth, control, url, handle, token, poll: async () => { const response = await fetch(origin + '/api/preview-host/poll', { headers: auth }); return response.status === 204 ? [] : response.json(); },
    answer: (item, input = {}) => fetch(origin + '/api/preview-host/respond/' + item.id, { method: 'POST', headers: { ...auth, 'X-Preview-Response': JSON.stringify({ ok: true, status: 200, mimeType: 'text/html', headers: { Location: 'https://foreign.invalid', 'Set-Cookie': 'forbidden' }, ...input }) }, body: new Uint8Array([1, 2, 3]) }) };
}
test('serves only browser-owned handle resources and imposes opaque Office sandbox headers', async () => {
  const s = await fixture(), read = fetch(s.url + 'nested.js?cache=1', { headers: { Origin: 'null' } });
  const [item] = await s.poll(); assert.deepEqual({ handle: item.handle, path: item.path }, { handle: s.handle, path: 'nested.js?cache=1' });
  assert.equal((await s.answer(item)).status, 200);
  const response = await read; assert.equal(response.status, 200); assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]));
  const csp = response.headers.get('Content-Security-Policy'); assert.match(csp, /sandbox allow-scripts;/); assert.doesNotMatch(csp, /allow-same-origin/); assert.ok(csp.includes(s.url));
  assert.equal(response.headers.get('Location'), null); assert.equal(response.headers.get('Set-Cookie'), null); assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
});
test('rejects foreign Origin, missing CSRF, wrong owner nonce, cross-handle tokens and escaped paths', async () => {
  const s = await fixture();
  assert.equal((await s.control('register', {}, { ...s.auth, Origin: 'https://foreign.invalid' })).status, 403);
  assert.equal((await s.control('register', {}, { ...s.auth, 'X-Demo-Preview': '' })).status, 403);
  assert.equal((await s.control('reset', {}, { ...s.auth, 'X-Preview-Nonce': 'e'.repeat(32) })).status, 403);
  assert.equal((await fetch(s.url.replace(s.token, 'f'.repeat(32)))).status, 403);
  assert.equal((await fetch(s.url + 'encoded%2fsecret')).status, 403);
  assert.equal((await fetch(s.url + '?sessionId=untrusted')).status, 403);
  assert.equal((await fetch(s.url, { headers: { Range: 'bytes=0-1048576' } })).status, 416);
});
test('binds replies to the correct host and revokes queued reads on release', async () => {
  const s = await fixture(), read = fetch(s.url), [item] = await s.poll();
  assert.equal((await s.control('respond/' + item.id, {}, { ...s.auth, 'X-Preview-Nonce': 'f'.repeat(32) })).status, 403);
  await s.control('release', { handle: s.handle });
  assert.equal((await read).status, 403); assert.equal((await s.answer(item)).status, 403); assert.equal((await fetch(s.url)).status, 403);
});
test('keeps unanswered reads bounded and does not fabricate an empty successful resource', async () => {
  const s = await fixture({ timeout: 30, pollTimeout: 10 });
  assert.equal((await fetch(s.url)).status, 504);
  assert.equal((await s.control('register', { handle: 'e'.repeat(32), token: 'f'.repeat(32), extra: 'x'.repeat(5000) })).status, 400);
});
test('unknown-host cleanup is an authenticated no-op without allocating a host or touching another owner', async () => {
  const s = await fixture();
  const unknown = { ...s.auth, 'X-Preview-Host': 'e'.repeat(32), 'X-Preview-Nonce': 'f'.repeat(32) };
  assert.equal((await s.control('reset', {}, unknown)).status, 200);
  assert.equal((await s.control('reset', {}, unknown)).status, 200);
  assert.equal((await s.control('release', { handle: s.handle }, unknown)).status, 200);
  // A different nonce can register the same previously unknown ID, proving the
  // cleanup did not create an empty host that consumes its identity or budget.
  const registered = { ...unknown, 'X-Preview-Nonce': '1'.repeat(32) };
  assert.equal((await s.control('register', { handle: '2'.repeat(32), token: '3'.repeat(32) }, registered)).status, 200);
  assert.equal((await s.control('reset', {}, unknown)).status, 403);
  assert.equal((await s.control('release', { handle: s.handle }, unknown)).status, 403);
  await s.control('reset', {}, registered);
  const read = fetch(s.url), [item] = await s.poll();
  await s.answer(item); assert.equal((await read).status, 200);
});
test('unknown-host cleanup retains strict origin, nonce, method and body validation', async () => {
  const s = await fixture(), unknown = { ...s.auth, 'X-Preview-Host': 'e'.repeat(32), 'X-Preview-Nonce': 'f'.repeat(32) };
  for (const [action, value] of [['reset', null], ['reset', []], ['reset', { extra: true }], ['release', {}], ['release', { handle: 'bad' }], ['release', { handle: s.handle, extra: true }]]) assert.equal((await s.control(action, value, unknown)).status, 400);
  assert.equal((await s.control('reset', {}, { ...unknown, Origin: 'null' })).status, 403);
  assert.equal((await s.control('reset', {}, { ...unknown, 'X-Preview-Nonce': 'bad' })).status, 403);
  assert.equal((await fetch(s.origin + '/api/preview-host/reset', { headers: unknown })).status, 403);
});
