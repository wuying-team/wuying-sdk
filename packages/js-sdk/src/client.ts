import { RuntimeManager } from './manager/runtime-manager';
import { Config, UserConfig, mergeToInternal } from './config/config';
import { ExecutionContext } from './model/credential';
import { AuthCodeCredential } from './internal/auth/auth-code';
import { CloudResources } from './internal/service/cloud-resources';
import { ServiceContainer } from './internal/container/container';
import { SkillManager } from './manager/skill-manager';
import { CreditManager } from './manager/credit-manager';
import { generateId, withId } from './internal/trace/trace';
import { AnonymousClient } from './internal/integrate/cloudapi/anonymous-client';
import { AspManager } from "./manager/asp-manager";
import { registerModelOperations } from './model/operations';
import { Authentication } from './internal/auth/business-authentication';
import { ProductionIntegration } from './internal/integrate/gateway/production-integration';
import { Service as BusinessService } from './internal/service/business/service';
import { AgentManager as BusinessAgents } from './manager/agent-manager';
import { ConversationManager as BusinessConversations } from './manager/conversation-manager';
import { AttachmentManager } from './manager/attachment-manager';
import { WorkspaceManager } from './manager/workspace-manager';
import { BusinessError as GatewayBusinessError, context as businessContext } from './internal/service/business/common';
import type * as Business from './model/business';
import { Administration } from './internal/integrate/cloudapi/administration';
import type { AdministrativeCredentialProvider } from './model/administrative-credential';
import type { CreateDesktopsRequest, CreateDesktopsResponse, DesktopCreateOptions, WaitDesktopsRequest, WaitDesktopsResponse } from './model/administration';
import type { GetAuthCodeParams, GetAuthCodeResponse } from './internal/integrate/cloudapi/auth-api';
import type { DesktopOperationRequest, DesktopOperationResponse } from './model/desktop-operations';
import { UserDesktopOperations, type DesktopOperation } from './internal/integrate/cloudapi/desktop-operations';
export interface ClientOptions {
    /** Organization login; exclusive with every other credential mode. Password is sent once. */
    organizationId?: string;
    username?: string;
    password?: string;
    /** Server-side POP authentication, exclusive with user credentials. */
    accessKeyID?: string;
    accessKeySecret?: string;
    securityToken?: string;
    /** Server-side renewable credentials; exclusive with static keys and user credentials. */
    credentialProvider?: AdministrativeCredentialProvider;
    authCode?: string;
    /** 本次新增：优先使用已有登录态，不再通过 authCode 换票。 */
    loginToken?: string;
    sessionId?: string;
    endUserId?: string;
    loginRegionId?: string;
}
let globalClient: Client | null = null;
function selectLoginOptions(options: ClientOptions): Readonly<ClientOptions> {
    if (!options || typeof options !== 'object')
        throw new Error('Client options are required');
    for (const key of ['organizationId', 'username', 'password', 'authCode', 'loginToken', 'sessionId', 'endUserId', 'loginRegionId', 'accessKeyID', 'accessKeySecret', 'securityToken'] as const) {
        if (options[key] !== undefined && typeof options[key] !== 'string') {
            throw new Error(`Client ${key} must be a string`);
        }
    }
    const present = (value?: string) => typeof value === 'string' && value.trim().length > 0;
    if (options.credentialProvider !== undefined) {
        if (typeof options.credentialProvider !== 'function' || ['organizationId','username','password','authCode','loginToken','sessionId','endUserId','loginRegionId','accessKeyID','accessKeySecret','securityToken'].some(k => options[k as keyof ClientOptions] !== undefined))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Credential provider requires exclusive administrative authentication');
        return Object.freeze({ credentialProvider: options.credentialProvider });
    }
    if (options.securityToken !== undefined && (!present(options.securityToken) || !present(options.accessKeyID) || !present(options.accessKeySecret)))
        throw new GatewayBusinessError('INVALID_ARGUMENT', 'SecurityToken requires static AK/SK');
    if (['organizationId', 'username', 'password'].some(k => options[k as keyof ClientOptions] !== undefined)) {
        if (!present(options.organizationId) || !present(options.username) || !present(options.password)
            || ['authCode', 'loginToken', 'sessionId', 'endUserId', 'accessKeyID', 'accessKeySecret'].some(k => options[k as keyof ClientOptions] !== undefined))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Organization login requires organizationId, username and password exclusively');
        return Object.freeze({ organizationId: options.organizationId, username: options.username, password: options.password, loginRegionId: options.loginRegionId });
    }
    if (options.accessKeyID !== undefined || options.accessKeySecret !== undefined) {
        if (!present(options.accessKeyID) || !present(options.accessKeySecret)
            || ['authCode', 'loginToken', 'sessionId', 'endUserId', 'loginRegionId'].some(k => options[k as keyof ClientOptions] !== undefined))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'AK/SK and user authentication are exclusive');
        return Object.freeze({ accessKeyID: options.accessKeyID, accessKeySecret: options.accessKeySecret, securityToken: options.securityToken });
    }
    const loginRegionId = present(options.loginRegionId) ? options.loginRegionId : undefined;
    if (present(options.loginToken)) {
        if (!present(options.sessionId) || !present(options.endUserId)) {
            throw new Error('Client loginToken requires sessionId and endUserId');
        }
        return Object.freeze({ loginToken: options.loginToken, sessionId: options.sessionId, endUserId: options.endUserId, loginRegionId });
    }
    if (!present(options.authCode))
        throw new Error('Client requires loginToken or authCode');
    return Object.freeze({ authCode: options.authCode, loginRegionId });
}
export class Client {
    private userDesktopOperations?: UserDesktopOperations;
    start(ctx: ExecutionContext, request: DesktopOperationRequest): Promise<DesktopOperationResponse> { return this.desktopOperation(ctx, 'start', request); }
    stop(ctx: ExecutionContext, request: DesktopOperationRequest): Promise<DesktopOperationResponse> { return this.desktopOperation(ctx, 'stop', request); }
    reboot(ctx: ExecutionContext, request: DesktopOperationRequest): Promise<DesktopOperationResponse> { return this.desktopOperation(ctx, 'reboot', request); }
    reset(ctx: ExecutionContext, request: DesktopOperationRequest): Promise<DesktopOperationResponse> { return this.desktopOperation(ctx, 'reset', request); }
    delete(ctx: ExecutionContext, request: DesktopOperationRequest): Promise<DesktopOperationResponse> { return this.desktopOperation(ctx, 'delete', request); }
    private async desktopOperation(ctx: ExecutionContext, operation: DesktopOperation, request: DesktopOperationRequest) {
        this.checkOpen();
        if (this.administration) return this.administration.operate(ctx, operation, request);
        return (this.userDesktopOperations ??= new UserDesktopOperations(this.config, this.credential)).operate(ctx, operation, request);
    }
    private administration?: Administration;
    async create(context: ExecutionContext = {}, request: CreateDesktopsRequest = {}, options?: DesktopCreateOptions): Promise<CreateDesktopsResponse> {
        this.checkOpen();
        if (!this.administration) throw new GatewayBusinessError('UNSUPPORTED', 'AK/SK authentication is required');
        return this.administration.create(context, request, options);
    }
    async wait(context: ExecutionContext, request: WaitDesktopsRequest): Promise<WaitDesktopsResponse> {
        this.checkOpen();
        if (!this.administration) throw new GatewayBusinessError('UNSUPPORTED', 'AK/SK authentication is required');
        return this.administration.wait(context, request);
    }
    async getAuthCode(context: ExecutionContext, request: GetAuthCodeParams): Promise<GetAuthCodeResponse> {
        this.checkOpen();
        if (!this.administration) throw new GatewayBusinessError('UNSUPPORTED', 'AK/SK authentication is required');
        return this.administration.getAuthCode(context, request);
    }
    private checkUser() {
        this.checkOpen();
        if (this.administration) throw new GatewayBusinessError('UNSUPPORTED', 'User authentication is required');
    }
    /** @internal Internal authentication preflight for SDK-owned integrations; never a customer token API. */
    async getIMCredentials(context: ExecutionContext = {}) {
        this.checkUser();
        return this.businessAuth().getIMCredentials(context.signal, context.timeout);
    }
    /** 同账号续期保留消息/中继连接。换票核验失败、切换身份或环境时不修改旧Client。 */
    async updateLoginCredentials(context: Business.Context, credentials: {loginToken:string;sessionId:string;endUserId:string;loginRegionId?:string}): Promise<void> {
        this.checkUser();
        if (!this.loginOptions.loginToken || !credentials || typeof credentials!=='object'
            || ['loginToken','sessionId','endUserId'].some(k=>typeof credentials[k as keyof typeof credentials]!=='string'||!credentials[k as keyof typeof credentials]!.trim()))
            throw new GatewayBusinessError('INVALID_ARGUMENT','Imported login credentials are required');
        const next=selectLoginOptions(credentials);
        if (next.endUserId!==this.loginOptions.endUserId || next.loginRegionId!==this.loginOptions.loginRegionId)
            throw new GatewayBusinessError('UNAUTHENTICATED','Login identity or region changed; create a new Client');
        if (this.updatingCredentials) throw new GatewayBusinessError('CONFLICT','Credential update already in progress');
        const ctx=businessContext(context),controller=new AbortController(),abort=()=>controller.abort();
        ctx.signal?.addEventListener('abort',abort,{once:true});if(ctx.signal?.aborted)abort();
        this.updatingCredentials=true;this.credentialUpdateController=controller;
        try {
            await this.businessAuth().updateLoginCredentials(next as typeof credentials,{...ctx,signal:controller.signal},()=>this.checkOpen());
            this.loginOptions=next;
        } catch(error) {this.checkOpen();throw error;}
        finally {controller.abort();ctx.signal?.removeEventListener('abort',abort);this.updatingCredentials=false;if(this.credentialUpdateController===controller)this.credentialUpdateController=undefined;}
    }
    private closed = false;
    private gatewayAuth?: Authentication;
    private gatewayService?: BusinessService;
    private gatewayAgents?: BusinessAgents;
    private gatewayConversations?: BusinessConversations;
    private gatewayAttachments?: AttachmentManager;
    private gatewayWorkspaces?: WorkspaceManager;
    private checkOpen() { if (this.closed)
        throw new GatewayBusinessError('CLIENT_CLOSED', 'Client closed'); }
    private businessAuth() {
        this.checkUser();
        return this.gatewayAuth ??= new Authentication(this.loginOptions as Business.ClientOptions, { clientId: this.config.clientId() }, { credential: this.credential, config: this.config });
    }
    private businessService() {
        this.checkUser();
        return this.gatewayService ??= new BusinessService(new ProductionIntegration(this.loginOptions as Business.ClientOptions, { clientId: this.config.clientId(), initialSync: this.messageInitialSync, readinessMode: this.readinessMode, directory:this.directoryPolicy, relayMaxDataBytes: this.config.relayMaxDataBytes(), relayRequestDiagnostics: this.relayRequestDiagnostics, streaming: this.streamingIntegrationConfig() }, this.businessAuth(), this.config.logger()), globalThis.indexedDB);
    }
    async buildRuntimeManager(_context: ExecutionContext): Promise<RuntimeManager> {
        this.checkOpen();
        return new RuntimeManager(this.container, () => this.checkOpen(), this.administration ? undefined : () => this.businessService(), this.administration?.runtimeCommands());
    }
    async buildAgentManager(_context: Business.Context): Promise<Business.AgentManager> {
        this.checkOpen();
        return this.gatewayAgents ??= new BusinessAgents(this.businessService(), new CloudResources(this.container, () => this.checkOpen()));
    }
    async buildConversationManager(_context: Business.Context): Promise<Business.ConversationManager> {
        this.checkOpen();
        return this.gatewayConversations ??= new BusinessConversations(this.businessService());
    }
    async buildAttachmentManager(_context: Business.Context): Promise<Business.AttachmentManager> {
        this.checkOpen();
        return this.gatewayAttachments ??= new AttachmentManager(this.businessService());
    }
    async buildWorkspaceManager(_context: Business.Context): Promise<Business.WorkspaceManager> {
        this.checkOpen();
        return this.gatewayWorkspaces ??= new WorkspaceManager(this.businessService());
    }
    async buildCreditManager(_context: ExecutionContext): Promise<CreditManager> {
        this.checkUser();
        return new CreditManager(this.container);
    }
    private config: Config;
    private credential!: AuthCodeCredential;
    private container!: ServiceContainer;
    private _skillManager: SkillManager | null = null;
    private _aspManager: AspManager | null = null;
    private loginOptions: Readonly<ClientOptions>;
    private updatingCredentials = false;
    private credentialUpdateController?: AbortController;
    /** 冷启动策略独立复制，不改变登录、凭据或已经退役的旧接口。 */
    private readonly readinessMode: 'legacy' | 'scoped';
    private readonly relayRequestDiagnostics: boolean;
    private readonly messageInitialSync: { readyGroupLimit: number; waitForAllGroups: boolean };
    private static normalizeMessageSync(sync: UserConfig['initialSync']) {
        if (sync !== undefined && (sync === null || typeof sync !== 'object' || Array.isArray(sync)))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Invalid initialSync configuration');
        const limit = sync?.readyGroupLimit === undefined || sync.readyGroupLimit === 0 ? 5 : sync.readyGroupLimit;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
            || (sync?.waitForAllGroups !== undefined && typeof sync.waitForAllGroups !== 'boolean'))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Invalid initialSync configuration');
        return { readyGroupLimit: limit, waitForAllGroups: sync?.waitForAllGroups ?? false };
    }
    /** 复制目录策略，外部修改配置对象不能改变现有Client的后台调度。 */
    private readonly directoryPolicy: { reconcileIntervalMs: number };
    private static normalizeDirectoryPolicy(value: UserConfig['directory']): { reconcileIntervalMs: number } {
        if(value!==undefined&&(value===null||typeof value!=='object'||Array.isArray(value)))
            throw new GatewayBusinessError('INVALID_ARGUMENT','Invalid directory configuration');
        const interval=value?.reconcileIntervalMs??1800000;
        if(!Number.isSafeInteger(interval)||interval<1)
            throw new GatewayBusinessError('INVALID_ARGUMENT','directory.reconcileIntervalMs must be positive');
        return {reconcileIntervalMs:interval};
    }
    /** 流式回放策略独立复制；observer 集合在订阅点注册，与此策略解耦。 */
    private readonly streamingPolicy?: { enabled: true };
    private static normalizeStreamingPolicy(streaming: UserConfig['streaming']): { enabled: true } | undefined {
        if (streaming === undefined) return undefined;
        if (streaming === null || typeof streaming !== 'object' || Array.isArray(streaming)
            || Object.keys(streaming).some(key => key !== 'enabled')
            || (streaming.enabled !== undefined && typeof streaming.enabled !== 'boolean'))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Invalid streaming configuration');
        return streaming.enabled === true ? { enabled: true } : undefined;
    }
    private streamingIntegrationConfig(): Business.ClientConfig['streaming'] {
        return this.streamingPolicy;
    }
    static create(options: ClientOptions, userConfig?: UserConfig): Client {
        const selected = selectLoginOptions(options);
        // Administrator lifetimes never replace or reuse the ordinary user singleton.
        if (selected.accessKeyID || selected.credentialProvider) return new Client(selected, userConfig);
        if (globalClient && userConfig?.relayRequestDiagnostics !== undefined && globalClient.relayRequestDiagnostics !== userConfig.relayRequestDiagnostics)
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Client relayRequestDiagnostics differs; close it before changing diagnostics policy');
        // 同一单例不能静默切换 Ready 边界，修改策略前应先关闭旧实例。
        if (globalClient && userConfig?.relayMaxDataBytes !== undefined && globalClient.config.relayMaxDataBytes() !== userConfig.relayMaxDataBytes)
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Client relayMaxDataBytes differs; close it before changing relay policy');
        if (globalClient && userConfig?.readinessMode !== undefined && globalClient.readinessMode !== userConfig.readinessMode)
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Client readinessMode differs; close it before changing readiness policy');
        if (globalClient && userConfig?.initialSync !== undefined
            && JSON.stringify(globalClient.messageInitialSync) !== JSON.stringify(Client.normalizeMessageSync(userConfig.initialSync)))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Client initialSync differs; close it before changing synchronization policy');
        if (globalClient && userConfig?.streaming !== undefined
            && JSON.stringify(globalClient.streamingPolicy) !== JSON.stringify(Client.normalizeStreamingPolicy(userConfig.streaming)))
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Client streaming differs; close it before changing stream policy');
        if(globalClient&&userConfig?.directory!==undefined&&JSON.stringify(globalClient.directoryPolicy)!==JSON.stringify(Client.normalizeDirectoryPolicy(userConfig.directory)))
            throw new GatewayBusinessError('INVALID_ARGUMENT','Client directory policy differs; close it before changing directory policy');
        if (globalClient && userConfig?.clientId !== undefined && globalClient.config.clientId() !== userConfig.clientId) {
            throw new Error('Client clientId differs; close it before creating another client');
        }
        if (globalClient && JSON.stringify(globalClient.loginOptions) !== JSON.stringify(selected)) {
            throw new Error('Client already initialized with different credentials; close it before creating another client');
        }
        if (!globalClient) {
            globalClient = new Client(options, userConfig);
            globalClient.registerModelOperations();
        }
        return globalClient;
    }
    private registerModelOperations(): void { registerModelOperations({ skillSetEnabled: async (ctx, skillName, enabled) => { this.checkOpen(); await (await this.buildSkillManager(ctx)).setSkillEnabled(ctx, { skillNames: [skillName], enabled }); } }); }
    static resetInstance(): void {
        globalClient = null;
    }
    constructor(options: ClientOptions, userConfig: UserConfig = {}) {
        if (userConfig.relayRequestDiagnostics !== undefined && typeof userConfig.relayRequestDiagnostics !== 'boolean')
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Invalid relayRequestDiagnostics configuration');
        this.relayRequestDiagnostics = userConfig.relayRequestDiagnostics ?? true;
        this.readinessMode = userConfig.readinessMode ?? 'legacy';
        if (!['legacy','scoped'].includes(this.readinessMode) || this.readinessMode === 'scoped' && userConfig.initialSync?.waitForAllGroups === true)
            throw new GatewayBusinessError('INVALID_ARGUMENT', 'Scoped readiness requires on-demand synchronization');
        this.messageInitialSync = Client.normalizeMessageSync(userConfig.initialSync);
        this.directoryPolicy = Client.normalizeDirectoryPolicy(userConfig.directory);
        this.streamingPolicy = Client.normalizeStreamingPolicy(userConfig.streaming);
        this.loginOptions = selectLoginOptions(options);
        this.config = mergeToInternal(userConfig);
        if (this.loginOptions.accessKeyID || this.loginOptions.credentialProvider) {
            this.administration = new Administration(this.loginOptions, this.config);
            return;
        }
        this.credential = new AuthCodeCredential(this.loginOptions.authCode ?? '', this.config.clientId(), this.createAnonymousClient(), this.config.logger(), this.config.authCodeRefreshInterval(), this.config.loginTokenDefaultExpiry(), this.loginOptions.loginToken ? {
            loginToken: this.loginOptions.loginToken,
            sessionId: this.loginOptions.sessionId!,
            endUserId: this.loginOptions.endUserId!,
        } : undefined, this.loginOptions.loginRegionId);
        this.container = new ServiceContainer(this.config, this.credential, this.loginOptions.organizationId ? {
            organizationId: this.loginOptions.organizationId,
            username: this.loginOptions.username!, password: this.loginOptions.password!,
            regionId: this.loginOptions.loginRegionId,
        } : undefined);
    }
    async buildAspManager(context: ExecutionContext): Promise<AspManager> {
        this.checkUser();
        if (this._aspManager) {
            return this._aspManager;
        }
        const ctx = withId(context, generateId());
        const mgr = await AspManager.buildAspManager(ctx, this.container);
        if (mgr) {
            this._aspManager = mgr;
        }
        return mgr as AspManager;
    }
    async buildSkillManager(context: ExecutionContext): Promise<SkillManager> {
        this.checkUser();
        if (this._skillManager) {
            return this._skillManager;
        }
        const ctx = withId(context, generateId());
        const mgr = await SkillManager.buildSkillManager(ctx, this.container);
        this._skillManager = mgr;
        return mgr;
    }
    getAuthCodeCredential(): AuthCodeCredential {
        this.checkUser();
        return this.credential;
    }
    async close(): Promise<void> {
        if (this.closed)
            return;
        this.closed = true;
        this.administration?.close();
        this.userDesktopOperations?.close();
        this.credentialUpdateController?.abort();
        await this.gatewayService?.close();
        this.gatewayAuth?.close();
        this._skillManager = null;
        this._aspManager = null;
        await this.container?.close();
        if (globalClient === this) {
            globalClient = null;
        }
    }
    async logout(): Promise<void> {
        // Identity removal must fence the new transport before legacy credentials reset.
        this.closed = true;
        this.administration?.close();
        this.userDesktopOperations?.close();
        this.credentialUpdateController?.abort();
        await this.gatewayService?.close();
        this.gatewayAuth?.close();
        if (globalClient === this)
            globalClient = null;
        // 1. 清空 Manager 缓存
        this._skillManager = null;
        this._aspManager = null;
        // 2. 重置 Container（停止 IM、EventCenter、Token 刷新等）
        await this.container?.reset();
        // 3. 清空当前凭证引用
        this.credential = null as unknown as AuthCodeCredential;
    }
    private createAnonymousClient() {
        return new AnonymousClient({
            endpoint: this.config.appStreamEndpoint(),
            version: '2021-09-03',
            timeout: this.config.timeout(),
            logger: this.config.logger(),
        });
    }
}
