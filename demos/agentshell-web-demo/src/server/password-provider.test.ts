import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticatePassword } from './password-provider';

const issuer = 'https://appstream-center.cn-shanghai.aliyuncs.com';
const input = { loginIdentifier: ' tenant.example ', endUserId: ' alice ', password: '  exact password  ' };
const login = { LoginToken: 'fixture-login-token', SessionId: 'fixture-session', LoginRegionId: '', LoginIdentifier: 'TENANT.EXAMPLE',
  AliUid: '100', WyId: 'wy-alice', EndUserId: 'alice', TenantId: 'tenant-a', NickName: 'old-name' };
const user = { AliUid: '100', WyId: 'wy-alice', EndUserId: 'alice', TenantId: 'tenant-a', NickName: 'Alice', Email: ' alice@example.test ', IsPersonal: false };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const fetcher = (a: unknown = login, b: unknown = user) => vi.fn<typeof fetch>().mockResolvedValueOnce(json(a)).mockResolvedValueOnce(json(b));
afterEach(() => vi.useRealTimers());

describe('original Shell password identity protocol', () => {
  it('uses the original closed forms and verified account hash without modifying password', async () => {
    const fetchImpl = fetcher(); const result = await authenticatePassword(input, { fetchImpl });
    expect(result.clientId).toBe('agent-shell');
    expect(result.credentials).toEqual({ loginToken: login.LoginToken, sessionId: login.SessionId, endUserId: 'alice', loginRegionId: '' });
    expect(result.snapshot).toMatchObject({ status: 'authenticated', isPersonal: false, aliUid: '100', wyId: 'wy-alice', displayName: 'Alice', email: 'alice@example.test', credentialStorage: 'processMemory' });
    expect(result.snapshot.accountId).toBe('acct_' + createHash('sha256').update(issuer + '\0' + '100' + '\0' + 'wy-alice').digest('hex'));
    expect(result.snapshot).not.toHaveProperty('authEpoch');
    expect(result.snapshot).toMatchObject({ hasLogin: true, hasSession: false });
    expect(JSON.stringify(result.snapshot)).not.toMatch(/fixture-login-token|fixture-session|exact password/);
    const [first, second] = fetchImpl.mock.calls;
    const loginUrl = new URL(String(first[0]));
    expect([issuer, 'https://appstream-center.cn-shenzhen.aliyuncs.com']).toContain(loginUrl.origin);
    expect(loginUrl.searchParams.get('Action')).toBe('GetLoginToken'); expect(loginUrl.searchParams.get('Version')).toBe('2021-02-20');
    expect(Object.fromEntries(new URLSearchParams(first[1]!.body as string))).toEqual({ CurrentStage: 'ADPassword', LoginIdentifier: 'tenant.example', EndUserId: 'alice', Password: input.password, ClientId: 'agent-shell', KeepAlive: 'true', LoginScene: 'COWORK_USER', Uuid: 'agent-shell' });
    expect(new URL(String(second[0])).origin).toBe(issuer);
    expect(new URL(String(second[0])).searchParams.get('Action')).toBe('GetUserInfo');
    expect(Object.fromEntries(new URLSearchParams(second[1]!.body as string))).toEqual({ LoginToken: login.LoginToken, SessionId: login.SessionId, LoginRegionId: '' });
    for (const [, options] of [first, second]) expect(options).toMatchObject({ method: 'POST', redirect: 'error' });
  });
  it('matches the original realm fallback, and never guesses a conflicting tenant', async () => {
    const { TenantId: _loginTenant, ...withoutTenant } = login;
    const { TenantId: _userTenant, ...withoutUserTenant } = user;
    const result = await authenticatePassword(input, { fetchImpl: fetcher(withoutTenant, withoutUserTenant) });
    expect(result.snapshot.tenantId).toBe('realm_' + createHash('sha256').update(issuer + '\0tenant.example').digest('hex'));
    await expect(authenticatePassword(input, { fetchImpl: fetcher(withoutTenant, user) })).rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
  });
  it('uses the original ASCII-only organization case normalization', async () => {
    const candidate = { ...input, loginIdentifier: 'TENANT.Ä' };
    const { TenantId: _loginTenant, ...withoutTenant } = login;
    const { TenantId: _userTenant, ...withoutUserTenant } = user;
    const fetchImpl = fetcher({ ...withoutTenant, LoginIdentifier: 'tenant.Ä' }, withoutUserTenant);
    const accepted = await authenticatePassword(candidate, { fetchImpl });
    expect(accepted.snapshot.tenantId).toBe('realm_' + createHash('sha256').update(issuer + '\0tenant.Ä').digest('hex'));
    await expect(authenticatePassword(candidate, { fetchImpl: fetcher({ ...withoutTenant, LoginIdentifier: 'tenant.ä' }, withoutUserTenant) }))
      .rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
  });
  it.each(['AliUid', 'WyId', 'EndUserId', 'TenantId'])('rejects immutable %s disagreement', async field => {
    await expect(authenticatePassword(input, { fetchImpl: fetcher(login, { ...user, [field]: 'different' }) }))
      .rejects.toMatchObject({ kind: 'auth', code: 'AUTH_INVALID_RESPONSE' });
  });
  it.each([undefined, null, false, true])('preserves current verified edition %j', async edition => {
    const result = await authenticatePassword(input, { fetchImpl: fetcher(login, { ...user, IsPersonal: edition }) });
    expect(result.snapshot.isPersonal).toBe(edition === true);
  });
  it.each(['false', 1, {}, []])('rejects invalid edition %j', async edition => {
    await expect(authenticatePassword(input, { fetchImpl: fetcher(login, { ...user, IsPersonal: edition }) }))
      .rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
  });
  it.each([
    ['InvalidPassword', 'AUTH_INVALID_CREDENTIALS'], ['PhoneIsNotRegistered', 'AUTH_INVALID_CREDENTIALS'],
    ['InvalidEndUserId.Login', 'AUTH_INVALID_CREDENTIALS'], ['MfaUserNotExist', 'AUTH_INVALID_CREDENTIALS'],
    ['MfaRequired', 'AUTH_MFA_REQUIRED'], ['LockedUser', 'AUTH_ACCOUNT_LOCKED'],
    ['PhoneGoingToBeLockedForInvalidAttempt', 'AUTH_ACCOUNT_LOCK_IMMINENT'],
    ['VerifyInvalidMfaAuthCode', 'AUTH_VERIFICATION_CODE_INVALID'], ['ExpiredEmailVerifyCode', 'AUTH_VERIFICATION_CODE_EXPIRED'],
    ['MfaDeviceLocked', 'AUTH_MFA_DEVICE_LOCKED'], ['MfaClientNotSupport', 'AUTH_CLIENT_UPDATE_REQUIRED'],
    ['InvalidTenantAlias.NotFound', 'AUTH_ORGANIZATION_NOT_FOUND'], ['LoginForbiddenByUntrustedDevice.Web', 'AUTH_DEVICE_NOT_TRUSTED'],
    ['PasswordExpired', 'AUTH_PASSWORD_RESET_REQUIRED'], ['FutureCode', 'AUTH_PROVIDER_REJECTED'],
  ])('maps %s without forwarding provider details', async (providerCode, expected) => {
    const fetchImpl = fetcher({ Code: providerCode, Message: 'secret password and raw provider body', LoginToken: 'never-return' });
    await expect(authenticatePassword(input, { fetchImpl })).rejects.toMatchObject({ kind: 'auth', code: expected, retryable: false });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it('does not install a session for an MFA/challenge response missing LoginToken', async () => {
    await expect(authenticatePassword(input, { fetchImpl: fetcher({ CurrentStage: 'Mfa' }) })).rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
  });
  it.each([
    ['InvalidSession', 'AUTH_INVALID_CREDENTIALS'], ['ServiceUnavailable', 'AUTH_SERVICE_UNAVAILABLE'],
    ['MfaRequired', 'AUTH_INVALID_RESPONSE'], ['FutureCode', 'AUTH_INVALID_RESPONSE'],
  ])('maps GetUserInfo %s through the original credential-verification boundary', async (providerCode, expected) => {
    await expect(authenticatePassword(input, { fetchImpl: fetcher(login, { Code: providerCode, Message: 'private verification response' }) }))
      .rejects.toMatchObject({ code: expected });
  });
  it('bounds inputs by UTF-8 bytes and rejects unknown policy/endpoint fields', async () => {
    const fetchImpl = vi.fn();
    for (const candidate of [{ ...input, loginIdentifier: '中'.repeat(86) }, { ...input, password: '中'.repeat(1366) },
      { ...input, endUserId: 'alice\nadmin' }, { ...input, endpoint: 'https://attacker.invalid' }, { ...input, password: '' }]) {
      await expect(authenticatePassword(candidate, { fetchImpl })).rejects.toMatchObject({ code: 'AUTH_INVALID_INPUT' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('caps both announced and streamed upstream responses at 64 KiB', async () => {
    const declared = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { headers: { 'content-length': '65537' } }));
    await expect(authenticatePassword(input, { fetchImpl: declared })).rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
    const streamed = vi.fn<typeof fetch>().mockResolvedValue(new Response(' '.repeat(65537)));
    await expect(authenticatePassword(input, { fetchImpl: streamed })).rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
  });
  it('maps non-JSON HTTP service failure without leaking the response', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('private provider diagnostics', { status: 503 }));
    await expect(authenticatePassword(input, { fetchImpl })).rejects.toMatchObject({ code: 'AUTH_SERVICE_UNAVAILABLE', retryable: true });
  });
  it.each([
    [503, 'AUTH_SERVICE_UNAVAILABLE', true],
    [429, 'AUTH_RATE_LIMITED', true],
    [401, 'AUTH_INVALID_CREDENTIALS', false],
  ])('keeps the original HTTP fallback for unknown provider codes (%s)', async (status, code, retryable) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ Code: 'FutureCode', Message: 'private response' }, status as number));
    await expect(authenticatePassword(input, { fetchImpl })).rejects.toMatchObject({ kind: 'auth', code, retryable });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it('matches lowercase provider diagnostics only on the original non-success HTTP boundary', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(json({ code: 'InvalidPassword' }, 400));
    await expect(authenticatePassword(input, { fetchImpl })).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS', retryable: false });
    await expect(authenticatePassword(input, { fetchImpl: fetcher({ code: 'InvalidPassword' }) }))
      .rejects.toMatchObject({ code: 'AUTH_INVALID_RESPONSE' });
  });
  it('switches official login candidates only after a proven pre-connect failure', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))
      .mockResolvedValueOnce(json(login)).mockResolvedValueOnce(json(user));
    await authenticatePassword(input, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(new URL(String(fetchImpl.mock.calls[0][0])).origin).not.toBe(new URL(String(fetchImpl.mock.calls[1][0])).origin);
    const ambiguous = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(authenticatePassword(input, { fetchImpl: ambiguous })).rejects.toMatchObject({ code: 'AUTH_SERVICE_UNAVAILABLE' });
    expect(ambiguous).toHaveBeenCalledOnce();
  });
  it('enforces the same total deadline even when fetch ignores cancellation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const pending = authenticatePassword(input, { fetchImpl, deadlineAt: 30_000 });
    const checked = expect(pending).rejects.toMatchObject({ code: 'AUTH_REQUEST_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(30_000); await checked;
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it('fences external cancellation while an upstream promise is unresolved', async () => {
    const signal = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const pending = authenticatePassword(input, { fetchImpl, signal: signal.signal });
    const checked = expect(pending).rejects.toMatchObject({ code: 'AUTH_OPERATION_NOT_ALLOWED' });
    signal.abort(); await checked;
  });
});
