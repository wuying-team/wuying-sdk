import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error standalone server module
import { createAuthSessions as makeSessions } from '../../scripts/auth-sessions.mjs';
import { readdirSync, existsSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const hosts: any[] = [];
function createAuthSessions(options: any) { const host = makeSessions(options); hosts.push(host); return host; }
afterEach(() => hosts.splice(0).forEach(h => h.close()));
function fixture(cookie?: string) {
  const headers: Record<string, string> = {};
  return { request: { headers: { cookie } }, headers, response: { setHeader: (k: string, v: string) => { headers[k] = v; } } };
}
describe('bounded encrypted application sessions', () => {
  it('writes only private authenticated ciphertext and fails closed on tampering', () => {
    const host = createAuthSessions({ port: 3016 }), f = fixture();
    const lease = host.ensure(f.request, f.response), child = fixture(f.headers['Set-Cookie'].split(';')[0]);
    const value = { credentials: { loginToken: 'fixture-secret-never-plaintext' } };
    host.commit(child.request, lease, value);
    const directory = readdirSync(tmpdir()).filter(n => n.startsWith('agentshell-auth-')).map(n => path.join(tmpdir(), n)).find(n => existsSync(path.join(n, lease.key)))!;
    const file = path.join(directory, lease.key), bytes = readFileSync(file);
    expect(statSync(directory).mode & 0o777).toBe(0o700); expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(bytes.includes(Buffer.from(value.credentials.loginToken))).toBe(false);
    expect(host.read(child.request)).toEqual(value);
    bytes[bytes.length - 1] ^= 1; writeFileSync(file, bytes);
    expect(host.read(child.request)).toBeUndefined(); expect(existsSync(file)).toBe(false);
    host.close(); expect(existsSync(directory)).toBe(false);
  });
  it('uses opaque host cookies and isolates clients and ports', () => {
    const host = createAuthSessions({ port: 3016 }), first = fixture(), second = fixture();
    const lease = host.ensure(first.request, first.response);
    const cookie = first.headers['Set-Cookie'];
    expect(cookie).toMatch(/^agentshell_demo_3016=[0-9a-f]{64}; Path=\/api\/auth; HttpOnly; SameSite=Strict; Max-Age=28800$/);
    const child = fixture(cookie.split(';')[0]);
    host.commit(child.request, lease, { credentials: 'fixture-only' });
    expect(host.read(child.request)).toEqual({ credentials: 'fixture-only' });
    expect(host.ensure(second.request, second.response)).not.toBe(lease);
    expect(host.lookup(fixture(cookie.split(';')[0] + '; ' + cookie.split(';')[0]).request)).toBeUndefined();
    expect(createAuthSessions({ port: 3021 }).lookup(child.request)).toBeUndefined();
    expect(cookie).not.toContain('fixture-only');
  });
  it('bounds capacity, expires without sliding renewal, and rejects late publication', () => {
    let now = 0;
    const host = createAuthSessions({ port: 3016, now: () => now, ttlMs: 1000, limit: 1 });
    const f = fixture(), lease = host.ensure(f.request, f.response), child = fixture(f.headers['Set-Cookie'].split(';')[0]);
    expect(() => host.ensure(fixture().request, fixture().response)).toThrow();
    now = 999; expect(host.ensure(child.request, child.response)).toBe(lease);
    now = 1000; expect(host.lookup(child.request)).toBeUndefined();
    expect(() => host.commit(child.request, lease, {})).toThrow();
    expect(host.ensure(fixture().request, fixture().response)).toBeTruthy();
  });
  it('logout clears its cookie and invalidates a captured in-flight lease', () => {
    const host = createAuthSessions({ port: 3016 }), f = fixture();
    const lease = host.ensure(f.request, f.response), child = fixture(f.headers['Set-Cookie'].split(';')[0]);
    host.revoke(child.request, child.response);
    expect(child.headers['Set-Cookie']).toContain('Max-Age=0');
    expect(host.lookup(child.request)).toBeUndefined();
    expect(() => host.commit(child.request, lease, {})).toThrow();
  });
});
