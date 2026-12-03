import http from 'node:http';
import {attachGoBridge} from './go-bridge-server.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const files = new Map([
  ['attachments.mjs', 'text/javascript'], ['interactions.mjs', 'text/javascript'], ['skills.mjs', 'text/javascript'],
  ['cloud-files.mjs', 'text/javascript'],
  ['sdk-backend.mjs','text/javascript'], ['go-demo-client.mjs','text/javascript'],
  ['config-save.mjs', 'text/javascript'],
  ['index.html', 'text/html'], ['page.mjs', 'text/javascript'], ['bootstrap.mjs', 'text/javascript'],
  ['workflow.mjs', 'text/javascript'], ['catalog.mjs', 'text/javascript'], ['typewriter.mjs', 'text/javascript'], ['style.css', 'text/css'],
]);
const base = '/examples/multi-agent-workflow-v3/';
// Explicit regional endpoints for cloud file browsing; no wildcard host access.
const storageOrigins = ['cn-shanghai', 'cn-beijing', 'cn-hangzhou', 'cn-shenzhen'].map(region => `https://ecd.${region}.aliyuncs.com`).join(' ');
export function createDemoServer({ port = 3013, attachmentOrigins = [], goBridge = false, goBridgeOptions = {}, readLogin = async () => {
  const file = path.join(os.homedir(), 'Library/Application Support/com.mindcenter.shell/auth/auth.json');
  const { credential: c } = JSON.parse(await fs.readFile(file, 'utf8'));
  return { loginToken: c.login.accessToken, sessionId: c.login.sessionId, endUserId: c.principal.end_user_id, loginRegionId: c.login.loginRegionId };
} } = {}) {
  // Keep signed object storage access explicit. Never relax CSP to all HTTPS hosts.
  if (!Array.isArray(attachmentOrigins)) throw new Error('Invalid attachment origins');
  const uploads = attachmentOrigins.map(value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*')) throw new Error('Attachment origins must be exact HTTPS origins');
    return url.origin;
  }).join(' ');
  const origin = `http://127.0.0.1:${port}`;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' https://appstream-center.cn-shanghai.aliyuncs.com ${storageOrigins} ${uploads} wss:; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    if (req.headers.host !== `127.0.0.1:${port}`) { res.writeHead(403).end(); return; }
    const pathname = new URL(req.url, origin).pathname;
    if (pathname === base + 'api/local-login') {
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-demo-request'] !== 'local-login' || req.headers['sec-fetch-site'] !== 'same-origin') { res.writeHead(403).end(); return; }
      try {
        const login = await readLogin();
        const value = { loginToken: login.loginToken, sessionId: login.sessionId, endUserId: login.endUserId };
        if (!Object.values(value).every(v => typeof v === 'string' && v.trim())) throw new Error('Unavailable');
        if (login.loginRegionId !== undefined && typeof login.loginRegionId !== 'string') throw new Error('Unavailable');
        if (login.loginRegionId?.trim()) value.loginRegionId = login.loginRegionId;
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      } catch { res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"code":"LOCAL_LOGIN_UNAVAILABLE"}'); }
      return;
    }
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    if (pathname === '/') { res.writeHead(302, { Location: base }).end(); return; }
    const name = pathname === base ? 'index.html' : pathname.slice(base.length);
    let file, type;
    if (pathname.startsWith(base) && files.has(name)) { file = path.join(here, name); type = files.get(name); }
    else if (pathname === '/dist-browser/v3/index.mjs') { file = path.resolve(here, '../../dist-browser/v3/index.mjs'); type = 'text/javascript'; }
    else { res.writeHead(404).end(); return; }
    try { const content = await fs.readFile(file); res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(content); }
    catch { res.writeHead(404).end(); }
  });
  const bridge = attachGoBridge(server, {...goBridgeOptions,origin,enabled:goBridge});
  server.closeGoBridge = bridge.close;
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3013);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  const attachmentOrigins = (process.env.DEMO_ATTACHMENT_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  const server = createDemoServer({ port, attachmentOrigins, goBridge:process.env.DEMO_GO_SDK === '1' || process.argv.includes('--go') });
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{server.closeGoBridge();server.close()});
  server.listen(port, '127.0.0.1', () => console.log(`V3 demo: http://127.0.0.1:${port}${base}`));
}
