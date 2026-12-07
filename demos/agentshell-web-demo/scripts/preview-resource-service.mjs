import { randomBytes, timingSafeEqual } from 'node:crypto';

const id = value => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const prefix = '/__agentshell_preview__/remote/';
const api = '/api/preview-host/';
function respond(response, status, body) {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(body === undefined ? '' : JSON.stringify(body));
}
async function body(request, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > limit) throw new Error('Body budget'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
/** Loopback HTTP transport for browser-owned opaque preview sessions. It stores
 * only expiring transport handles and pending responses; no SDK/tickets/URLs. */
export function createPreviewResourceService({ port, timeout = 45000, pollTimeout = 20000 } = {}) {
  const hosts = new Map(), handles = new Map(), pending = new Map();
  const origin = `http://127.0.0.1:${port}`;
  function retire(host, handle) {
    if (handle) { if (handles.get(handle)?.host === host.id) handles.delete(handle); host.handles.delete(handle); }
    else { for (const value of [...host.handles]) retire(host, value); if (host.poll) { clearTimeout(host.poll.timer); respond(host.poll.response, 204); host.poll = undefined; } hosts.delete(host.id); }
    for (const [key, item] of pending) if (item.host === host.id && (!handle || item.handle === handle)) { clearTimeout(item.timer); pending.delete(key); respond(item.response, 403); }
  }
  function clean() { const now = Date.now(); for (const host of hosts.values()) if (host.until <= now) retire(host); }
  function flush(host) {
    if (!host.poll) return;
    const rows = [...pending.values()].filter(item => item.host === host.id && !item.delivered).slice(0, 8);
    if (!rows.length) return;
    rows.forEach(item => { item.delivered = true; });
    clearTimeout(host.poll.timer); respond(host.poll.response, 200, rows.map(({ id, handle, path, range }) => ({ id, handle, path, ...(range ? { range } : {}) }))); host.poll = undefined;
  }
  return async function previewResources(request, response) {
    const url = new URL(request.url, origin);
    if (!url.pathname.startsWith(api) && !url.pathname.startsWith('/__agentshell_preview__/')) return false;
    const remote = request.socket.remoteAddress;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) || request.headers.host !== `127.0.0.1:${port}`) { respond(response, 403); return true; }
    clean();
    const ownerOrigin = request.headers.origin;
    if (url.pathname.startsWith(api)) {
      if (ownerOrigin && ownerOrigin !== origin || request.headers['x-demo-preview'] !== 'preview-v1' || request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) { respond(response, 403); return true; }
      const hostId = request.headers['x-preview-host'], nonce = request.headers['x-preview-nonce'];
      if (!id(hostId) || !id(nonce)) { respond(response, 403); return true; }
      let host = hosts.get(hostId);
      if (host && !equal(host.nonce, nonce)) { respond(response, 403); return true; }
      const action = url.pathname.slice(api.length);
      try {
        if (action === 'register' && request.method === 'POST') {
          const input = JSON.parse((await body(request, 4096)).toString('utf8'));
          if (!id(input.handle) || !id(input.token) || Object.keys(input).some(k => !['handle', 'token'].includes(k)) || !host && hosts.size >= 16 || handles.size >= 128 || host?.handles.size >= 8 || handles.has(input.handle)) { respond(response, 409); return true; }
          if (!host) { host = { id: hostId, nonce, handles: new Set(), until: 0 }; hosts.set(hostId, host); }
          host.until = Date.now() + 900000; host.handles.add(input.handle); handles.set(input.handle, { host: hostId, token: input.token });
          respond(response, 200, { ok: true }); return true;
        }
        if (!host) {
          // SDK configure/disconnect can retire a transport before its first
          // preview. A validated cleanup is idempotent and never creates a host
          // or resolves a handle through another owner's namespace.
          if ((action === 'reset' || action === 'release') && request.method === 'POST') {
            const input = JSON.parse((await body(request, 4096)).toString('utf8'));
            if (!input || typeof input !== 'object' || Array.isArray(input)
              || action === 'reset' && Object.keys(input).length !== 0
              || action === 'release' && (!id(input.handle) || Object.keys(input).some(key => key !== 'handle'))) {
              respond(response, 400); return true;
            }
            respond(response, 200, { ok: true }); return true;
          }
          respond(response, 403); return true;
        }
        host.until = Date.now() + 900000;
        if (action === 'poll' && request.method === 'GET') {
          if (host.poll) { respond(response, 409); return true; }
          const timer = setTimeout(() => { if (host.poll?.response === response) { host.poll = undefined; respond(response, 204); } }, pollTimeout);
          host.poll = { response, timer }; response.on('close', () => { if (host.poll?.response === response) { clearTimeout(timer); host.poll = undefined; } }); flush(host); return true;
        }
        if (action.startsWith('respond/') && request.method === 'POST') {
          const key = action.slice(8), item = pending.get(key);
          if (!id(key) || !item || item.host !== hostId || !item.delivered || item.receiving) { respond(response, 403); return true; }
          item.receiving = true;
          const meta = JSON.parse(String(request.headers['x-preview-response'] ?? '{}'));
          if (meta.ok !== true) { clearTimeout(item.timer); pending.delete(key); respond(item.response, 502); respond(response, 200); return true; }
          if (![200, 206].includes(meta.status) || typeof meta.mimeType !== 'string' || meta.mimeType.length > 256 || /[\r\n\x00]/.test(meta.mimeType)) throw new Error('Response metadata');
          const bytes = await body(request, 67108864);
          if (pending.get(key) !== item || !host.handles.has(item.handle)) { respond(response, 403); return true; }
          clearTimeout(item.timer); pending.delete(key);
          const root = origin + prefix + item.handle + '/' + handles.get(item.handle).token + '/';
          const headers = { 'Content-Type': meta.mimeType, 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin',
            'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src ${root} 'unsafe-inline'; style-src ${root} 'unsafe-inline'; img-src ${root} data: blob:; font-src ${root} data:; connect-src ${root}; media-src ${root} data: blob:; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'self'` };
          for (const name of ['content-range', 'accept-ranges', 'etag', 'last-modified', 'x-preview-source-version']) { const value = meta.headers?.[name]; if (typeof value === 'string' && value.length <= 16384 && !/[\r\n\x00]/.test(value)) headers[name] = value; }
          if (!item.response.destroyed) { item.response.writeHead(meta.status, headers); item.response.end(item.method === 'HEAD' ? undefined : bytes); }
          respond(response, 200, { ok: true }); return true;
        }
        if ((action === 'release' || action === 'reset') && request.method === 'POST') {
          const input = JSON.parse((await body(request, 4096)).toString('utf8'));
          if (action === 'release') { if (!id(input.handle)) throw new Error('Invalid handle'); retire(host, input.handle); } else retire(host);
          respond(response, 200, { ok: true }); return true;
        }
        respond(response, 405); return true;
      } catch { respond(response, 400); return true; }
    }
    // Renderer requests contain only an unguessable per-handle transport token.
    // It admits this handle's resources only, never API calls or another handle.
    if (ownerOrigin && ![origin, 'null'].includes(ownerOrigin) || !['GET', 'HEAD'].includes(request.method)) { respond(response, 403); return true; }
    const match = /^\/__agentshell_preview__\/remote\/([a-f0-9]{32})\/([a-f0-9]{32})\/(.*)$/i.exec(url.pathname);
    const binding = match && handles.get(match[1]), host = binding && hosts.get(binding.host);
    if (!match || !binding || !host || !equal(binding.token, match[2]) || pending.size >= 32 || [...pending.values()].filter(row => row.host === host.id).length >= 8) { respond(response, 403); return true; }
    const path = match[3];
    try { if (path.length + url.search.length > 8192 || /[\\\x00-\x1f\x7f]/.test(path) || path.split('/').some(value => { const decoded = decodeURIComponent(value); return decoded === '.' || decoded === '..' || /[\\/\x00-\x1f\x7f]/.test(decoded); }) || url.searchParams.has('sessionId')) throw new Error(); }
    catch { respond(response, 403); return true; }
    let range;
    if (request.headers.range) { const parsed = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range); if (parsed) range = { begin: Number(parsed[1]), end: Number(parsed[2]) + 1 }; if (!range || !Number.isSafeInteger(range.begin) || !Number.isSafeInteger(range.end) || range.begin < 0 || range.end <= range.begin || range.end - range.begin > 1048576 || range.end > 1073741824) { respond(response, 416); return true; } }
    const key = randomBytes(16).toString('hex'), timer = setTimeout(() => { pending.delete(key); respond(response, 504); }, timeout);
    const item = { id: key, host: host.id, handle: match[1], path: path + url.search, range, method: request.method, response, timer, delivered: false };
    pending.set(key, item); response.on('close', () => { clearTimeout(timer); pending.delete(key); }); flush(host); return true;
  };
}
