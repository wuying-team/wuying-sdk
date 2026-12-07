import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { acquireRuntimeTestAuthCode, readRuntimeTestAuth } from './support/runtime-auth';
import { buildCanonicalQueryString, percentEncode } from '../src/internal/integrate/cloudapi/pop-signer';

afterEach(() => vi.unstubAllGlobals());
describe('Runtime test auth environment wiring (no real credentials or network)', () => {
  const env = { ECD_QUANXI_AK: 'fixture-ak', ECD_QUANXI_SK: 'fixture-sk', WUYING_END_USER_ID: 'fixture-user' };
  it('reads the designated variable names and signs GetAuthCode for the specified user', async () => {
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const params = Object.fromEntries(new URLSearchParams(String(init?.body)));
      expect(params.Action).toBe('GetAuthCode');
      expect(params.Version).toBe('2021-02-18');
      expect(params.AccessKeyId).toBe('fixture-ak');
      expect(params.EndUserId).toBe('fixture-user');
      expect(params.TokenType).toBe('LoginToken');
      expect(params).not.toHaveProperty('AutoCreateUser');
      expect(params).not.toHaveProperty('Policy');
      expect(String(init?.body)).not.toContain('fixture-sk');
      const { Signature, ...unsigned } = params;
      const canonical = 'POST&' + percentEncode('/') + '&' + percentEncode(buildCanonicalQueryString(unsigned));
      expect(Signature).toBe(createHmac('sha1', 'fixture-sk&').update(canonical).digest('base64'));
      return new Response(JSON.stringify({ AuthModel: { AuthCode: 'fixture-auth-code' } }));
    });
    vi.stubGlobal('fetch', fetch);
    expect(await acquireRuntimeTestAuthCode(readRuntimeTestAuth(env), 'https://example.invalid')).toBe('fixture-auth-code');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not require AK/SK when an explicit authCode is supplied', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect(await acquireRuntimeTestAuthCode(readRuntimeTestAuth({ WUYING_AUTH_CODE: 'provided-code' }), 'https://example.invalid')).toBe('provided-code');
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(['ECD_QUANXI_AK', 'ECD_QUANXI_SK', 'WUYING_END_USER_ID'])('fails preflight without %s and does not infer another identity', key => {
    const input = { ...env, [key]: '' };
    expect(() => readRuntimeTestAuth(input)).toThrow('Missing environment variable: ' + key);
  });
  it('does not expose a service response that reflects credentials', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fixture-ak fixture-sk', { status: 403 })));
    const error = await acquireRuntimeTestAuthCode(readRuntimeTestAuth(env), 'https://example.invalid').catch(error => error);
    expect(String(error)).not.toContain('fixture-ak');
    expect(String(error)).not.toContain('fixture-sk');
    expect(error.cause).toBeUndefined();
  });
});
