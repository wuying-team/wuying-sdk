import { Config, Logger } from '../../config/config';
import { Credential, ExecutionContext, AuthType } from '../../model/credential';
import { AuthCodeCredential } from '../auth/auth-code';
import { AnonymousClient } from '../integrate/cloudapi/anonymous-client';
import { passwordBootstrap, PasswordLogin } from '../integrate/cloudapi/password-login';
import { Container, AgentService, SkillRouter, SkillService, CreditRouter, CreditService, DesktopRouter, DesktopService } from '../interfaces/interfaces';
import { AgentService as AgentServiceImpl } from '../service/agent-service';
import { SkillServiceImpl } from '../service/skill-service';
import { CreditRoutes } from '../router/credit-routes';
import { CreditServiceImpl } from '../service/credit-service';
import { generateId } from '../trace/trace';
import { AgentRoutes } from '../router/agent_routes';
import { SkillRoutes } from '../router/skill_routes';
import { AspService } from '../service/asp-service';
import { StreamRoutes } from '../router/stream_routes';
import { WebSdkClient } from '../integrate/websdk/client';
import { DesktopRoutes } from '../router/desktop_routes';
import { DesktopServiceImpl } from '../service/desktop-service';
import { BusinessError } from '../service/business/common';
/** Cloud API and ASP composition only; Agent IM is owned by the business Client. */
export class ServiceContainer implements Container {
    private closed = false;
    private checkOpen(): void { if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Cloud services closed'); }
    private cfg: Config;
    private cred: Credential;
    private _appstreamClient: AnonymousClient;
    private _skillMgmtClient: AnonymousClient;
    private logger: Logger;
    private agentRoutesInstance: AgentRoutes | null = null;
    private skillRoutesInstance: SkillRoutes | null = null;
    private agentSvc: AgentServiceImpl | null = null;
    private skillSvc: SkillServiceImpl | null = null;
    private aspSvc: AspService | null = null;
    private streamRoutesInstance: StreamRoutes | null = null;
    private webSdkClientInstance: WebSdkClient | null = null;
    private _salesClient: AnonymousClient | null = null;
    private _salesClientsByRegion: Map<string, AnonymousClient> = new Map();
    private creditRouterInstance: CreditRouter | null = null;
    private creditSvcInstance: CreditService | null = null;
    private desktopRouterInstance: DesktopRouter | null = null;
    private desktopSvcInstance: DesktopService | null = null;
    private passwordClient?: AnonymousClient;
    private setupAuthCodeCredential(cred: AuthCodeCredential, passwordLogin?: PasswordLogin): void {
        const bootstrap = passwordLogin ? passwordBootstrap(this.passwordClient = new AnonymousClient({
            endpoint: this.cfg.appStreamEndpoint(), version: '2021-02-20', timeout: this.cfg.timeout(),
            logger: this.cfg.logger(), sensitiveAuthentication: true,
        }), this.cfg.clientId(), passwordLogin) : undefined;
        cred.setTokenRefresher(bootstrap ?? (async (context: ExecutionContext, authCode: string) => {
            const { getStsToken, refreshLoginToken } = await import('../integrate/cloudapi/auth-api');
            const stsResponse = await getStsToken(this._appstreamClient, context, { authCode, clientId: this.cfg.clientId() });
            const newLoginToken = await refreshLoginToken(this._appstreamClient, context, {
                clientId: this.cfg.clientId(),
                sessionId: stsResponse.sessionId,
                endUserId: stsResponse.endUserId,
                loginToken: stsResponse.loginToken,
            });
            return {
                sessionId: stsResponse.sessionId,
                endUserId: stsResponse.endUserId,
                loginToken: newLoginToken.loginToken,
            };
        }));
        cred.setLoginTokenRefresher(async (context: ExecutionContext, sessionId: string, endUserId: string, loginToken: string) => {
            const { refreshLoginToken } = await import('../integrate/cloudapi/auth-api');
            const response = await refreshLoginToken(this._appstreamClient, context, { clientId: this.cfg.clientId(), sessionId, endUserId, loginToken });
            return response.loginToken;
        });
        const context: ExecutionContext = { traceId: generateId() };
        cred.startAutoRefresh(context).catch(() => {
            this.cfg.logger().warn('Login credential initial setup failed');
        });
    }
    config(): Config {
        this.checkOpen();
        return this.cfg;
    }
    credential(): Credential {
        this.checkOpen();
        return this.cred;
    }
    appstreamClient(): AnonymousClient {
        this.checkOpen();
        return this._appstreamClient;
    }
    skillMgmtClient(): AnonymousClient {
        this.checkOpen();
        return this._skillMgmtClient;
    }
    agentRoutes(): AgentRoutes {
        this.checkOpen();
        if (!this.agentRoutesInstance) {
            this.agentRoutesInstance = new AgentRoutes(this, this.logger);
        }
        return this.agentRoutesInstance;
    }
    agentService(): AgentService {
        this.checkOpen();
        if (!this.agentSvc) {
            this.agentSvc = new AgentServiceImpl(this);
        }
        return this.agentSvc;
    }
    skillRouter(): SkillRouter {
        this.checkOpen();
        if (!this.skillRoutesInstance) {
            this.skillRoutesInstance = new SkillRoutes(this, this.logger);
        }
        return this.skillRoutesInstance;
    }
    skillService(): SkillService {
        this.checkOpen();
        if (!this.skillSvc) {
            this.skillSvc = new SkillServiceImpl(this);
        }
        return this.skillSvc;
    }
    salesClient(): AnonymousClient {
        this.checkOpen();
        if (!this._salesClient) {
            this._salesClient = new AnonymousClient({
                endpoint: this.cfg.salesEndpoint(),
                version: '2025-07-30',
                timeout: 10000, // 10s
                logger: this.cfg.logger(),
            });
        }
        return this._salesClient;
    }
    salesClientForRegion(regionId: string): AnonymousClient {
        this.checkOpen();
        const effectiveRegionId = regionId && regionId.length > 0 ? regionId : 'cn-shanghai';
        if (!/^[a-z][a-z0-9-]{0,62}$/.test(effectiveRegionId)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid target resource region');
        const cached = this._salesClientsByRegion.get(effectiveRegionId);
        if (cached) {
            return cached;
        }
        // 根据配置的 salesEndpoint 推导动态 endpoint
        const baseEndpoint = this.cfg.salesEndpoint();
        const dynamicEndpoint = (() => {
            try {
                const endpoint = new URL(baseEndpoint);
                const match = /^ecd(-pre|-vpc)?\.[a-z0-9-]+\.aliyuncs\.com$/.exec(endpoint.hostname);
                if (!match) return baseEndpoint;
                endpoint.hostname = `ecd${match[1] || ''}.${effectiveRegionId}.aliyuncs.com`;
                return endpoint.toString();
            } catch { return baseEndpoint; } // Relative/custom endpoints retain their original meaning.
        })();
        const client = new AnonymousClient({
            endpoint: dynamicEndpoint,
            version: '2025-07-30',
            timeout: 10000, // 10s
            logger: this.cfg.logger(),
        });
        this._salesClientsByRegion.set(effectiveRegionId, client);
        return client;
    }
    creditRouter(): CreditRouter {
        this.checkOpen();
        if (!this.creditRouterInstance) {
            this.creditRouterInstance = new CreditRoutes(this, this.logger);
        }
        return this.creditRouterInstance;
    }
    creditService(): CreditService {
        this.checkOpen();
        if (!this.creditSvcInstance) {
            this.creditSvcInstance = new CreditServiceImpl(this);
        }
        return this.creditSvcInstance;
    }
    desktopRouter(): DesktopRouter {
        this.checkOpen();
        if (!this.desktopRouterInstance) {
            this.desktopRouterInstance = new DesktopRoutes(this, this.logger);
        }
        return this.desktopRouterInstance;
    }
    desktopService(): DesktopService {
        this.checkOpen();
        if (!this.desktopSvcInstance) {
            this.desktopSvcInstance = new DesktopServiceImpl(this);
        }
        return this.desktopSvcInstance;
    }
    streamRoutes(): StreamRoutes {
        this.checkOpen();
        if (!this.streamRoutesInstance) {
            this.streamRoutesInstance = new StreamRoutes(this, this.logger);
        }
        return this.streamRoutesInstance;
    }
    aspService(): AspService {
        this.checkOpen();
        if (!this.aspSvc) {
            this.aspSvc = new AspService(this);
        }
        return this.aspSvc;
    }
    webSdkClient(): WebSdkClient {
        this.checkOpen();
        if (!this.webSdkClientInstance) {
            this.webSdkClientInstance = new WebSdkClient(this.logger);
        }
        return this.webSdkClientInstance;
    }
    constructor(cfg: Config, credential: Credential, passwordLogin?: PasswordLogin) {
        this.cfg = cfg;
        this.cred = credential;
        this.logger = cfg.logger();
        this._appstreamClient = new AnonymousClient({
            endpoint: cfg.appStreamEndpoint(),
            version: '2021-02-20',
            timeout: cfg.timeout(),
            logger: cfg.logger(),
        });
        // Skill 管理 API 客户端，使用 ecd 端点
        // 对应 Go 版本: skillMgmtClient = cloudapi.NewAnonymousClient(cfg.SkillMgmtEndpoint(), cfg.Timeout())
        let skillMgmtEndpoint = cfg.appStreamEndpoint().replace('appstream-center', 'ecd');
        // 浏览器代理模式下（如 /api），替换不生效，使用 /ecd-api 代理
        if (skillMgmtEndpoint === cfg.appStreamEndpoint() && cfg.appStreamEndpoint().startsWith('/')) {
            skillMgmtEndpoint = cfg.appStreamEndpoint().replace(/\/api$/, '/ecd-api') || '/ecd-api';
        }
        this._skillMgmtClient = new AnonymousClient({
            endpoint: skillMgmtEndpoint,
            version: '2025-07-30',
            timeout: cfg.timeout(),
            logger: cfg.logger(),
        });
        if (credential instanceof AuthCodeCredential) {
            this.setupAuthCodeCredential(credential, passwordLogin);
        }
    }
    async close(): Promise<void> {
        if (this.closed) return;
        this.closed = true; this.passwordClient?.close(); this.skillSvc?.close(); if (this.cred instanceof AuthCodeCredential)
        this.cred.dispose(); }
    async reset(): Promise<void> { await this.close(); }
}
