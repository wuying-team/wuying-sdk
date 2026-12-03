import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdtempSync, chmodSync, writeFileSync, readFileSync, lstatSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Application credential transport store. SDK owns validation and business state.
 * Private files hold only AES-GCM ciphertext; the key dies with this server. */
export function createAuthSessions({ port, now = Date.now, ttlMs = 8 * 60 * 60_000, limit = 32 }) {
  const name = `agentshell_demo_${port}`, entries = new Map(), secret = randomBytes(32);
  let directory, closed = false;
  const file = row => path.join(directory, row.key);
  const remove = row => { entries.delete(row.key); if (directory) rmSync(file(row), { force: true }); };
  const prune = () => { for (const row of entries.values()) if (row.until <= now()) remove(row); };
  const timer = setInterval(() => { try { prune(); } catch { /* Expiry admission still fails closed. */ } }, 60_000);
  timer.unref();
  const cookie = request => {
    const matches = String(request.headers.cookie || '').split(';').map(x => x.trim()).filter(x => x.startsWith(name + '='));
    if (matches.length !== 1) return undefined;
    const key = matches[0].slice(name.length + 1);
    return /^[0-9a-f]{64}$/.test(key) ? key : undefined;
  };
  const lookup = request => { if (closed) return undefined; prune(); const key = cookie(request); return key ? entries.get(key) : undefined; };
  const aad = row => Buffer.from(`${port}:${row.key}:${row.until}`);
  const setCookie = (response, value, age) => response.setHeader('Set-Cookie', `${name}=${value}; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=${age}`);
  return {
    lookup,
    ensure(request, response) {
      if (closed) throw { kind: 'auth', code: 'AUTH_SERVICE_UNAVAILABLE' };
      let row = lookup(request);
      if (row) return row;
      if (entries.size >= limit) throw { kind: 'auth', code: 'AUTH_SERVICE_UNAVAILABLE' };
      const key = randomBytes(32).toString('hex');
      row = { key, until: now() + ttlMs, committed: false };
      entries.set(key, row); setCookie(response, key, Math.floor(ttlMs / 1000)); return row;
    },
    commit(request, row, value) {
      if (!row || lookup(request) !== row) throw { kind: 'auth', code: 'AUTH_OPERATION_NOT_ALLOWED' };
      if (!directory) { directory = mkdtempSync(path.join(tmpdir(), 'agentshell-auth-')); chmodSync(directory, 0o700); }
      const plaintext = Buffer.from(JSON.stringify(value));
      try {
        if (plaintext.length > 64 * 1024) throw Error('Invalid credential record');
        const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secret, nonce);
        cipher.setAAD(aad(row));
        const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const temporary = file(row) + '.' + randomBytes(8).toString('hex');
        try {
          writeFileSync(temporary, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]), { mode: 0o600, flag: 'wx' });
          renameSync(temporary, file(row));
        } finally { rmSync(temporary, { force: true }); }
        row.committed = true;
      } finally { plaintext.fill(0); }
    },
    read(request) {
      const row = lookup(request);
      if (!row?.committed) return undefined;
      let plaintext;
      try {
        const info = lstatSync(file(row));
        if (!info.isFile() || info.size > 64 * 1024 + 28 || (info.mode & 0o077) !== 0) throw Error('Invalid credential file');
        const bytes = readFileSync(file(row)), decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
        decipher.setAAD(aad(row)); decipher.setAuthTag(bytes.subarray(12, 28));
        plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
        return JSON.parse(plaintext.toString('utf8'));
      } catch { remove(row); return undefined; }
      finally { plaintext?.fill(0); }
    },
    revoke(request, response) {
      const row = lookup(request); if (row) remove(row);
      setCookie(response, '', 0);
    },
    close() {
      closed = true; clearInterval(timer); entries.clear(); secret.fill(0);
      if (directory) rmSync(directory, { recursive: true, force: true });
    },
  };
}
