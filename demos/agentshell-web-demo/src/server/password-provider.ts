import { createHash, randomInt, randomUUID } from 'node:crypto';

export interface PasswordInput { loginIdentifier: string; endUserId: string; password: string }
export interface PasswordOptions { signal?: AbortSignal; deadlineAt?: number; fetchImpl?: typeof fetch }
export interface PasswordResult {
  clientId: 'agent-shell';
  credentials: { loginToken: string; sessionId: string; endUserId: string; loginRegionId: string };
  snapshot: {
    status: 'authenticated'; isLoggedIn: true; hasLogin: true; hasSession: false;
    isPersonal: boolean; accountId: string; aliUid: string; wyId: string; issuer: string;
    endUserId?: string; tenantId?: string; displayName?: string; email?: string; phone?: string;
    loginType: 'enterpriseSso'; loginIdentifier: string; profileRegion?: string;
    tokenObtainedAt: number; credentialStorage: 'processMemory'; credentialOwnership: 'application';
  };
}

const CLIENT_ID = 'agent-shell';
const ISSUER = 'https://appstream-center.cn-shanghai.aliyuncs.com';
const VERSION = '2021-02-20';
const LIMIT = 64 * 1024;
const CONTROL = /[\p{Cc}]/u;
const asciiLower = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase());
const RETRYABLE = new Set(['AUTH_NETWORK_UNAVAILABLE', 'AUTH_REQUEST_TIMEOUT', 'AUTH_RATE_LIMITED', 'AUTH_SERVICE_UNAVAILABLE', 'AUTH_LOGIN_IN_PROGRESS']);

/** Renderer-safe codes mirror the pinned AgentShell auth/error.rs renderer contract. */
const PROVIDER_CODES: Record<string, readonly string[]> = {
  AUTH_SERVICE_UNAVAILABLE: ['ServiceUnavailable', 'InternalError', 'ClientLockedForAliasFailed', 'GetLoginTokenSession.exception', 'GetSsoUserSession.exception', 'REMOTE_VERIFY_LOGIN_TOKEN_EXCEPTION', 'FtSafe.SystemError', 'Huatai.SystemError'],
  AUTH_REGION_NOT_SUPPORTED: ['InvalidDesktopSMClient.notFound', 'QrCodeLoginError.EnvNotMatch'],
  AUTH_SESSION_EXPIRED: ['UnexpectedLoginStage', 'SessionExpired', 'PersonalSsoUserSessionTokenExpired', 'SsoSessionToken.Missing', 'PersonalSsoUserSessionToken.Missing', 'MissingKeepAliveToken', 'ExpiredKeepAliveToken', 'InvalidSession', 'InvalidKeepAliveToken', 'InvalidKeepAliveToken.Empty', 'IllegalLoginToken', 'InvalidParameter.loginToken', 'InvalidParameter.LoginToken', 'InvalidParameter.LoginTokenExpired', 'InvalidParameter.LoginTokenReused', 'NotLoginUser', 'Different.ClientId', 'SessionToken.Invalid', 'ExpiredSessionToken', 'SessionForceQuit', 'NOT_LOGIN'],
  AUTH_DEVICE_NOT_TRUSTED: ['LoginForbidden', 'LoginForbiddenByUser', 'LoginForbiddenByUntrustedDevice', 'LoginForbiddenByUntrustedDevice.Web', 'LoginForbiddenByUntrustedDevice.Mobile', 'LoginForbiddenByDevice'],
  AUTH_LOGIN_FORBIDDEN: ['LoginForbiddenByStatus', 'LoginForbidden.LockedByAdmin', 'KeepAliveLoginForbiddenByAdminPolicy', 'DisableOfficeSiteLoginByAdmin'],
  AUTH_INVALID_INPUT: ['LoginFailed.UuidCanNotBeNull', 'MissingEndUserId.Login', 'EmptyPhoneVerifyCode', 'UnexpectedLoginIdentifier'],
  // Account existence is deliberately collapsed by the original renderer contract.
  AUTH_INVALID_CREDENTIALS: ['AuthorizeFailed', 'AuthorizeFailed.InvalidEndUserId', 'InvalidPassword', 'InvalidCredentials', 'InvalidCredential', 'PhoneIsNotRegistered', 'InvalidEndUserId.Missing', 'InvalidEndUserId.Login', 'MfaUserNotExist'],
  AUTH_ACCOUNT_LOCKED: ['LockedUser', 'LockedPhone', 'FtSafe.UserLocked'],
  AUTH_ACCOUNT_LOCK_IMMINENT: ['PhoneGoingToBeLockedForInvalidLoginAttempt', 'PhoneGoingToBeLockedForInvalidAttempt', 'MfaUserGoingToBeLocked'],
  AUTH_ORGANIZATION_NOT_FOUND: ['InvalidTenantAlias.NotFound', 'InvalidLoginIdentifier', 'TenantAliasNotUnique', 'TenantAliasNotExist', 'InvalidTenantAlias', 'TenantAliasIsNotSet'],
  AUTH_LOGIN_METHOD_DISABLED: ['PhoneLoginIsNotEnabled', 'MfaNotAllowed', 'MfaTypeNotAllowed'],
  AUTH_LOGIN_METHOD_UNSUPPORTED: ['InvalidAdAuthType', 'InvalidDirectoryType'],
  AUTH_VERIFICATION_CODE_EXPIRED: ['ExpiredPhoneVerifyCode', 'ExpiredPhoneVerifyToken', 'ExpiredEmailVerifyCode', 'MfaVerifyCodeDiscarded'],
  AUTH_VERIFICATION_CODE_INVALID: ['InvalidPhoneVerifyCode', 'InvalidEmailVerifyCode', 'MismatchPhoneVerifyToken', 'VerifyInvalidMfaAuthCode', 'InvalidMfaAuthCode', 'FtSafe.OtpInvalid'],
  AUTH_MFA_DEVICE_INVALID: ['InvalidMfaDeviceStatus', 'FtSafe.UserNotBound'],
  AUTH_MFA_DEVICE_LOCKED: ['MfaDeviceLocked', 'MfaDeviceLockedByAdmin', 'MfaBindTooManyRetries', 'FtSafe.TokenLocked'],
  AUTH_MFA_DEVICE_LOCK_IMMINENT: ['MfaDeviceGoingToBeLocked', 'FtSafe.RetryWarning'],
  AUTH_PROVIDER_REJECTED: ['LoginError'],
  AUTH_PASSWORD_POLICY_VIOLATION: ['BAD_NEW_PASSWORD', 'FAILED_TO_CHANGE'],
  AUTH_PASSWORD_RESET_REQUIRED: ['ResetPassword', 'NeedChangePassword', 'PasswordExpired'],
  AUTH_CLIENT_UPDATE_REQUIRED: ['MfaClientNotSupport', 'ForbidByClientVersionForBusiness'],
  AUTH_RATE_LIMITED: ['Throttling.SendPhoneVerifyCode.LimitOneMinute', 'SendPhoneVerifyCode.Throttling', 'ThrottlingSendEmailVerifyCodeLimit'],
  AUTH_MFA_REQUIRED: ['MfaRequired'],
};
const providerMap = new Map(Object.entries(PROVIDER_CODES).flatMap(([code, values]) => values.map(value => [value, code])));
export class PasswordAuthError extends Error {
  readonly kind = 'auth';
  readonly retryable: boolean;
  constructor(readonly code: string) { super(code); this.name = 'PasswordAuthError'; this.retryable = RETRYABLE.has(code); }
}
const fail = (code: string): never => { throw new PasswordAuthError(code); };
function inputIdentifier(value: unknown): string {
  if (typeof value !== 'string') return fail('AUTH_INVALID_INPUT');
  const result = value.trim();
  if (!result || Buffer.byteLength(result) > 256 || CONTROL.test(result)) return fail('AUTH_INVALID_INPUT');
  return result;
}
function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function identifier(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return fail('AUTH_INVALID_RESPONSE');
    return String(value);
  }
  return optionalString(record, key);
}
function mergeIdentifier(a: string | undefined, b: string | undefined): string | undefined {
  if (a && b && a !== b) return fail('AUTH_INVALID_RESPONSE');
  const value = b ?? a;
  if (value?.includes('\0')) return fail('AUTH_INVALID_RESPONSE');
  return value;
}
function validateBusiness(record: Record<string, unknown>, status: number): void {
  const successfulHTTP = status >= 200 && status < 300;
  const diagnostic = Object.hasOwn(record, 'Code') ? record.Code : !successfulHTTP ? record.code : undefined;
  const raw = typeof diagnostic === 'string' ? diagnostic.trim() : undefined;
  if (raw && raw !== '200') {
    const knownCode = providerMap.get(raw);
    if (knownCode) return fail(knownCode);
    // Match the original transport boundary: unknown provider diagnostics do
    // not override a non-success HTTP status or its retry policy.
    if (successfulHTTP) return fail('AUTH_PROVIDER_REJECTED');
  }
  if (successfulHTTP) return;
  return fail(status === 401 ? 'AUTH_INVALID_CREDENTIALS' : status === 403 ? 'AUTH_LOGIN_FORBIDDEN'
    : [408, 504].includes(status) ? 'AUTH_REQUEST_TIMEOUT' : status === 429 ? 'AUTH_RATE_LIMITED'
    : status >= 500 ? 'AUTH_SERVICE_UNAVAILABLE' : 'AUTH_PROVIDER_REJECTED');
}
function isConnectFailure(error: unknown): boolean {
  // Do not replay a password after an HTTP response, read timeout or socket failure
  // that may have reached the identity provider. Only pre-connect failures qualify.
  const cause = (error as { cause?: { code?: string } })?.cause?.code;
  return typeof cause === 'string' && ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(cause);
}
async function readLimited(response: Response, signal: AbortSignal): Promise<Record<string, unknown>> {
  const size = response.headers.get('content-length');
  if (size && /^\d+$/.test(size) && Number(size) > LIMIT) { await response.body?.cancel(); return fail('AUTH_INVALID_RESPONSE'); }
  const reader = response.body?.getReader();
  if (!reader) return fail('AUTH_INVALID_RESPONSE');
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) {
      if (signal.aborted) return fail('AUTH_REQUEST_TIMEOUT');
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > LIMIT) { await reader.cancel(); return fail('AUTH_INVALID_RESPONSE'); }
      chunks.push(next.value);
    }
    const combined = Buffer.concat(chunks, length);
    try {
      const value: unknown = JSON.parse(combined.toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('AUTH_INVALID_RESPONSE');
      return value as Record<string, unknown>;
    } catch { if (!response.ok) return {}; return fail('AUTH_INVALID_RESPONSE'); }
    finally { combined.fill(0); }
  } finally { signal.removeEventListener('abort', abort); for (const chunk of chunks) chunk.fill(0); reader.releaseLock(); }
}

/** Browser Host provider only: no AK/SK, persistence, logging or public proxy endpoint. */
export async function authenticatePassword(input: PasswordInput, options: PasswordOptions = {}): Promise<PasswordResult> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['loginIdentifier', 'endUserId', 'password'].includes(key))) return fail('AUTH_INVALID_INPUT');
  const loginIdentifier = inputIdentifier(input.loginIdentifier), requestedUser = inputIdentifier(input.endUserId);
  if (typeof input.password !== 'string' || !input.password || Buffer.byteLength(input.password) > 4096) return fail('AUTH_INVALID_INPUT');
  const deadlineAt = Math.min(options.deadlineAt ?? Date.now() + 30_000, Date.now() + 30_000);
  if (!Number.isFinite(deadlineAt) || deadlineAt <= Date.now()) return fail('AUTH_REQUEST_TIMEOUT');
  const controller = new AbortController();
  let interrupt!: (reason: PasswordAuthError) => void;
  const interruption = new Promise<never>((_, reject) => { interrupt = reject; });
  void interruption.catch(() => {});
  const bounded = <T>(pending: Promise<T>) => Promise.race([pending, interruption]);
  const abort = () => { interrupt(new PasswordAuthError('AUTH_OPERATION_NOT_ALLOWED')); controller.abort(); };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; interrupt(new PasswordAuthError('AUTH_REQUEST_TIMEOUT')); controller.abort(); }, Math.max(1, deadlineAt - Date.now()));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const call = async (action: 'GetLoginToken' | 'GetUserInfo', form: URLSearchParams): Promise<Record<string, unknown>> => {
    const loginEndpoints = [ISSUER, 'https://appstream-center.cn-shenzhen.aliyuncs.com'];
    if (randomInt(2)) loginEndpoints.reverse();
    const endpoints = action === 'GetUserInfo' ? [ISSUER] : loginEndpoints;
    for (let index = 0; index < endpoints.length; index++) {
      if (controller.signal.aborted || Date.now() >= deadlineAt) return fail(timedOut || !options.signal?.aborted ? 'AUTH_REQUEST_TIMEOUT' : 'AUTH_OPERATION_NOT_ALLOWED');
      const query = new URLSearchParams({ Action: action, Version: VERSION, Format: 'JSON', Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), SignatureNonce: randomUUID().replaceAll('-', '') });
      let response: Response;
      try {
        response = await bounded(fetchImpl(`${endpoints[index]}/?${query}`, { method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: controller.signal }));
      } catch (error) {
        if (controller.signal.aborted) return fail(timedOut || !options.signal?.aborted ? 'AUTH_REQUEST_TIMEOUT' : 'AUTH_OPERATION_NOT_ALLOWED');
        if (index + 1 < endpoints.length && isConnectFailure(error)) continue;
        return fail(isConnectFailure(error) ? 'AUTH_NETWORK_UNAVAILABLE' : 'AUTH_SERVICE_UNAVAILABLE');
      }
      const parsed = await bounded(readLimited(response, controller.signal));
      validateBusiness(parsed, response.status);
      return parsed;
    }
    return fail('AUTH_NETWORK_UNAVAILABLE');
  };
  try {
    const form = new URLSearchParams({ CurrentStage: 'ADPassword', LoginIdentifier: loginIdentifier, EndUserId: requestedUser,
      Password: input.password, ClientId: CLIENT_ID, KeepAlive: 'true', LoginScene: 'COWORK_USER', Uuid: CLIENT_ID });
    let login: Record<string, unknown>;
    try { login = await call('GetLoginToken', form); } finally { form.delete('Password'); }
    const loginToken = optionalString(login, 'LoginToken');
    if (!loginToken || loginToken.length > LIMIT) return fail('AUTH_INVALID_RESPONSE');
    const returnedIdentifier = optionalString(login, 'LoginIdentifier');
    if (returnedIdentifier && asciiLower(returnedIdentifier) !== asciiLower(loginIdentifier)) return fail('AUTH_INVALID_RESPONSE');
    const sessionId = optionalString(login, 'SessionId') ?? '';
    const loginRegionId = optionalString(login, 'LoginRegionId') ?? '';
    let userInfo: Record<string, unknown>;
    try { userInfo = await call('GetUserInfo', new URLSearchParams({ LoginToken: loginToken, SessionId: sessionId, LoginRegionId: loginRegionId })); }
    catch (error) {
      // Match credential_validation -> map_credential_verification_error in the
      // original login use case. Credential checks are not another password step.
      if (controller.signal.aborted || Date.now() >= deadlineAt) throw error;
      const code = error instanceof PasswordAuthError ? error.code : 'AUTH_SERVICE_UNAVAILABLE';
      if (['AUTH_INVALID_CREDENTIALS', 'AUTH_SESSION_EXPIRED', 'AUTH_REQUIRED'].includes(code)) return fail('AUTH_INVALID_CREDENTIALS');
      if (['AUTH_NETWORK_UNAVAILABLE', 'AUTH_REQUEST_TIMEOUT', 'AUTH_RATE_LIMITED', 'AUTH_SERVICE_UNAVAILABLE', 'AUTH_UNKNOWN'].includes(code)) return fail('AUTH_SERVICE_UNAVAILABLE');
      return fail('AUTH_INVALID_RESPONSE');
    }
    const aliUid = mergeIdentifier(identifier(login, 'AliUid'), identifier(userInfo, 'AliUid'));
    const wyId = mergeIdentifier(optionalString(login, 'WyId'), optionalString(userInfo, 'WyId'));
    const endUserId = mergeIdentifier(optionalString(login, 'EndUserId') ?? requestedUser, optionalString(userInfo, 'EndUserId'));
    // Match the original realm fallback before authoritative claim merging.
    const realm = 'realm_' + createHash('sha256').update(ISSUER).update('\0').update(asciiLower(loginIdentifier)).digest('hex');
    const tenantId = mergeIdentifier(identifier(login, 'TenantId') ?? realm, identifier(userInfo, 'TenantId'));
    const edition = userInfo.IsPersonal;
    if (!aliUid || !wyId || !endUserId || (edition != null && typeof edition !== 'boolean')) return fail('AUTH_INVALID_RESPONSE');
    // SDK imported-login credentials require a real SessionId. A provider response
    // missing it cannot establish this browser SDK session even if native can retain it.
    if (!sessionId || sessionId.length > 4096 || endUserId.length > 256 || loginRegionId.length > 256) return fail('AUTH_INVALID_RESPONSE');
    if (controller.signal.aborted || Date.now() >= deadlineAt) return fail(timedOut || !options.signal?.aborted ? 'AUTH_REQUEST_TIMEOUT' : 'AUTH_OPERATION_NOT_ALLOWED');
    const accountId = 'acct_' + createHash('sha256').update(ISSUER).update('\0').update(aliUid).update('\0').update(wyId).digest('hex');
    const displayName = optionalString(userInfo, 'NickName') ?? optionalString(login, 'NickName');
    const email = optionalString(userInfo, 'Email'), phone = optionalString(userInfo, 'Phone');
    const profileRegion = optionalString(login, 'ProfileRegion');
    return { clientId: CLIENT_ID, credentials: { loginToken, sessionId, endUserId, loginRegionId }, snapshot: {
      // Native hasSession means a separate SessionToken credential. POP SessionId
      // belongs to this LoginToken and must not hide original password sign-out UI.
      status: 'authenticated', isLoggedIn: true, hasLogin: true, hasSession: false, isPersonal: edition === true,
      accountId, aliUid, wyId, issuer: ISSUER, endUserId, tenantId,
      ...(displayName ? { displayName } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}),
      loginType: 'enterpriseSso', loginIdentifier: returnedIdentifier ?? loginIdentifier,
      ...(profileRegion ? { profileRegion } : {}), tokenObtainedAt: Date.now(),
      credentialStorage: 'processMemory', credentialOwnership: 'application',
    } };
  } catch (error) {
    if (error instanceof PasswordAuthError) throw error;
    if (controller.signal.aborted || Date.now() >= deadlineAt) return fail(timedOut || !options.signal?.aborted ? 'AUTH_REQUEST_TIMEOUT' : 'AUTH_OPERATION_NOT_ALLOWED');
    return fail('AUTH_SERVICE_UNAVAILABLE');
  } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); controller.abort(); }
}
