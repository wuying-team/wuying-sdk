import { ListPagination, splitListOptions, flattenPage, cloudListOwner } from '../internal/service/business/list-pagination';
import type { RunCommandRequest, SubscribeCommandRequest, RuntimeCommandListener, RuntimeCommandSubscription } from '../model/runtime-command';
import type { RuntimeCommands } from '../internal/integrate/cloudapi/runtime-commands';
import type * as M from '../model/business';
import { Service, runtime } from '../internal/service/business/service';
import { BusinessError } from '../internal/service/business/common';
/** Runtime directory and cloud resource operations share the root Client owner. */
import type { ExecutionContext } from '../model/credential';
import type { ServiceContainer } from '../internal/container/container';
import type { CreditPackageAgent, CreditUsageInfo } from '../model/credit';
import type { GenerateSceneKeyRequest, GenerateSceneKeyResponse } from '../model/scene';
import { CallOptionsFrom, executeWithCallback, type CallOption } from './call-options';
export interface DescribeCreditPackageAgentsRequest {
    agentType?: string;
    agentIds?: string[];
    fillAgent?: boolean;
}
export interface DescribeCreditUsageInfoRequest {
    usageType?: string;
    agentIds?: string[]; // Agent ID 列表，从 Agent 详情获取
    fillAgent?: boolean;
}
export interface ApproveFotaUpdateRequest {
    /**
     * Agent 运行资源 ID（来自 agent.runtimeResourceInfo.resourceId）
     */
    resourceId: string;
    /**
     * 目标应用版本（来自 agent.fotaUpdate.newFotaVersion）
     */
    appVersion: string;
    /**
     * 客户端 UUID（可选）
     */
    uuid?: string;
    /**
     * 目标状态（可选）
     */
    targetStatus?: string;
    /**
     * 区域 ID，默认 cn-shanghai
     */
    regionId?: string;
}
export interface GenerateSceneUrlRequest {
    /**
     * Agent 运行资源 ID（来自 agent.runtimeResourceInfo.resourceId）
     */
    desktopId: string;
    /**
     * 地域 ID，默认 cn-shanghai
     */
    regionId?: string;
    /** Explicit service/feature name or numeric port. Omitted/empty retains feature discovery. */
    scene?: string;
    clientOS?: string;
    clientType?: string;
    /** Client device identity; not an idempotency key. */
    uuid?: string;
}
export interface GenerateSceneUrlResponse {
    /**
     * 场景 URL 列表（对应 URS 返回的所有 Feature，逐个生成）
     */
    items: GenerateSceneUrlItem[];
}
export interface GenerateSceneUrlItem {
    /**
     * 请求 ID（用于问题排查）
     */
    requestId: string;
    /**
     * 场景 URL（默认有效期 2 小时）
     */
    url: string;
    /**
     * 对应的 Feature 信息
     */
    feature: SceneFeatureInfo;
}
export interface SceneFeatureInfo {
    featureId: string;
    featureName: string;
    icon: string;
}
function detectClientOS(): string {
    try {
        if (typeof navigator !== 'undefined' && navigator.userAgent) {
            const ua = navigator.userAgent;
            if (ua.includes('Mac'))
                return 'MacOS';
            if (ua.includes('Win'))
                return 'Windows';
            if (ua.includes('Linux'))
                return 'Linux';
            if (ua.includes('Android'))
                return 'Android';
            if (ua.includes('iPhone') || ua.includes('iPad'))
                return 'iOS';
            return '';
        }
        if (typeof process !== 'undefined' && process.platform) {
            switch (process.platform) {
                case 'darwin': return 'MacOS';
                case 'win32': return 'Windows';
                case 'linux': return 'Linux';
                default: return '';
            }
        }
    }
    catch {
        // 某些受限环境下访问 navigator/process 可能抛异常，静默返回空字符串
    }
    return '';
}

function sceneInput(value: unknown, name: string, max = 128): void {
    if (value !== undefined && (typeof value !== 'string' || value.length > max || value !== value.trim() || /\p{Cc}/u.test(value)))
        throw new BusinessError('INVALID_ARGUMENT', `Invalid ${name}`);
}
function sceneRegion(value: unknown, required = false): void {
    if (value === undefined || value === '') {
        if (required) throw new BusinessError('INVALID_ARGUMENT', 'Target resource region is required');
    } else if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(value)) {
        throw new BusinessError('INVALID_ARGUMENT', 'Invalid target resource region');
    }
}
export class RuntimeManager {
  private readonly listPagination = new ListPagination(() => this.runtimeService?.().paginationOwner?.() ?? cloudListOwner(this.container));
  async describeCreditPackageAgents(ctx: ExecutionContext, request: DescribeCreditPackageAgentsRequest & M.ListOptions = {}) {
    const [req, options] = splitListOptions(request);
    return this.listPagination.page(await this.readDescribeCreditPackageAgents(ctx, req), options, {method:'describeCreditPackageAgents', ...req});
  }
  async listRuntimes(ctx: M.Context, request: M.ListOptions = {}) { const [req, options] = splitListOptions(request); return this.listPagination.page(await this.readListRuntimes(ctx), options, {method: 'listRuntimes', ...req}); }
    constructor(private readonly container: ServiceContainer | undefined, private readonly checkOpen: () => void, private readonly runtimeService?: () => Service, private readonly commands?: RuntimeCommands) { }
    private directory() { this.checkOpen(); if (!this.runtimeService) throw new BusinessError('UNSUPPORTED', 'Runtime directory unavailable; use Client.buildRuntimeManager'); return this.runtimeService(); }
    private cloud() { if (!this.container) throw new BusinessError('UNSUPPORTED', 'Cloud runtime management unavailable'); return this.container; }
  private async readListRuntimes(ctx: M.Context): Promise<M.Runtime[]> { return (await this.directory().runtimes(ctx)).data; }
  async subscribeRuntimes(ctx: M.Context, observer: M.SubscriptionListener<M.Runtime[]>) { return this.directory().subscribeRuntimes(ctx, observer); }
  async getHostCapabilities(ctx:M.Context,req:M.RuntimeRef) { runtime(req);return this.directory().catalogQuery(ctx,req,():M.HostCapabilities=>{const no={supported:false,reasonCode:'REMOTE_HOST_CAPABILITY_NOT_NEGOTIATED'};return {...req,workspaceQuery:no,workspaceCreate:no,workspaceSearch:no,voice:no,plugins:no,clipboard:no};}); }
    private async readDescribeCreditPackageAgents(ctx: ExecutionContext, req?: DescribeCreditPackageAgentsRequest): Promise<CreditPackageAgent[]> {
        this.checkOpen();
        const agentType = req?.agentType || '';
        const agentIds = req?.agentIds || [];
        const fillAgent = req?.fillAgent || false;
        return this.cloud().creditService().describeCreditPackageAgents(ctx, agentType, agentIds, fillAgent);
    }
    async describeCreditUsageInfo(ctx: ExecutionContext, req?: DescribeCreditUsageInfoRequest): Promise<CreditUsageInfo> {
        this.checkOpen();
        return this.cloud().creditService().describeCreditUsageInfo(ctx, {
            usageType: req?.usageType,
            agentIds: req?.agentIds,
            fillAgent: req?.fillAgent,
        });
    }
    async approveFotaUpdate(ctx: ExecutionContext, req: ApproveFotaUpdateRequest, ...opts: CallOption[]): Promise<void> {
        this.checkOpen();
        if (!req) {
            throw new Error('wuying: ApproveFotaUpdate: request is required');
        }
        if (!req.resourceId) {
            throw new Error('wuying: ApproveFotaUpdate: resourceId is required');
        }
        if (!req.appVersion) {
            throw new Error('wuying: ApproveFotaUpdate: appVersion is required');
        }
        const callback = CallOptionsFrom(opts);
        await executeWithCallback<void>(callback, async () => {
            await this.cloud().desktopService().approveFotaUpdate(ctx, req.resourceId, req.appVersion, req.uuid || '', req.targetStatus || '', req.regionId || '');
        });
    }
    async generateSceneUrl(ctx: ExecutionContext, req: GenerateSceneUrlRequest, ...opts: CallOption[]): Promise<GenerateSceneUrlResponse | null> {
        this.checkOpen();
        if (!req) {
            throw new Error('wuying: GenerateSceneUrl: request is required');
        }
        req = { ...req };
        if (!req.desktopId) {
            throw new Error('wuying: GenerateSceneUrl: desktopId is required');
        }
        sceneRegion(req.regionId);
        for (const key of ['scene', 'clientOS', 'clientType', 'uuid'] as const) sceneInput(req[key], key, key === 'uuid' ? 512 : 128);
        const callback = CallOptionsFrom(opts);
        return executeWithCallback<GenerateSceneUrlResponse>(callback, async () => {
            if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
            // 1. 调用 DescribeUserResourceFeatures 获取所有可用 Feature
            const features: SceneFeatureInfo[] = [];
            if (req.scene) {
                features.push({ featureId: req.scene, featureName: '', icon: '' });
            } else try {
                const featuresResp = await this.cloud().desktopService().describeUserResourceFeatures(ctx, req.desktopId, req.regionId || '');
                if (featuresResp.data) {
                    for (const resource of featuresResp.data) {
                        for (const rf of resource.resourceFeatures || []) {
                            for (const feature of rf.featureList || []) {
                                if (feature.featureId) {
                                    features.push({
                                        featureId: feature.featureId || '',
                                        featureName: feature.featureName || '',
                                        icon: feature.icon || '',
                                    });
                                }
                            }
                        }
                    }
                }
            }
            catch (error) {
                if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
                this.cloud().config().logger().debug('[RuntimeManager] Scene feature discovery failed');
            }
            // 如果没有获取到任何 Feature，用空 scene 调一次
            if (features.length === 0) {
                features.push({ featureId: '', featureName: '', icon: '' });
            }
            // 2. 逐个 Feature 调用 GenerateSceneUrl（轮询），单个失败不影响其他
            const clientOS = req.clientOS || detectClientOS();
            const clientType = req.clientType || 'Web';
            const uuid = req.uuid || '';
            const items: GenerateSceneUrlItem[] = [];
            for (const feat of features) {
                if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
                try {
                    const result = await this.cloud().desktopService().generateSceneUrl(ctx, req.desktopId, req.regionId || '', feat.featureId, clientOS, clientType, uuid);
                    if (result && result.url) {
                        items.push({
                            requestId: result.requestId,
                            url: result.url,
                            feature: feat,
                        });
                    }
                }
                catch (error) {
                    // A selected scene must report failure. Unknown issuance cannot be
                    // hidden as an empty result or followed by another feature issuance.
                    if (req.scene || error instanceof BusinessError && (error.outcome === 'unknown' || ['CANCELLED', 'CLIENT_CLOSED'].includes(error.code))) throw error;
                    this.cloud().config().logger().debug('[RuntimeManager] Scene feature unavailable');
                }
            }
            return { items };
        });
    }
    /** Issue one key for the selected scene; caller owns authenticated use of BaseUrl + Key. */
    async generateSceneKey(ctx: ExecutionContext, req: GenerateSceneKeyRequest, ...opts: CallOption[]): Promise<GenerateSceneKeyResponse | null> {
        this.checkOpen();
        if (req) req = { ...req };
        if (!req || typeof req.desktopId !== 'string' || !req.desktopId.trim())
            throw new BusinessError('INVALID_ARGUMENT', 'Desktop ID is required');
        sceneRegion(req.regionId, true);
        sceneInput(req.scene, 'scene');
        return executeWithCallback(CallOptionsFrom(opts), () => this.cloud().desktopService().generateSceneKey(ctx, req.desktopId, req.regionId, req.scene || 'AgentGateway'));
    }
  async runCommand(ctx: ExecutionContext, request: RunCommandRequest, observer: RuntimeCommandListener): Promise<RuntimeCommandSubscription> {
    this.checkOpen();
    if (!this.commands) throw new BusinessError('UNSUPPORTED','User-mode command execution is reserved');
    return this.commands.run(ctx,request,observer);
  }
  async subscribeCommand(ctx: ExecutionContext, request: SubscribeCommandRequest, observer: RuntimeCommandListener): Promise<RuntimeCommandSubscription> {
    this.checkOpen();
    if (!this.commands) throw new BusinessError('UNSUPPORTED','User-mode command execution is reserved');
    return this.commands.observe(ctx,request,observer);
  }
}
