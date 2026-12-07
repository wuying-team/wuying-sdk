import { parseAuthSessionSnapshot, type AuthSessionSnapshot } from '../../.cache/shell/src/lib/auth-client';
import { configureSDK, disconnectSDK, getSDKConnectionSnapshot, UNHANDLED } from '../sdk/sdk-bridge';
import { emit } from './events';

type SDKSnapshot = ReturnType<typeof getSDKConnectionSnapshot>;
interface Dependencies {
  fetch: typeof fetch;
  configure: typeof configureSDK;
  disconnect: typeof disconnectSDK;
  snapshot(): SDKSnapshot;
  publish(snapshot: AuthSessionSnapshot): void;
  navigate(authenticated: boolean): void;
}
const failure = (code: string, retryable = false) => ({ kind: 'auth', code, retryable });

/** Implements the existing native auth command contract. Original AuthProvider, login
 * recommendation, form, error parser and mutation fences run without aliases or changes. */
export class BrowserAuthHost {
  private verified?: AuthSessionSnapshot;
  private pending?: AbortController;
  private generation = 0;
  private restoreAttempted = false;
  private restoring?: Promise<AuthSessionSnapshot>;
  private closing?: Promise<AuthSessionSnapshot>;
  private revocationUnconfirmed = false;
  constructor(private readonly deps: Dependencies) {}

  session(): AuthSessionSnapshot {
    const sdk = this.deps.snapshot();
    if (this.verified && sdk.status === 'authenticated' && this.verified.authEpoch === sdk.authEpoch) return { ...this.verified };
    return { status: 'signedOut', isLoggedIn: false, hasLogin: false, hasSession: false,
      authEpoch: sdk.authEpoch, credentialStorage: 'processMemory', credentialOwnership: 'application' };
  }

  private async config(signal?: AbortSignal) {
    const response = await this.deps.fetch('/api/auth/config', {
      headers: { 'X-Demo-Request': 'password-config-v1' }, credentials: 'same-origin', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw failure('AUTH_SERVICE_UNAVAILABLE', true);
    const config = await response.json();
    if (config.mode !== 'enterprisePassword' || config.clientId !== 'agent-shell' || typeof config.nonce !== 'string') {
      throw failure('AUTH_LOGIN_METHOD_UNSUPPORTED');
    }
    return config;
  }
  private async accept(result: any, current: () => void): Promise<AuthSessionSnapshot> {
    const credential = result.credentials;
    if (result.clientId !== 'agent-shell' || !credential ||
        ['loginToken', 'sessionId', 'endUserId'].some(key => typeof credential[key] !== 'string' || !credential[key]) ||
        typeof credential.loginRegionId !== 'string' || result.snapshot?.endUserId !== credential.endUserId) {
      throw failure('AUTH_INVALID_RESPONSE');
    }
    // Only GetUserInfo-verified claims from the bounded local identity transport enter
    // this projection. Parsing drops unknown fields; SDK and the application Host retain secrets.
    const candidate = parseAuthSessionSnapshot({ ...result.snapshot, authEpoch: 1 });
    if (!candidate.isLoggedIn) throw failure('AUTH_INVALID_RESPONSE');
    await this.deps.configure({ loginToken: credential.loginToken, sessionId: credential.sessionId,
      endUserId: credential.endUserId, loginRegionId: credential.loginRegionId }, 'agent-shell');
    current();
    const sdk = this.deps.snapshot();
    if (sdk.status !== 'authenticated' || sdk.authEpoch <= 0) throw failure('AUTH_INVALID_RESPONSE');
    this.verified = { ...candidate, authEpoch: sdk.authEpoch };
    this.revocationUnconfirmed = false;
    this.deps.navigate(true);
    this.deps.publish(this.session());
    return this.session();
  }

  /** Coalesced restore happens before the unchanged Shell entry mounts. The SDK
   * must authenticate the imported session again before any principal is published. */
  async getSession(): Promise<AuthSessionSnapshot> {
    if (this.revocationUnconfirmed) throw failure('AUTH_SERVICE_UNAVAILABLE', true);
    if (this.restoring) return this.restoring;
    if (this.session().isLoggedIn || this.restoreAttempted || this.closing) return this.session();
    this.restoring = this.restore();
    try { return await this.restoring; } finally { this.restoring = undefined; }
  }
  private async restore(): Promise<AuthSessionSnapshot> {
    if (this.pending) return this.session();
    this.restoreAttempted = true;
    const controller = new AbortController(), generation = ++this.generation;
    this.pending = controller;
    const current = () => { if (controller.signal.aborted || generation !== this.generation) throw failure('AUTH_OPERATION_NOT_ALLOWED'); };
    try {
      const config = await this.config(controller.signal); current();
      const response = await this.deps.fetch('/api/auth/session', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        headers: { 'X-Demo-Request': 'session-v1', 'X-Demo-Nonce': config.nonce } });
      if (!response.ok) throw failure('AUTH_SERVICE_UNAVAILABLE', true);
      const value = await response.json(); current();
      if (value.authenticated === false) return this.session();
      if (value.authenticated !== true) throw failure('AUTH_INVALID_RESPONSE');
      return await this.accept(value.result, current);
    } catch {
      if (generation === this.generation) { this.verified = undefined; await this.deps.disconnect(); }
      return this.session();
    } finally { if (this.pending === controller) this.pending = undefined; }
  }
  async signIn(input: Record<string, unknown>): Promise<AuthSessionSnapshot> {
    if (this.pending || this.closing) throw failure('AUTH_LOGIN_IN_PROGRESS');
    const controller = new AbortController(), generation = ++this.generation;
    this.pending = controller; this.restoreAttempted = true;
    const current = () => {
      if (controller.signal.aborted || generation !== this.generation) throw failure('AUTH_OPERATION_NOT_ALLOWED');
    };
    try {
      if (Object.keys(input).some(key => !['loginIdentifier', 'endUserId', 'password'].includes(key)) ||
          ['loginIdentifier', 'endUserId', 'password'].some(key => typeof input[key] !== 'string' || !input[key])) {
        throw failure('AUTH_INVALID_INPUT');
      }
      const config = await this.config(controller.signal);
      current();
      const response = await this.deps.fetch('/api/auth/password', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Demo-Request': 'password-v1', 'X-Demo-Nonce': config.nonce },
        body: JSON.stringify(input),
      });
      const result = await response.json();
      current();
      if (!response.ok) {
        // The original auth-client performs the closed error vocabulary validation.
        throw result && typeof result === 'object' ? { kind: result.kind, code: result.code, retryable: result.retryable === true }
          : failure('AUTH_SERVICE_UNAVAILABLE', true);
      }
      return await this.accept(result, current);
    } catch (error) {
      if (generation === this.generation) {
        this.verified = undefined;
        await this.deps.disconnect();
      }
      if (controller.signal.aborted || generation !== this.generation) throw failure('AUTH_OPERATION_NOT_ALLOWED');
      if (error && typeof error === 'object' && 'kind' in error && error.kind === 'auth') throw error;
      throw failure('AUTH_SERVICE_UNAVAILABLE', true);
    } finally { if (this.pending === controller) this.pending = undefined; }
  }

  async signOut(): Promise<AuthSessionSnapshot> {
    if (this.closing) return this.closing;
    this.closing = this.revoke();
    try { return await this.closing; } finally { this.closing = undefined; }
  }
  private async revoke(): Promise<AuthSessionSnapshot> {
    this.revocationUnconfirmed = true;
    this.generation++; this.restoreAttempted = true;
    this.pending?.abort(); this.pending = undefined; this.verified = undefined;
    let revoked = false;
    try {
      const signal = AbortSignal.timeout(30_000), config = await this.config(signal);
      const response = await this.deps.fetch('/api/auth/logout', { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal,
        headers: { 'X-Demo-Request': 'logout-v1', 'X-Demo-Nonce': config.nonce } });
      revoked = response.ok && (await response.json()).signedOut === true;
    } catch {
      throw failure('AUTH_SERVICE_UNAVAILABLE', true);
    } finally {
      await this.deps.disconnect();
    }
    if (!revoked) throw failure('AUTH_SERVICE_UNAVAILABLE', true);
    this.revocationUnconfirmed = false;
    this.deps.navigate(false); this.deps.publish(this.session());
    return this.session();
  }
  async invoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (command) {
      case 'get_auth_session': return this.getSession();
      case 'sign_in_with_enterprise_password': return this.signIn(args);
      case 'sign_out': return this.signOut();
      case 'sign_in_with_oauth':
      case 'sign_in_with_developer_token':
      case 'refresh_auth_session': throw failure('AUTH_LOGIN_METHOD_UNSUPPORTED');
      case 'cancel_oauth_sign_in': return undefined;
      default: return UNHANDLED;
    }
  }
}

export function navigateBrowserAuth(authenticated: boolean): void {
  document.documentElement.dataset.windowLabel = authenticated ? 'main' : 'web';
  // The original listener defaults untargeted events to main. After handoff the
  // current browser renderer is web, so it must be the explicit event target.
  if (!authenticated) emit('shell:navigate', { path: '/login', targetWindowLabel: 'web' });
}

const auth = new BrowserAuthHost({
  fetch: (...args) => fetch(...args), configure: configureSDK, disconnect: disconnectSDK,
  snapshot: getSDKConnectionSnapshot,
  publish: snapshot => emit('base_context:current-user:changed', { authEpoch: snapshot.authEpoch }),
  navigate: navigateBrowserAuth,
});
export const invokeBrowserAuth = (command: string, args?: Record<string, unknown>) => auth.invoke(command, args);
export const getBrowserAuthSession = () => auth.session();

export const restoreBrowserAuthSession = () => auth.getSession();
