/**
 * AuthCode 凭证实现
 * 对应 Go 版本: internal/auth/auth_code.go
 */

import { Credential, AuthType, PermissionLevel, ExecutionContext } from '../../model/credential';
import { AnonymousClient } from '../integrate/cloudapi/anonymous-client';
import { Logger } from '../../config/config';

export class AuthCodeCredential implements Credential {
  // 保留类名和 getter，兼容旧 Demo；实际入口通过 type() 区分。
  private importedLogin = false;
  private loginRegionId = '';
  private refreshPromise: Promise<void> | null = null;
  private disposed = false;
  private loginRevision = 0;
  private authCode: string;
  private clientId: string;
  private _sessionId: string = '';
  private _endUserId: string = '';
  private _loginToken: string = '';
  private _expiresAt: Date | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private anonymousClient: AnonymousClient;
  private logger: Logger;
  private refreshInterval: number;
  private isReady: boolean = false;
  private readyPromise: Promise<void>;
  private readyResolver: (() => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  private loginTokenDefaultExpiry: number; // 默认过期时间（毫秒）
  
  // Token refresher 回调（与 Go 版本一致）
  private tokenRefresher: ((context: ExecutionContext, authCode: string) => Promise<{
    sessionId: string;
    endUserId: string;
    loginToken: string;
  }>) | null = null;
  
  private loginTokenRefresher: ((
    context: ExecutionContext,
    sessionId: string,
    endUserId: string,
    loginToken: string
  ) => Promise<string>) | null = null;

  constructor(
    authCode: string,
    clientId: string,
    anonymousClient: AnonymousClient,
    logger: Logger,
    refreshInterval: number = 30 * 60 * 1000,
    loginTokenDefaultExpiry: number = 2 * 60 * 60 * 1000,
    initialLogin?: { sessionId: string; endUserId: string; loginToken: string },
    loginRegionId: string = ''
  ) {
    this.authCode = authCode;
    this.clientId = clientId;
    this.anonymousClient = anonymousClient;
    this.logger = logger;
    this.refreshInterval = refreshInterval;
    this.loginTokenDefaultExpiry = loginTokenDefaultExpiry;
    this.loginRegionId = loginRegionId;

    // 创建一个 Promise 用于等待认证完成
    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolver = resolve;
      this.readyReject = reject;
    });
    // 构造后的后台认证可能先于业务等待失败，保留拒绝语义但避免未处理拒绝。
    void this.readyPromise.catch(() => undefined);
    if (initialLogin) {
      if (![initialLogin.sessionId, initialLogin.endUserId, initialLogin.loginToken]
        .every(value => typeof value === 'string' && value.trim().length > 0)) {
        throw new Error('LoginToken credential requires sessionId, endUserId and loginToken');
      }
      this.importedLogin = true;
      this._sessionId = initialLogin.sessionId;
      this._endUserId = initialLogin.endUserId;
      this._loginToken = initialLogin.loginToken;
      this.isReady = true;
      this.readyResolver?.();
    }
  }

  /**
   * 设置 token refresher（第一次认证时调用）
   * 对应 Go 版本的 SetTokenRefresher 方法
   */
  setTokenRefresher(fn: (context: ExecutionContext, authCode: string) => Promise<{
    sessionId: string;
    endUserId: string;
    loginToken: string;
  }>): void {
    this.tokenRefresher = fn;
  }

  /**
   * 设置 login token refresher（后续刷新时调用）
   * 对应 Go 版本的 SetLoginTokenRefresher 方法
   */
  setLoginTokenRefresher(fn: (
    context: ExecutionContext,
    sessionId: string,
    endUserId: string,
    loginToken: string
  ) => Promise<string>): void {
    this.loginTokenRefresher = fn;
  }

  /** 仅供已核验同一IM身份的Client原位续期；不启动定时器，也不重建传输。 */
  replaceImportedLogin(value: {loginToken:string;sessionId:string;endUserId:string}): void {
    if (this.disposed) throw new Error('Credential is closed');
    if (!this.importedLogin || value.endUserId !== this._endUserId
      || ![value.loginToken,value.sessionId,value.endUserId].every(v=>typeof v==='string'&&v.trim().length>0))
      throw new Error('Imported login identity does not match');
    this.loginRevision++;
    this._loginToken=value.loginToken; this._sessionId=value.sessionId;
    this._expiresAt=null;
  }

  type(): AuthType {
    return this.importedLogin ? AuthType.LoginToken : AuthType.AuthCode;
  }

  permissionLevel(): PermissionLevel {
    return PermissionLevel.User;
  }

  async signRequest(_req: Request): Promise<void> {
    // 两种用户登录态入口均不使用 AK/SK 签名。
  }

  isExpired(): boolean {
    if (!this._expiresAt) return true;
    return new Date() >= this._expiresAt;
  }

  refresh(context: ExecutionContext): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Credential is closed'));
    if (!this.refreshPromise) {
      this.refreshPromise = (this.importedLogin || (this._sessionId && this._loginToken)
        ? this.refreshToken(context) : this.initialSetup(context)).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  tokenInfo(): {
    sessionId: string;
    endUserId: string;
    loginTokenPrefix: string;
    expiresAt: Date;
    isExpired: boolean;
  } {
    return {
      sessionId: this._sessionId,
      endUserId: this._endUserId,
      loginTokenPrefix: this._loginToken ? '[REDACTED]' : '',
      expiresAt: this._expiresAt || new Date(0),
      isExpired: this.isExpired(),
    };
  }

  getLoginToken(): string {
    return this._loginToken;
  }

  getAuthCode(): string {
    return this.authCode;
  }

  getSessionId(): string {
    return this._sessionId;
  }

  getEndUserId(): string {
    return this._endUserId;
  }

  getLoginRegionId(): string { return this.loginRegionId; }

  /**
   * 等待认证完成
   * 在调用需要 LoginToken 的 API 之前使用
   */
  async waitForReady(context: ExecutionContext): Promise<void> {
    if (this.disposed) throw new Error('Credential is closed');
    if (context.signal?.aborted) throw new Error('Credential wait aborted');
    if (this.isReady) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => { clearTimeout(timer); context.signal?.removeEventListener('abort', abort); };
      const abort = () => { cleanup(); reject(new Error('Credential wait aborted')); };
      context.signal?.addEventListener('abort', abort, { once: true });
      if (context.timeout !== undefined) {
        if (!Number.isFinite(context.timeout) || context.timeout <= 0) {
          cleanup(); reject(new Error('Credential timeout must be positive')); return;
        }
        timer = setTimeout(() => { cleanup(); reject(new Error('Credential wait timed out')); }, context.timeout);
      }
      this.readyPromise.then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
    });
  }

  startAutoRefresh(context: ExecutionContext): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Credential is closed'));
    if (this.refreshTimer) {
      this.stopAutoRefresh();
    }

    // 立即执行初始认证（与 Go 版本一致，认证失败会抛出异常）
    const initialRefresh = async () => {
      await this.refresh(context);
    };

    // 设置定时刷新
    this.refreshTimer = setInterval(() => {
      this.refresh(context).catch(() => {
        this.logger.warn('Failed to refresh login credential');
      });
    }, this.refreshInterval);

    // 返回 Promise，认证失败时会抛出异常
    return this.importedLogin ? Promise.resolve() : initialRefresh();
  }

  stopAutoRefresh(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopAutoRefresh();
    this.isReady = false;
    this.readyReject?.(new Error('Credential is closed'));
    this._loginToken = '';
    this.authCode = '';
  }

  private async initialSetup(context: ExecutionContext): Promise<void> {
    this.logger.info('Setting up AuthCode credential', { authCodeLength: this.authCode.length });

    try {
      // 使用 token refresher 进行第一次认证（与 Go 版本一致）
      if (!this.tokenRefresher) {
        throw new Error('token refresher not configured');
      }

      this.logger.info('Calling token refresher (GetStsToken + RefreshLoginToken)...');
      const result = await this.tokenRefresher(context, this.authCode);
      if (this.disposed) throw new Error('Credential is closed');
      if (![result.sessionId, result.endUserId, result.loginToken].every(value => typeof value === 'string' && value.trim())) {
        throw new Error('Invalid login credential response');
      }

      this._sessionId = result.sessionId;
      this._endUserId = result.endUserId;
      this._loginToken = result.loginToken;
      // 使用配置的默认过期时间（与 Go 版本一致）
      this._expiresAt = new Date(Date.now() + this.loginTokenDefaultExpiry);
      this.isReady = true;

      this.logger.info('AuthCode setup complete', {
        sessionId: this._sessionId,
        endUserId: this._endUserId,
      });

      // 标记 ready
      if (this.readyResolver) {
        this.readyResolver();
      }
    } catch (error) {
      this.logger.error('AuthCode setup failed');
      if (this.readyReject) {
        this.readyReject(error as Error);
      }
      throw error;
    }
  }

  private async refreshToken(context: ExecutionContext): Promise<void> {
    this.logger.info('Refreshing login token');
    const revision = this.loginRevision;

    try {
      // 使用 login token refresher 进行刷新（与 Go 版本一致）
      if (!this.loginTokenRefresher) {
        throw new Error('login token refresh function not configured');
      }

      const newLoginToken = await this.loginTokenRefresher(
        context,
        this._sessionId,
        this._endUserId,
        this._loginToken
      );
      if (this.disposed) throw new Error('Credential is closed');
      if (revision !== this.loginRevision) return; // 迟到的旧刷新只结束自己的等待，不覆盖新凭据。
      if (typeof newLoginToken !== 'string' || !newLoginToken.trim()) throw new Error('Empty refreshed login token');

      this._loginToken = newLoginToken;
      // 导入登录态没有服务端过期时间，不套用旧 authCode 的估算值。
      this._expiresAt = this.importedLogin ? null : new Date(Date.now() + this.loginTokenDefaultExpiry);

      this.logger.info('Login token refreshed');
    } catch (error) {
      this.logger.error('Failed to refresh login token');
      throw error;
    }
  }
}
