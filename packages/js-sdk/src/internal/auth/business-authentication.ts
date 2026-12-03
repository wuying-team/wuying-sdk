import type { ClientConfig, ClientOptions } from '../../model/business';
import { mergeToInternal, type Config } from '../../config/config';
import { AuthCodeCredential } from '../../internal/auth/auth-code';
import { AnonymousClient } from '../../internal/integrate/cloudapi/anonymous-client';
import { RuntimeHttpClient } from '../../internal/integrate/cloudapi/runtime-http-client';
import { consumerUserGetExtToken, getStsToken, refreshLoginToken } from '../../internal/integrate/cloudapi/auth-api';
import type { ConsumerUserGetExtTokenResponse } from '../../internal/integrate/cloudapi/types';
import { BusinessError, Lifetime, wait } from '../service/business/common';

const valid = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
/** Internal credential owner. No OpenIM, global Client, persistence or public token accessor. */
export class Authentication {
  private readonly life = new Lifetime();
  private readonly credential: AuthCodeCredential;
  private readonly api: AnonymousClient;
  private readonly runtimeHttp: RuntimeHttpClient;
  private readonly clientId: string;
  /** 复用已有接入方配置，供两条消息长连接声明；不暴露登录凭据。 */
  clientIdentifier(): string { return this.clientId; }
  private task?: Promise<ConsumerUserGetExtTokenResponse>;
  private cached?: { value: ConsumerUserGetExtTokenResponse; until: number; loginToken: string };
  private stagedLogin?: { sessionId: string; endUserId: string; loginToken: string };
  private loginReady: boolean;
  private refreshedAt = Date.now();
  private owner?: string;
  private invalidOwner = false;
  private loginRevision = 0;
  private lastVerified?: ConsumerUserGetExtTokenResponse;
  constructor(options: ClientOptions, config: ClientConfig,
    private readonly shared?: { credential: AuthCodeCredential; config: Config }) {
    const cfg = shared?.config ?? mergeToInternal({ clientId: config.clientId, logger: quiet });
    this.clientId = config.clientId;
    this.api = new AnonymousClient({ endpoint: cfg.appStreamEndpoint(), version: '2021-09-03', timeout: cfg.timeout(), logger: quiet });
    this.loginReady = options.loginToken !== undefined;
    this.credential = shared?.credential ?? new AuthCodeCredential(options.authCode ?? '', config.clientId, this.api, quiet,
      cfg.authCodeRefreshInterval(), cfg.loginTokenDefaultExpiry(), options.loginToken !== undefined ? { ...options } : undefined,
      options.loginRegionId);
    this.runtimeHttp = new RuntimeHttpClient(this.credential, { getUrl: cfg.appStreamEndpoint(), protocol: 'pop', encoding: 'form' });
    if (shared) return; // The root container alone owns login refresh and disposal.
    this.credential.setTokenRefresher(async (ctx, authCode) => {
      if (!this.stagedLogin) {
        const login = await getStsToken(this.api, ctx, { authCode, clientId: this.clientId }); this.life.check();
        if (![login.sessionId, login.endUserId, login.loginToken].every(valid)) throw new Error('Invalid login response');
        this.stagedLogin = { sessionId: login.sessionId, endUserId: login.endUserId, loginToken: login.loginToken };
      }
      const login = this.stagedLogin;
      const refreshed = await refreshLoginToken(this.api, ctx, { ...login, clientId: this.clientId }); this.life.check();
      if (!valid(refreshed.loginToken)) throw new Error('Invalid refresh response');
      this.stagedLogin = undefined; // Ownership transfers to AuthCodeCredential only after refresh succeeds.
      return { sessionId: login.sessionId, endUserId: login.endUserId, loginToken: refreshed.loginToken };
    });
    this.credential.setLoginTokenRefresher(async (ctx, sessionId, endUserId, loginToken) =>
      (await refreshLoginToken(this.api, ctx, { clientId: this.clientId, sessionId, endUserId, loginToken })).loginToken);
  }
  /** Relay can request a fresh snapshot on connect/reconnect; a caller abort only cancels its wait. */
  async getIMCredentials(signal?: AbortSignal, timeout = 90_000): Promise<ConsumerUserGetExtTokenResponse> {
    this.life.check();
    if (signal?.aborted) throw new BusinessError('CANCELLED', 'Authentication wait cancelled');
    if (this.invalidOwner) throw new BusinessError('UNAUTHENTICATED', 'Authentication identity changed; create a new Client');
    if(!Number.isFinite(timeout)||timeout<1||timeout>3600000)throw new BusinessError('INVALID_ARGUMENT','Invalid authentication timeout');
    const deadline=Date.now()+timeout;
    // 原位续期可能先于旧换票完成。只在本地已核验的新代次出现时重新取当前结果，
    // 不把迟到旧响应当作鉴权失败，也不重置调用方原有超时/取消预算。
    for(;;){
      this.life.check();
      if(signal?.aborted)throw new BusinessError('CANCELLED','Authentication wait cancelled');
      if(Date.now()>=deadline)throw new BusinessError('TIMEOUT','Authentication wait timed out');
      const revision=this.loginRevision;
      if(!this.task){const task=this.exchange();this.task=task;void task.finally(()=>{if(this.task===task)this.task=undefined;}).catch(()=>{});}
      try{
        const value=await wait(this.task,{signal,timeout:deadline-Date.now()},this.life);
        if(revision!==this.loginRevision)continue;
        return {...value};
      }catch(error){if(revision!==this.loginRevision&&Date.now()<deadline&&!signal?.aborted)continue;throw error;}
    }
  }
  private async exchange(): Promise<ConsumerUserGetExtTokenResponse> {
    const revision = this.loginRevision;
    const ctx = { signal: this.life.controller.signal };
    try {
      // Refresh on demand; do not keep an idle Client alive or retry a one-shot authCode after success.
      if (this.shared) { await this.credential.waitForReady({ ...ctx, timeout: 90_000 }); this.life.check(); }
      else if (!this.loginReady || Date.now() - this.refreshedAt >= 30 * 60_000) {
        this.cached = undefined;
        await this.credential.refresh(ctx); this.life.check();
        this.loginReady = true; this.refreshedAt = Date.now();
      }
      const loginToken = this.credential.getLoginToken(), sessionId = this.credential.getSessionId();
      if (this.cached && this.cached.loginToken === loginToken && this.cached.until > Date.now()) return this.cached.value;
      this.cached = undefined;
      const started = Date.now();
      const value = await consumerUserGetExtToken(this.api, ctx, {
        loginToken, sessionId, loginRegionId: this.credential.getLoginRegionId(), clientId: this.clientId, clientType: '1',
      });
      this.life.check();
      if (revision !== this.loginRevision || loginToken !== this.credential.getLoginToken() || sessionId !== this.credential.getSessionId()) throw new Error('Stale login response');
      if (![value.token, value.imUserId, value.imApiEndpoint, value.imWssEndpoint].every(valid)) throw new Error('Incomplete IM credentials');
      for (const [endpoint, scheme] of [[value.imApiEndpoint, 'https:'], [value.imWssEndpoint, 'wss:']]) {
        const url = new URL(endpoint);
        if (url.protocol !== scheme || url.username || url.password || url.search || url.hash) throw new Error('Invalid IM endpoint');
      }
      if (this.owner && this.owner !== value.imUserId) { this.invalidOwner = true; if (!this.shared) this.credential.dispose(); throw new Error('Identity changed'); }
      this.owner = value.imUserId;
      this.lastVerified = { ...value };
      const lifetime = Number.isFinite(value.expireSeconds) && value.expireSeconds > 0 ? value.expireSeconds * 1000 : 0;
      // Missing expiry means no caching; never infer token lifetime from the login lifetime.
      const until = started + Math.min(lifetime, 30 * 60_000) - Math.min(30_000, lifetime / 10);
      if (until > Date.now()) this.cached = { value: { ...value }, until, loginToken };
      return value;
    } catch (error) {
      if (revision === this.loginRevision) this.cached = undefined; this.life.check();
      if (error instanceof BusinessError && error.code === 'LOGIN_CHALLENGE_REQUIRED') throw error;
      throw new BusinessError('UNAUTHENTICATED', 'Login or IM credential exchange failed');
    }
  }
  /** 先用新登录态向服务端换票并核验身份/环境，再一次性更新；失败保留旧状态。 */
  async updateLoginCredentials(next: {loginToken:string;sessionId:string;endUserId:string;loginRegionId?:string},
    ctx: {signal?:AbortSignal;timeout?:number} = {}, assertOpen:()=>void = ()=>{}): Promise<void> {
    this.life.check();
    if(ctx.signal?.aborted)throw new BusinessError('CANCELLED','Credential update cancelled');
    if (this.invalidOwner || next.endUserId !== this.credential.getEndUserId()
      || (next.loginRegionId??'') !== this.credential.getLoginRegionId())
      throw new BusinessError('UNAUTHENTICATED','Login identity or region changed; create a new Client');
    const deadline=Date.now()+(ctx.timeout??30000);
    const remaining=()=>{const ms=deadline-Date.now();if(ms<1)throw new BusinessError('TIMEOUT','Credential update timed out');return ms;};
    // 首次调用也共用一个根预算；确认旧身份与核验候选登录态不能各用一遍完整timeout。
    if (!this.lastVerified) await this.getIMCredentials(ctx.signal,remaining());
    const bound=this.lastVerified!,revision=this.loginRevision,started=Date.now(),timeout=remaining();
    let value:ConsumerUserGetExtTokenResponse;
    // 本次核验不与其他调用共享；取消/超时应中断真实换票，不能只撤回本地等待后继续堆积请求。
    const operation=new AbortController(),abort=()=>operation.abort();
    this.life.controller.signal.addEventListener('abort',abort,{once:true});ctx.signal?.addEventListener('abort',abort,{once:true});
    if(ctx.signal?.aborted||this.life.closed)abort();
    try {
      value=await wait(consumerUserGetExtToken(this.api,{signal:operation.signal,timeout},{
        loginToken:next.loginToken,sessionId:next.sessionId,loginRegionId:next.loginRegionId,clientId:this.clientId,clientType:'1',
      }),{...ctx,timeout},this.life);
    } catch(error) {
      this.life.check();
      if(error instanceof BusinessError)throw error;
      // 云接口异常不能泄漏响应/凭据，也不能据此销毁仍然有效的旧连接。
      throw new BusinessError('SYNC_NOT_READY','Credential verification is temporarily unavailable','not_started',true);
    } finally {operation.abort();this.life.controller.signal.removeEventListener('abort',abort);ctx.signal?.removeEventListener('abort',abort);}
    this.life.check();assertOpen();
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED','Credential update cancelled');
    if (revision!==this.loginRevision) throw new BusinessError('CONFLICT','Credential update superseded');
    // 候选核验期间旧请求也可能确认身份失效，提交前必须再次检查，不能报告假成功。
    if(this.invalidOwner)throw new BusinessError('UNAUTHENTICATED','Authentication identity changed; create a new Client');
    if (!valid(value.token) || value.imUserId!==bound.imUserId || value.imApiEndpoint!==bound.imApiEndpoint || value.imWssEndpoint!==bound.imWssEndpoint)
      throw new BusinessError('UNAUTHENTICATED','Verified IM identity or endpoint changed; create a new Client');
    this.credential.replaceImportedLogin(next);
    this.loginRevision++;this.task=undefined;this.lastVerified={...value};
    const lifetime=Number.isFinite(value.expireSeconds)&&value.expireSeconds>0?value.expireSeconds*1000:0;
    const until=started+Math.min(lifetime,30*60000)-Math.min(30000,lifetime/10);
    this.cached=until>Date.now()?{value:{...value},until,loginToken:next.loginToken}:undefined;
    // 不撤销已验证的WS、Runtime、Inbox或游标；下一次换票/重连使用新登录态。
  }

  /** Runtime Agent/model snapshots from management, under the selected login owner. */
  async runtimeData(runtimeId: string, dataType: 'agent.list' | 'agent.models', signal?: AbortSignal) {
    await this.getIMCredentials(signal); // same login owner and refresh policy as directory/relay
    this.life.check();
    return this.runtimeHttp.getRuntimeData({ signal, timeout: 30_000 }, { runtimeId, dataType });
  }

  /** Authorized machine directory, obtained with the same frozen login owner as IM. */
  async directory(signal?: AbortSignal) {
    const im = await this.getIMCredentials(signal);
    const entries: Record<string, unknown>[] = []; const seen = new Set<string>(); let next = '';
    for (let page = 1; page <= 100; page++) {
      this.life.check();
      const body = await this.api.doAnonymousRPC({ signal: this.life.controller.signal }, 'ListAgentInstances', '2021-09-03', {
        LoginToken: this.credential.getLoginToken(), SessionId: this.credential.getSessionId(), ClientId: this.clientId,
        ...(this.credential.getLoginRegionId() ? { LoginRegionId: this.credential.getLoginRegionId() } : {}),
        AgentPlatform: 'ENTERPRISE_AGENTIC_COMPUTER',
        PageNumber: String(page), PageSize: '100', ...(next ? { NextToken: next } : {}),
      }).catch(() => { throw new BusinessError('UNAUTHENTICATED', 'Authorized runtime directory failed'); });
      this.life.check();
      if (!Array.isArray(body.Data)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid runtime directory');
      if (body.Data.some((r: unknown) => !r || typeof r !== 'object' || Array.isArray(r))) throw new BusinessError('PROTOCOL_ERROR', 'Invalid runtime entry');
      entries.push(...body.Data);
      const total = body.TotalCount === undefined ? NaN : Number(body.TotalCount);
      next = typeof body.NextToken === 'string' ? body.NextToken : '';
      if (!next && (!body.Data.length || (Number.isSafeInteger(total) && entries.length >= total) || body.Data.length < 100)) break;
      if (next && seen.has(next)) throw new BusinessError('PROTOCOL_ERROR', 'Repeated directory cursor');
      if (next) seen.add(next);
      if (page === 100) throw new BusinessError('PROTOCOL_ERROR', 'Directory exceeds budget');
    }
    // Preserve every authorized Runtime type/provider; transport reachability is separate.
    const machines = entries;
    const tenants = machines.map(r => String(r.AliUid ?? ''));
    const tenant = tenants[0] ?? '';
    if (machines.length && (!/^[1-9][0-9]*$/.test(tenant) || machines.some(r => String(r.AliUid) !== tenant || (typeof r.AliUid === 'number' && !Number.isSafeInteger(r.AliUid))))) throw new BusinessError('FORBIDDEN', 'Directory tenant is ambiguous');
    const ids = new Set<string>();
    return { principal: { tenantId: tenant, userId: im.imUserId }, machines: machines.map(r => {
      if (!r || !valid(r.RuntimeId) || ids.has(r.RuntimeId)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid or duplicate runtime identity');
      ids.add(r.RuntimeId);
      const resource = r.RuntimeResourceInfo as Record<string, unknown> | undefined;
      return { runtimeId: r.RuntimeId, target: valid(r.AgentImId) ? r.AgentImId : undefined, name: String(resource?.LocalDeviceName || resource?.ResourceName || r.AgentInstanceName || r.RuntimeId) };
    }) };
  }

  close() { this.life.close(); this.cached = undefined; this.lastVerified = undefined; this.stagedLogin = undefined; this.owner = undefined; if (!this.shared) this.credential.dispose(); }
}
