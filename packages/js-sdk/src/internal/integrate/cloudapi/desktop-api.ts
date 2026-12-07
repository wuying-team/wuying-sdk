/**
 * Desktop 相关 CloudAPI
 * 对应 Go 版本: internal/integrate/cloudapi/desktop_api.go
 *
 * Desktop API 使用 ecd::2020-10-02 版本（salesEndpoint 端点，与 Go 版本一致）。
 * 通过 AnonymousClient 调用 POP API。
 */

import { AnonymousClient,resourceRequestId } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import { BusinessError } from '../../service/business/common';
import type { GenerateSceneKeyResponse } from '../../../model/scene';

// Desktop API 使用 ecd::2020-10-02 版本（与 Go 版本一致）
const DESKTOP_API_VERSION = '2020-10-02';

// ========== 请求参数类型 ==========

export interface DescribeDesktopsParams {
  loginToken: string;
  sessionId: string;
  clientId: string;
  regionId?: string;
  desktopIds?: string[];
  queryFotaUpdate?: boolean;
  protocolType?: string;   // "0"=HDX, "1"=ASP, 默认 "1"
  maxResults?: number;
  nextToken?: string;
}

export interface ApproveFotaUpdateParams {
  loginToken: string;
  sessionId: string;
  clientId: string;
  regionId?: string;
  desktopId: string;
  appVersion: string;
  uuid?: string;           // backend name: clientUuid
  targetStatus?: string;
}

export interface GenerateSceneUrlParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  clientId: string;
  regionId?: string;
  desktopId: string;
  scene?: string;
  clientOS?: string;
  clientType?: string;
  uuid?: string;
}

export interface DescribeUserResourceFeaturesParams {
  loginToken: string;
  sessionId: string;
  clientId: string;
  regionId?: string;
  desktopId: string;
}

// ========== 响应类型 ==========

export interface DesktopInfoEntry {
  desktopId: string;
  desktopName: string;
  desktopStatus: string;
  fotaUpdate?: {
    newDcdVersion: string;
    /** 当前桌面已安装的应用版本（DescribeDesktops 响应 FotaUpdate.CurrentAppVersion）。 */
    currentAppVersion?: string;
    /** 可升级到的目标应用版本（DescribeDesktops 响应 FotaUpdate.NewAppVersion）。 */
    newAppVersion?: string;
    /** 发布说明（DescribeDesktops 响应 FotaUpdate.ReleaseNote）。 */
    releaseNote?: string;
    /** 升级包大小（字节，DescribeDesktops 响应 FotaUpdate.Size）。 */
    size?: number;
  };
}

export interface DescribeDesktopsResponse {
  requestId: string;
  nextToken: string;
  desktops: DesktopInfoEntry[];
}

export interface ApproveFotaUpdateResponse {
  requestId: string;
}

export interface GenerateSceneUrlResponse {
  requestId: string;
  url: string;
  expireTime: string;
}

export interface DescribeUserResourceFeaturesResponse {
  requestId: string;
  success: boolean;
  count: number;
  data: ResourceFeatureData[];
}

export interface ResourceFeatureData {
  resourceId: string;
  resourceType: string;
  resourceFeatures: ResourceFeature[];
}

export interface ResourceFeature {
  featureType: string;
  featureList: FeatureItem[];
}

export interface FeatureItem {
  featureId: string;
  featureName: string;
  featureScene: string;
  featureGroup: string;
  featureStatus: string;
  icon: string;
}

// ========== 辅助函数 ==========

/**
 * 将数组参数序列化为 POP API repeatList 格式（索引从 1 开始）
 * 例如: ['a', 'b'] → { 'DesktopId.1': 'a', 'DesktopId.2': 'b' }
 */
function appendRepeatList(
  params: Record<string, string>,
  prefix: string,
  values?: string[],
): void {
  if (!values || values.length === 0) return;
  values.forEach((value, index) => {
    params[`${prefix}.${index + 1}`] = value;
  });
}

// ========== API 函数 ==========

/**
 * 查询桌面列表（可选 FOTA 升级检测）
 *
 * @api Action: DescribeDesktops, Version: 2020-10-02
 * @description DesktopIds 使用 POP repeatList 编码 (DesktopId.1, DesktopId.2, ...)
 *
 * @param client - 匿名客户端（sales 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 桌面列表响应
 */
export async function describeDesktops(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeDesktopsParams,
): Promise<DescribeDesktopsResponse> {
  if (!params.clientId) {
    throw new Error('ecd: DescribeDesktops: ClientId is required');
  }

  const businessParams: Record<string, string> = {};

  // RegionId 默认 cn-shanghai
  businessParams['RegionId'] = params.regionId || 'cn-shanghai';
  businessParams['ClientId'] = params.clientId;

  if (params.loginToken) businessParams['LoginToken'] = params.loginToken;
  if (params.sessionId) businessParams['SessionId'] = params.sessionId;

  // DesktopId repeatList
  appendRepeatList(businessParams, 'DesktopId', params.desktopIds);

  if (params.queryFotaUpdate) {
    businessParams['QueryFotaUpdate'] = 'true';
  }

  // ProtocolType 默认 "1" (ASP)
  businessParams['ProtocolType'] = params.protocolType || '1';

  if (params.maxResults && params.maxResults > 0) {
    businessParams['MaxResults'] = String(params.maxResults);
  }
  if (params.nextToken) {
    businessParams['NextToken'] = params.nextToken;
  }

  const response = await client.doAnonymousRPC(
    context,
    'DescribeDesktops',
    DESKTOP_API_VERSION,
    businessParams,
  );

  // 解析响应
  const rawDesktops = (response.Desktops ?? []) as Array<Record<string, unknown>>;
  const desktops: DesktopInfoEntry[] = rawDesktops.map((d) => {
    const entry: DesktopInfoEntry = {
      desktopId: (d.DesktopId ?? '') as string,
      desktopName: (d.DesktopName ?? '') as string,
      desktopStatus: (d.DesktopStatus ?? '') as string,
    };
    const fotaRaw = d.FotaUpdate as Record<string, unknown> | undefined;
    if (fotaRaw) {
      const newDcd = (fotaRaw.NewDcdVersion ?? '') as string;
      const currentApp = fotaRaw.CurrentAppVersion as string | undefined;
      const newApp = fotaRaw.NewAppVersion as string | undefined;
      const releaseNote = fotaRaw.ReleaseNote as string | undefined;
      const sizeRaw = fotaRaw.Size;
      // 只要响应中存在 FotaUpdate 子节点，就传递出去（即使 newDcdVersion 为空），
      // 以便上层能拿到当前版本信息 CurrentAppVersion。
      if (newDcd || currentApp || newApp || releaseNote || sizeRaw != null) {
        entry.fotaUpdate = {
          newDcdVersion: newDcd,
        };
        if (currentApp != null) entry.fotaUpdate.currentAppVersion = currentApp;
        if (newApp != null) entry.fotaUpdate.newAppVersion = newApp;
        if (releaseNote != null) entry.fotaUpdate.releaseNote = releaseNote;
        if (sizeRaw != null) {
          const sizeNum = typeof sizeRaw === 'number' ? sizeRaw : Number(sizeRaw);
          if (!Number.isNaN(sizeNum)) entry.fotaUpdate.size = sizeNum;
        }
      }
    }
    return entry;
  });

  return {
    requestId: (response.RequestId ?? '') as string,
    nextToken: (response.NextToken ?? '') as string,
    desktops,
  };
}

/**
 * 触发桌面 FOTA 升级
 *
 * @api Action: ApproveFotaUpdate, Version: 2020-10-02
 * @description Uuid 字段映射为后端参数 clientUuid
 *
 * @param client - 匿名客户端（sales 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 响应（仅 RequestId）
 */
export async function approveFotaUpdate(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ApproveFotaUpdateParams,
): Promise<ApproveFotaUpdateResponse> {
  if (!params.clientId) {
    throw new Error('ecd: ApproveFotaUpdate: ClientId is required');
  }
  if (!params.loginToken) {
    throw new Error('ecd: ApproveFotaUpdate: LoginToken is required');
  }
  if (!params.appVersion) {
    throw new Error('ecd: ApproveFotaUpdate: AppVersion is required');
  }

  const businessParams: Record<string, string> = {};

  // RegionId 默认 cn-shanghai
  businessParams['RegionId'] = params.regionId || 'cn-shanghai';
  businessParams['ClientId'] = params.clientId;
  businessParams['LoginToken'] = params.loginToken;

  if (params.sessionId) businessParams['SessionId'] = params.sessionId;
  if (params.desktopId) businessParams['DesktopId'] = params.desktopId;
  businessParams['AppVersion'] = params.appVersion;

  // Uuid 映射为 clientUuid（与 Go 版本一致）
  if (params.uuid) businessParams['clientUuid'] = params.uuid;
  if (params.targetStatus) businessParams['TargetStatus'] = params.targetStatus;

  const response = await client.doAnonymousRPC(
    context,
    'ApproveFotaUpdate',
    DESKTOP_API_VERSION,
    businessParams,
    { resourceOperation: true },
  );
  const requestId=resourceRequestId(response.RequestId,[params.loginToken,params.sessionId??'']);
  if (!requestId)
    throw new BusinessError('PROTOCOL_ERROR', 'Invalid or missing FOTA request ID; reconcile before retrying', 'unknown');
  return { requestId };
}

/**
 * 生成场景 URL
 *
 * @api Action: GenerateSceneUrl, Version: 2020-10-02
 * @description 根据桌面 ID 和场景标识生成可访问的场景 URL
 *
 * @param client - 匿名客户端（sales 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 场景 URL 响应
 */
export async function generateSceneUrl(
  client: AnonymousClient,
  context: ExecutionContext,
  params: GenerateSceneUrlParams,
): Promise<GenerateSceneUrlResponse> {
  if (!params.clientId) {
    throw new Error('ecd: GenerateSceneUrl: ClientId is required');
  }
  if (!params.loginToken) {
    throw new Error('ecd: GenerateSceneUrl: LoginToken is required');
  }
  if (!params.desktopId) {
    throw new Error('ecd: GenerateSceneUrl: DesktopId is required');
  }

  const businessParams: Record<string, string> = {};

  // RegionId 默认 cn-shanghai
  businessParams['RegionId'] = params.regionId || 'cn-shanghai';
  businessParams['ClientId'] = params.clientId;
  businessParams['LoginToken'] = params.loginToken;

  if (params.sessionId) businessParams['SessionId'] = params.sessionId;
  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  businessParams['DesktopId'] = params.desktopId;

  if (params.scene) businessParams['Scene'] = params.scene;
  if (params.clientOS) businessParams['ClientOS'] = params.clientOS;
  if (params.clientType) businessParams['ClientType'] = params.clientType;
  if (params.uuid) businessParams['Uuid'] = params.uuid;

  const response = await client.doAnonymousRPC(
    context,
    'GenerateSceneUrl',
    DESKTOP_API_VERSION,
    businessParams,
    { resourceOperation: true },
  );
  const requestId = resourceRequestId(response.RequestId, [params.loginToken, params.sessionId]);
  const url = sceneServiceUrl(response.Url, false);
  if (!requestId || !url || response.ExpireTime !== undefined && typeof response.ExpireTime !== 'string')
    throw new BusinessError('PROTOCOL_ERROR', 'Invalid scene URL acknowledgement; reconcile before retrying', 'unknown');
  return {
    requestId,
    url,
    expireTime: (response.ExpireTime ?? '') as string,
  };
}

function sceneServiceUrl(value: unknown, allowBare: boolean): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192 || /\p{Cc}/u.test(value)) return;
  const candidate = allowBare ? value.trim() : value;
  const text = allowBare && !candidate.includes('://') ? 'https://' + candidate : candidate;
  try { const url = new URL(text); if (url.protocol === 'https:' && !url.username && !url.password) return text; } catch { /* malformed acknowledgement */ }
}

/** GenerateSceneKey is distinct from a signed scene URL; never concatenate its key into a URL. */
export async function generateSceneKey(client: AnonymousClient, context: ExecutionContext, params: GenerateSceneUrlParams): Promise<GenerateSceneKeyResponse> {
  if (!params.clientId || !params.loginToken || !params.desktopId || !params.regionId)
    throw new BusinessError('INVALID_ARGUMENT', 'Scene key requires credentials and a target resource region');
  const request: Record<string, string> = { RegionId: params.regionId, ClientId: params.clientId,
    LoginToken: params.loginToken, DesktopId: params.desktopId, Scene: params.scene || 'AgentGateway' };
  if (params.sessionId) request.SessionId = params.sessionId;
  if (params.loginRegionId) request.LoginRegionId = params.loginRegionId;
  const response = await client.doAnonymousRPC(context, 'GenerateSceneKey', DESKTOP_API_VERSION, request, { resourceOperation: true });
  const secrets = [params.loginToken, params.sessionId], requestId = resourceRequestId(response.RequestId, secrets);
  const baseUrl = sceneServiceUrl(response.BaseUrl, true), key = resourceRequestId(response.Key, secrets);
  const expiry = typeof response.ExpireTime === 'string' ? response.ExpireTime.trim() : response.ExpireTime;
  const validExpiry = (value: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
  if (!requestId || !baseUrl || !key || expiry !== undefined && expiry !== null && (typeof expiry !== 'string' || expiry !== '' && !validExpiry(expiry)))
    throw new BusinessError('PROTOCOL_ERROR', 'Invalid scene key acknowledgement; reconcile before retrying', 'unknown');
  return { requestId, baseUrl, key, ...(typeof expiry === 'string' && expiry ? { expireTime: expiry } : {}) };
}

/**
 * 查询桌面配置的应用/服务功能列表（内部使用）
 *
 * @api Action: DescribeUserResourceFeatures, Version: 2020-10-02
 * @description 使用 RepeatList 格式传入 FeatureTypeList 和 Resources
 *
 * @param client - 匿名客户端（sales 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 资源功能列表响应
 */
export async function describeUserResourceFeatures(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeUserResourceFeaturesParams,
): Promise<DescribeUserResourceFeaturesResponse> {
  if (!params.clientId) {
    throw new Error('ecd: DescribeUserResourceFeatures: ClientId is required');
  }
  if (!params.loginToken) {
    throw new Error('ecd: DescribeUserResourceFeatures: LoginToken is required');
  }
  if (!params.desktopId) {
    throw new Error('ecd: DescribeUserResourceFeatures: DesktopId is required');
  }

  const businessParams: Record<string, string> = {};

  // RegionId 默认 cn-shanghai
  businessParams['RegionId'] = params.regionId || 'cn-shanghai';
  businessParams['ClientId'] = params.clientId;
  businessParams['LoginToken'] = params.loginToken;

  if (params.sessionId) businessParams['SessionId'] = params.sessionId;

  businessParams['ClientType'] = 'SDK';

  // FeatureTypeList RepeatList 格式
  businessParams['FeatureTypeList.1'] = 'PortService';

  // Resources RepeatList 格式
  businessParams['Resources.1.ResourceType'] = 'Desktop';
  businessParams['Resources.1.ResourceId'] = params.desktopId;

  const response = await client.doAnonymousRPC(
    context,
    'DescribeUserResourceFeatures',
    DESKTOP_API_VERSION,
    businessParams,
  );

  // 解析响应（PascalCase → camelCase）
  const rawData = (response.Data ?? []) as Array<Record<string, unknown>>;
  const data: ResourceFeatureData[] = rawData.map((item) => {
    const rawFeatures = (item.ResourceFeatures ?? []) as Array<Record<string, unknown>>;
    const resourceFeatures: ResourceFeature[] = rawFeatures.map((rf) => {
      const rawFeatureList = (rf.FeatureList ?? []) as Array<Record<string, unknown>>;
      const featureList: FeatureItem[] = rawFeatureList.map((fl) => ({
        featureId: (fl.FeatureId ?? '') as string,
        featureName: (fl.FeatureName ?? '') as string,
        featureScene: (fl.FeatureScene ?? '') as string,
        featureGroup: (fl.FeatureGroup ?? '') as string,
        featureStatus: (fl.FeatureStatus ?? '') as string,
        icon: (fl.Icon ?? '') as string,
      }));
      return {
        featureType: (rf.FeatureType ?? '') as string,
        featureList,
      };
    });
    return {
      resourceId: (item.ResourceId ?? '') as string,
      resourceType: (item.ResourceType ?? '') as string,
      resourceFeatures,
    };
  });

  return {
    requestId: (response.RequestId ?? '') as string,
    success: (response.Success ?? false) as boolean,
    count: (response.Count ?? 0) as number,
    data,
  };
}
