import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { writeSync, closeSync } from 'node:fs';
import { CliError } from './errors.mjs';
import { withSession } from './session.mjs';

export async function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open';
  const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  await new Promise((yes, no) => {
    const child = spawn(command, args, { stdio: 'ignore', shell: false });
    const timer = setTimeout(() => { child.kill(); no(new CliError('BROWSER_OPEN_FAILED', 'Could not open the local desktop viewer.')); }, 10000);
    child.once('error', () => { clearTimeout(timer); no(new CliError('BROWSER_OPEN_FAILED', 'Could not open the local desktop viewer.')); });
    child.once('exit', code => { clearTimeout(timer); code === 0 ? yes() : no(new CliError('BROWSER_OPEN_FAILED', 'Could not open the local desktop viewer.')); });
  });
}

function target(request) {
  if (!request || typeof request.resourceId !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(request.resourceId)
      || typeof request.regionId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(request.regionId))
    throw new CliError('INVALID_ARGUMENT', 'Provide an explicit desktop ID and region.');
  return { resourceId: request.resourceId, regionId: request.regionId };
}

async function input(request) {
  if (request.headers['content-type'] !== 'application/json') throw new Error('invalid');
  const chunks = []; let size = 0;
  for await (const part of request) { size += part.length; if (size > 65536) throw new Error('invalid'); chunks.push(part); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const present = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 32768;

/** Embedding is an explicit local-application capability; default remains DENY. */
export function validateEmbedOrigin(value) {
  if (value === undefined) return undefined;
  if (value === 'dsh-app://app') return value;
  let url;
  try { url = new URL(value); } catch { throw new CliError('INVALID_ARGUMENT', 'Invalid viewer embed origin.'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.username || url.password || value !== url.origin)
    throw new CliError('INVALID_ARGUMENT', 'Viewer embed origin must be an exact local application origin.');
  return value;
}

/** Private inherited pipe only: never send the one-use URL to stdout/stderr. */
export function handoffViewer(fd, url, sessionId) {
  if (fd !== 3) throw new CliError('INVALID_ARGUMENT', 'Viewer handoff requires inherited descriptor 3.');
  try {
    writeSync(fd, JSON.stringify({ schemaVersion: 1, type: 'asp-viewer', sessionId, url }) + '\n');
    closeSync(fd);
  } catch { throw new CliError('VIEWER_HANDOFF_FAILED', 'The private viewer pipe is unavailable.'); }
}

/** In-memory browser handoff. Browser SDK is the sole credential/ASP owner after bootstrap. */
export async function createAspHost({ login, config, request, saveCredentials, emit = async () => {}, signal, assets, embedOrigin }) {
  request = target(request);
  embedOrigin = validateEmbedOrigin(embedOrigin);
  if (signal?.aborted) throw new CliError('CANCELLED', 'Local desktop viewer stopped.');
  const original = { sessionId: login.sessionId, endUserId: login.endUserId };
  let pending = { login, config, request }, capability = randomBytes(32).toString('base64url');
  const localSessionId = randomUUID();
  let origin, settled = false, claimed = false, watched = false, lastStatus, stateRevision = 0, latest = JSON.stringify(login);
  let resolveDone, rejectDone, expiry, forceClose;
  const done = new Promise((yes, no) => { resolveDone = yes; rejectDone = no; });
  void done.catch(() => {});
  let writes = Promise.resolve();
  const record = status => emit({ type: 'asp-session', data: { sessionId: localSessionId, ...request, status } });
  const finish = (error, reason = 'browser_closed') => {
    if (settled) return; settled = true; pending = undefined; capability = '';
    clearTimeout(expiry); signal?.removeEventListener('abort', abort);
    void writes.then(() => {
      server.close(() => { clearTimeout(forceClose); error ? rejectDone(error) : resolveDone({ status: 'closed', outcome: 'confirmed', data: { sessionId: localSessionId, ...request, reason } }); });
      server.closeIdleConnections();
      forceClose = setTimeout(() => server.closeAllConnections(), 100);
    }, failure => { server.close(); server.closeAllConnections(); rejectDone(failure); });
  };
  const abort = () => finish(new CliError('CANCELLED', 'Local desktop viewer stopped.', { outcome: 'unknown' }));
  const server = createServer(async (req, res) => {
    const reply = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!embedOrigin) res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', `frame-ancestors ${embedOrigin || "'none'"}`);
    const embeddedDocument = embedOrigin && req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-dest'] === 'iframe';
    if (req.headers.host !== new URL(origin).host || req.headers.origin && req.headers.origin !== origin && !(embeddedDocument && req.headers.origin === embedOrigin)
        || req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']) && !embeddedDocument) return reply(403, { code: 'FORBIDDEN' });
    try {
      if (req.method === 'GET' && ['/', '/viewer.mjs', '/sdk.mjs'].includes(req.url)) {
        const file = req.url === '/' ? assets.html : req.url === '/viewer.mjs' ? assets.script : assets.sdk;
        res.writeHead(200, { 'Content-Type': req.url === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8' });
        res.end(file); return;
      }
      const authorization = Buffer.from(req.headers.authorization || ''), expected = Buffer.from('Bearer ' + capability);
      if (settled || authorization.length !== expected.length || !timingSafeEqual(authorization, expected)
          || req.method !== 'POST' || req.headers.origin !== origin) return reply(403, { code: 'FORBIDDEN' });
      if (req.url === '/bootstrap') {
        if (claimed || !pending) return reply(410, { code: 'HANDOFF_CONSUMED' });
        await input(req);
        if (settled || claimed || !pending) return reply(410, { code: 'HANDOFF_CONSUMED' });
        claimed = true; clearTimeout(expiry);
        const value = pending; pending = undefined; reply(200, value); return;
      }
      if (req.url === '/lifetime' && claimed) {
        await input(req);
        if (settled) return reply(410, { code: 'CLOSED' });
        if (watched) return reply(409, { code: 'CONFLICT' });
        watched = true;
        res.once('close', () => {
          if (!settled) finish(new CliError('ASP_VIEWER_CLOSED', 'The browser viewer disappeared; reconnect with a new session.', { outcome: 'unknown' }));
        });
        res.writeHead(200, { 'Content-Type': 'text/plain' }); res.flushHeaders();
        return; // The socket closes with the local host, independently of timer throttling.
      }
      if (req.url !== '/state' || !claimed) return reply(404, { code: 'NOT_FOUND' });
      const value = await input(req);
      if (settled) return reply(410, { code: 'CLOSED' });
      if (!Number.isSafeInteger(value.revision) || value.revision < 1) return reply(400, { code: 'INVALID_ARGUMENT' });
      if (!['connecting', 'connected', 'disconnected', 'error'].includes(value.status)) return reply(400, { code: 'INVALID_ARGUMENT' });
      if (value.revision <= stateRevision) return reply(200, { ignored: true });
      if (value.login) {
        const next = value.login;
        if (next.sessionId !== original.sessionId || next.endUserId !== original.endUserId || !present(next.loginToken)) return reply(403, { code: 'FORBIDDEN' });
        const snapshot = { ...login, loginToken: next.loginToken };
        const signature = JSON.stringify(snapshot);
        if (signature !== latest) {
          latest = signature;
          writes = writes.then(() => saveCredentials(snapshot));
        }
      }
      stateRevision = value.revision;
      await writes;
      if (settled) return reply(410, { code: 'CLOSED' });
      if (value.revision !== stateRevision) return reply(200, { ignored: true });
      if (value.status !== lastStatus) { lastStatus = value.status; await record(value.status); }
      reply(200, { ok: true });
      if (value.status === 'disconnected') finish();
      if (value.status === 'error') finish(new CliError('ASP_CONNECTION_FAILED', 'The ASP browser session failed.', { outcome: 'unknown' }));
    } catch {
      reply(400, { code: 'INVALID_REQUEST' });
      if (claimed) finish(new CliError('ASP_VIEWER_FAILED', 'The local desktop viewer could not continue.', { outcome: 'unknown' }));
    }
  });
  server.maxConnections = 8; server.headersTimeout = 5000; server.requestTimeout = 10000;
  await new Promise((yes, no) => { server.once('error', no); server.listen(0, '127.0.0.1', yes); });
  origin = 'http://127.0.0.1:' + server.address().port;
  expiry = setTimeout(() => finish(new CliError('TIMEOUT', 'The browser did not claim the desktop session.', { outcome: 'unknown' })), 60000);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  return { url: origin + '/#' + capability, sessionId: localSessionId, done, close: () => finish(undefined, 'local_closed') };
}

export async function openAspDesktop(profile, request, options = {}) {
  request = target(request);
  const embedOrigin = validateEmbedOrigin(options.embedOrigin);
  if (options.viewerFd !== undefined && options.viewerFd !== 3) throw new CliError('INVALID_ARGUMENT', 'Viewer handoff requires inherited descriptor 3.');
  if (embedOrigin && options.viewerFd !== 3) throw new CliError('INVALID_ARGUMENT', 'Embedded viewing requires private viewer descriptor 3.');
  const loaded = await profile.credentials();
  if (loaded.value.accessKeyID || loaded.value.aliyunOAuthProfile) throw new CliError('UNSUPPORTED', 'ASP requires a user login; obtain/import user credentials first.');
  const temporary = Object.create(profile);
  temporary.credentials = async () => loaded;
  // Complete the existing Node owner's lifetime before creating the browser owner.
  const login = await withSession(temporary, async ({ client, context }) => {
    const owner = client.getAuthCodeCredential();
    await owner.waitForReady(context);
    return { clientId: loaded.value.clientId, sessionId: owner.getSessionId(), endUserId: owner.getEndUserId(),
      loginToken: owner.getLoginToken(), ...(loaded.value.loginRegionId ? { loginRegionId: loaded.value.loginRegionId } : {}) };
  }, { ...options, resource: true });
  const sdkRoot = resolve(dirname(createRequire(import.meta.url).resolve('@wuying-team/wuying-sdk')), '..');
  const [html, script, sdk] = await Promise.all([
    readFile(new URL('./asp-viewer.html', import.meta.url)),
    readFile(new URL('./asp-viewer.mjs', import.meta.url)),
    readFile(resolve(sdkRoot, 'dist-browser/index.mjs')),
  ]);
  const { clientId, ...credentials } = login;
  const host = await createAspHost({ login: { clientId, ...credentials }, request,
    config: { clientId, ...(profile.env.WUYING_APP_STREAM_ENDPOINT ? { appStreamEndpoint: profile.env.WUYING_APP_STREAM_ENDPOINT } : {}) },
    assets: { html, script, sdk }, signal: options.signal, emit: options.emit, embedOrigin,
    saveCredentials: snapshot => loaded.persistent ? profile.saveCredentials(snapshot) : Promise.resolve(),
  });
  try {
    if (options.viewerFd === 3) handoffViewer(3, host.url, host.sessionId);
    else await (options.openBrowser || openBrowser)(host.url);
    return await host.done;
  }
  finally { host.close(); await host.done.catch(() => {}); }
}
