import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createDemoServer } from './server.mjs';

test('local server protects credentials and only exposes approved static assets', async t => {
  // Deliberately synthetic credentials; no real login file is accessed by tests.
  let reads = 0;
  let loginRegionId;
  const port = 30139;
  const server = createDemoServer({ port, attachmentOrigins: ['https://test-bucket.oss-cn-shanghai.aliyuncs.com'], readLogin: async () => { reads++; return { loginToken: 'test-only', sessionId: 'test-session', endUserId: 'test-user', loginRegionId, extra: 'not-exported' }; } });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (pathname, method = 'GET', headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: pathname, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, res => {
      let body = ''; res.on('data', data => { body += data; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }); req.on('error', reject); req.end();
  });
  const login = '/examples/multi-agent-workflow-v3/api/local-login';
  assert.equal((await request(login)).status, 403);
  assert.equal((await request(login, 'POST')).status, 403);
  assert.equal((await request(login, 'POST', { Origin: 'https://untrusted.example', 'X-Demo-Request': 'local-login', 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal(reads, 0);
  const result = await request(login, 'POST', { Origin: `http://127.0.0.1:${port}`, 'X-Demo-Request': 'local-login', 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(result.status, 200); assert.equal(result.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(result.body), { loginToken: 'test-only', sessionId: 'test-session', endUserId: 'test-user' });
  const localHeaders = { Origin: `http://127.0.0.1:${port}`, 'X-Demo-Request': 'local-login', 'Sec-Fetch-Site': 'same-origin' };
  loginRegionId = 'cn-hangzhou';
  assert.deepEqual(JSON.parse((await request(login, 'POST', localHeaders)).body), { loginToken: 'test-only', sessionId: 'test-session', endUserId: 'test-user', loginRegionId });
  loginRegionId = '';
  assert.deepEqual(JSON.parse((await request(login, 'POST', localHeaders)).body), { loginToken: 'test-only', sessionId: 'test-session', endUserId: 'test-user' });
  loginRegionId = 123;
  const invalidLogin = await request(login, 'POST', localHeaders);
  assert.equal(invalidLogin.status, 401);
  assert.doesNotMatch(invalidLogin.body, /test-only|test-session/);
  assert.match(result.headers['content-security-policy'], /connect-src[^;]*https:\/\/test-bucket\.oss-cn-shanghai\.aliyuncs\.com/);
  assert.doesNotMatch(result.headers['content-security-policy'], /connect-src[^;]*https:\s/);
  assert.equal((await request('/examples/multi-agent-workflow-v3/')).status, 200);
  for (const file of ['sdk-backend.mjs', 'go-demo-client.mjs', 'bootstrap.mjs', 'page.mjs', 'workflow.mjs', 'catalog.mjs', 'config-save.mjs', 'cloud-files.mjs', 'attachments.mjs', 'interactions.mjs', 'skills.mjs', 'typewriter.mjs']) {
    const asset = await request('/examples/multi-agent-workflow-v3/' + file);
    assert.equal(asset.status, 200);
    assert.match(asset.headers['content-type'], /text\/javascript/);
  }
  assert.equal((await request('/examples/multi-agent-workflow-v3/server.mjs')).status, 404);
  assert.equal((await request('/examples/multi-agent-workflow-v3/go-bridge-server.mjs')).status, 404);
  assert.equal((await request('/examples/multi-agent-workflow-v3/../../package.json')).status, 404);
  assert.equal((await request('/', 'GET', { Host: 'untrusted.example' })).status, 403);
});
test('object storage CSP configuration rejects wildcard, executable and credential origins', () => {
  for (const origin of ['http://example.com', 'https://*.example.com', 'https://u:p@example.com', 'https://example.com/path', 'https://example.com/?secret=x', 'javascript:alert(1)']) {
    assert.throws(() => createDemoServer({ attachmentOrigins: [origin] }));
  }
});

test('Go upgrade remains opt-in and rejects wrong origin/host before starting a child',async t=>{
 for(const enabled of [false,true]){
  const port=30139;const server=createDemoServer({port,goBridge:enabled,goBridgeOptions:{goBinary:'/nonexistent/go'}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeGoBridge();return new Promise(resolve=>server.close(resolve))});
  const upgrade=headers=>new Promise((resolve,reject)=>{
   const request=http.request({hostname:'127.0.0.1',port:server.address().port,path:'/examples/multi-agent-workflow-v3/api/go/ws',headers:{Host:`127.0.0.1:${port}`,Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Key':'MDEyMzQ1Njc4OWFiY2RlZg==','Sec-WebSocket-Version':'13',...headers}});
   request.on('response',response=>{response.resume();resolve(response.statusCode)});request.on('error',reject);request.end();
  });
  assert.equal(await upgrade({Origin:'https://evil.invalid'}),enabled?403:404);
  assert.equal(await upgrade({Origin:`http://127.0.0.1:${port}`,Host:'evil.invalid'}),enabled?403:404);
 }
});
