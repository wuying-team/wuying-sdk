import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { createAuthSessions } from './auth-sessions.mjs';

const require = createRequire(import.meta.url);
const DEADLINE_MS = 30_000;
const MAX_BYTES = 32 * 1024;
const RETRYABLE = new Set(['AUTH_NETWORK_UNAVAILABLE', 'AUTH_REQUEST_TIMEOUT', 'AUTH_RATE_LIMITED', 'AUTH_SERVICE_UNAVAILABLE', 'AUTH_LOGIN_IN_PROGRESS']);
const CODES = new Set([
  'AUTH_REQUIRED', 'AUTH_INVALID_INPUT', 'AUTH_INVALID_CREDENTIALS', 'AUTH_ACCOUNT_LOCKED', 'AUTH_ACCOUNT_LOCK_IMMINENT',
  'AUTH_ORGANIZATION_NOT_FOUND', 'AUTH_REGION_NOT_SUPPORTED', 'AUTH_LOGIN_METHOD_DISABLED', 'AUTH_LOGIN_METHOD_UNSUPPORTED',
  'AUTH_LOGIN_FORBIDDEN', 'AUTH_DEVICE_NOT_TRUSTED', 'AUTH_SESSION_EXPIRED', 'AUTH_VERIFICATION_CODE_EXPIRED',
  'AUTH_VERIFICATION_CODE_INVALID', 'AUTH_MFA_REQUIRED', 'AUTH_MFA_DEVICE_INVALID', 'AUTH_MFA_DEVICE_LOCKED',
  'AUTH_MFA_DEVICE_LOCK_IMMINENT', 'AUTH_PASSWORD_POLICY_VIOLATION', 'AUTH_PASSWORD_RESET_REQUIRED',
  'AUTH_CLIENT_UPDATE_REQUIRED', 'AUTH_LOGIN_IN_PROGRESS', 'AUTH_NETWORK_UNAVAILABLE', 'AUTH_REQUEST_TIMEOUT',
  'AUTH_RATE_LIMITED', 'AUTH_SERVICE_UNAVAILABLE', 'AUTH_CREDENTIAL_STORE_UNAVAILABLE', 'AUTH_PROVIDER_REJECTED',
  'AUTH_INVALID_RESPONSE', 'AUTH_OPERATION_NOT_ALLOWED', 'AUTH_UNKNOWN',
]);
const authError = code => ({ kind: 'auth', code, retryable: RETRYABLE.has(code) });
const normalizeError = error => authError(error?.kind === 'auth' && CODES.has(error.code) ? error.code : 'AUTH_SERVICE_UNAVAILABLE');
function statusFor(code) {
  if (code === 'AUTH_INVALID_INPUT') return 400;
  if (['AUTH_OPERATION_NOT_ALLOWED', 'AUTH_LOGIN_FORBIDDEN', 'AUTH_DEVICE_NOT_TRUSTED'].includes(code)) return 403;
  if (code === 'AUTH_INVALID_CREDENTIALS') return 401;
  if (code === 'AUTH_RATE_LIMITED' || code === 'AUTH_LOGIN_IN_PROGRESS') return 429;
  if (code === 'AUTH_REQUEST_TIMEOUT') return 504;
  if (['AUTH_SERVICE_UNAVAILABLE', 'AUTH_NETWORK_UNAVAILABLE'].includes(code)) return 503;
  return 422;
}
async function builtAuthenticate(input, options) {
  let authenticate;
  try { authenticate = require('../dist-server/password-provider.cjs').authenticatePassword; }
  catch { throw authError('AUTH_SERVICE_UNAVAILABLE'); }
  if (typeof authenticate !== 'function') throw authError('AUTH_SERVICE_UNAVAILABLE');
  return authenticate(input, options);
}
function validInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
      Object.keys(input).some(key => !['loginIdentifier', 'endUserId', 'password'].includes(key))) return false;
  for (const key of ['loginIdentifier', 'endUserId']) {
    if (typeof input[key] !== 'string') return false;
    const value = input[key].trim();
    if (!value || Buffer.byteLength(value) > 256 || /[\p{Cc}]/u.test(value)) return false;
  }
  return typeof input.password === 'string' && input.password.length > 0 && Buffer.byteLength(input.password) <= 4096;
}
function resultIsValid(value) {
  const credentials = value?.credentials, snapshot = value?.snapshot;
  return value?.clientId === 'agent-shell' && credentials && snapshot &&
    ['loginToken', 'sessionId', 'endUserId'].every(key => typeof credentials[key] === 'string' && credentials[key].length > 0) &&
    typeof credentials.loginRegionId === 'string' && snapshot.status === 'authenticated' &&
    snapshot.isLoggedIn === true && snapshot.hasLogin === true && snapshot.hasSession === false &&
    typeof snapshot.isPersonal === 'boolean' &&
    ['accountId', 'aliUid', 'wyId'].every(key => typeof snapshot[key] === 'string' && snapshot[key].length > 0) &&
    snapshot.issuer === 'https://appstream-center.cn-shanghai.aliyuncs.com' && snapshot.endUserId === credentials.endUserId;
}
function publicResult(value) {
  const { credentials, snapshot } = value;
  // Never spread an upstream/provider object into this credential-bearing response.
  const fields = ['status', 'isLoggedIn', 'hasLogin', 'hasSession', 'isPersonal', 'accountId', 'aliUid', 'wyId', 'issuer',
    'endUserId', 'tenantId', 'displayName', 'email', 'phone', 'loginType', 'loginIdentifier', 'profileRegion', 'tokenObtainedAt',
    'credentialStorage', 'credentialOwnership'];
  return { clientId: 'agent-shell', credentials: { loginToken: credentials.loginToken, sessionId: credentials.sessionId,
    endUserId: credentials.endUserId, loginRegionId: credentials.loginRegionId },
  snapshot: Object.fromEntries(fields.filter(key => snapshot[key] !== undefined).map(key => [key, snapshot[key]])) };
}

/** A loopback-only password provider for the original EnterpriseLoginForm.
 * Bounded encrypted application sessions survive document reload, never server restart. */
export function createPasswordAuthService({ port = 3016, authenticate = builtAuthenticate } = {}) {
  const nonce = randomBytes(32).toString('hex');
  const sessions = createAuthSessions({ port });
  let busy = false, previousAttempt = -Infinity;
  let attempts = [];
  const reply = (response, status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff' });
    response.end(JSON.stringify(body));
  };
  const trusted = (request, marker) => {
    const host = request.headers.host;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host)) return false;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket?.remoteAddress)) return false;
    if (request.headers['x-demo-request'] !== marker) return false;
    const origin = request.headers.origin, site = request.headers['sec-fetch-site'];
    if (origin !== undefined && origin !== `http://${host}`) return false;
    return site === 'same-origin' || site === undefined && origin === `http://${host}`;
  };
  const validNonce = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && timingSafeEqual(Buffer.from(value), Buffer.from(nonce));
  const handle = async function handle(request, response) {
    let pathname;
    try { pathname = new URL(request.url, `http://127.0.0.1:${port}`).pathname; } catch { return false; }
    if (!['/api/auth/config', '/api/auth/password', '/api/auth/session', '/api/auth/logout'].includes(pathname)) return false;
    const config = pathname === '/api/auth/config';
    const restore = pathname === '/api/auth/session', logout = pathname === '/api/auth/logout';
    if (!trusted(request, config ? 'password-config-v1' : restore ? 'session-v1' : logout ? 'logout-v1' : 'password-v1')) {
      reply(response, 403, authError('AUTH_OPERATION_NOT_ALLOWED')); return true;
    }
    if (request.method !== (config || restore ? 'GET' : 'POST')) { reply(response, 405, authError('AUTH_OPERATION_NOT_ALLOWED')); return true; }
    if (config) {
      try { sessions.ensure(request, response); }
      catch { reply(response, 503, authError('AUTH_SERVICE_UNAVAILABLE')); return true; }
      reply(response, 200, { enabled: true, mode: 'enterprisePassword', nonce, clientId: 'agent-shell' }); return true;
    }
    if (!validNonce(request.headers['x-demo-nonce'])) { reply(response, 403, authError('AUTH_OPERATION_NOT_ALLOWED')); return true; }
    if (restore) { const result = sessions.read(request); reply(response, 200, { authenticated: !!result, result }); return true; }
    if (logout) { sessions.revoke(request, response); reply(response, 200, { signedOut: true }); return true; }
    const lease = sessions.lookup(request);
    if (!lease) { reply(response, 403, authError('AUTH_OPERATION_NOT_ALLOWED')); return true; }
    if (typeof request.headers['content-type'] !== 'string' || !/^application\/json(?:\s*;|\s*$)/i.test(request.headers['content-type'])) {
      reply(response, 415, authError('AUTH_INVALID_INPUT')); return true;
    }
    const contentLength = request.headers['content-length'];
    if (contentLength !== undefined && (!/^\d+$/.test(String(contentLength)) || Number(contentLength) > MAX_BYTES)) {
      reply(response, 413, authError('AUTH_INVALID_INPUT')); return true;
    }
    if (busy) { reply(response, 429, authError('AUTH_LOGIN_IN_PROGRESS')); return true; }
    const now = Date.now();
    attempts = attempts.filter(at => now - at < 5 * 60_000);
    if (attempts.length >= 10 || now - previousAttempt < 3000) { reply(response, 429, authError('AUTH_RATE_LIMITED')); return true; }
    busy = true;
    const controller = new AbortController(), deadlineAt = now + DEADLINE_MS;
    let settleInterrupt;
    const interruption = new Promise((_, reject) => { settleInterrupt = reject; });
    // A rejection can precede the first await when a request is already closed.
    void interruption.catch(() => {});
    const onAbort = () => { settleInterrupt(authError('AUTH_OPERATION_NOT_ALLOWED')); controller.abort(); };
    const onClose = () => { if (!response.writableEnded) onAbort(); };
    request.once('aborted', onAbort); response.once('close', onClose);
    const deadline = setTimeout(() => {
      // Resolve the terminal timeout before synchronous abort listeners can reject.
      settleInterrupt(authError('AUTH_REQUEST_TIMEOUT')); controller.abort();
    }, Math.max(1, deadlineAt - Date.now()));
    const chunks = []; let input;
    try {
      const readBody = (async () => {
        let length = 0;
        for await (const part of request) {
          if (controller.signal.aborted) throw authError('AUTH_OPERATION_NOT_ALLOWED');
          const chunk = Buffer.from(part); length += chunk.length; chunks.push(chunk);
          if (length > MAX_BYTES) throw authError('AUTH_INVALID_INPUT');
        }
        const body = Buffer.concat(chunks, length);
        try { return JSON.parse(body.toString('utf8')); }
        catch { throw authError('AUTH_INVALID_INPUT'); }
        finally { body.fill(0); }
      })();
      input = await Promise.race([readBody, interruption]);
      if (!validInput(input)) { reply(response, 400, authError('AUTH_INVALID_INPUT')); return true; }
      if (controller.signal.aborted) return true;
      if (Date.now() >= deadlineAt) throw authError('AUTH_REQUEST_TIMEOUT');
      previousAttempt = now; attempts.push(now);
      const result = await Promise.race([authenticate(input, { signal: controller.signal, deadlineAt }), interruption]);
      if (controller.signal.aborted || response.destroyed) return true;
      if (!resultIsValid(result)) throw authError('AUTH_INVALID_RESPONSE');
      const safe = publicResult(result);
      // This application owns an actual encrypted file store; no OS keyring claim.
      safe.snapshot.credentialStorage = 'file';
      safe.snapshot.credentialOwnership = 'application';
      if (Buffer.byteLength(JSON.stringify(safe)) > 64 * 1024) throw authError('AUTH_INVALID_RESPONSE');
      sessions.commit(request, lease, safe);
      reply(response, 200, safe);
    } catch (error) {
      if (!response.destroyed && !response.writableEnded) {
        const safe = normalizeError(error);
        if (safe.code === 'AUTH_REQUEST_TIMEOUT') response.once('finish', () => request.destroy());
        reply(response, statusFor(safe.code), safe);
      }
    } finally {
      clearTimeout(deadline); request.removeListener('aborted', onAbort); response.removeListener('close', onClose);
      if (input && typeof input === 'object' && !Array.isArray(input)) input.password = '';
      for (const chunk of chunks) chunk.fill(0);
      controller.abort(); busy = false;
    }
    return true;
  };
  return Object.assign(handle, { close: () => sessions.close() });
}
