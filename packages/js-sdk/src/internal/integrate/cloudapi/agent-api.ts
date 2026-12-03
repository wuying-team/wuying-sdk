import { AnonymousClient } from './anonymous-client';

import { ExecutionContext } from '../../../model/credential';

import { ListAgentInstancesResponse } from './types';

const AGENT_API_VERSION = '2021-09-03';

export interface AgentInstanceRuntimeResourceInfo {
  /** 资源 ID（桌面 ID） */
  resourceId: string;
  /** 资源状态 */
  resourceStatus: string;
  /** 资源名称 */
  resourceName: string;
  /** 本地设备名称 */
  localDeviceName: string;
}

export interface AgentInstanceItem {
  /** 阿里云用户 ID */
  aliUid: number;
  /** Agent 实例 ID */
  agentInstanceId: string;
  /** Agent 提供商 */
  agentProvider: string;
  /** Agent 实例名称 */
  agentInstanceName: string;
  /** Agent 实例状态 */
  agentInstanceStatus: string;
  /** 头像 URL */
  avatarUrl: string;
  /** 描述信息 */
  description: string;
  /** 运行时 ID */
  runtimeId: string;
  /** 运行时类型 */
  runtimeType: string;
  /** 区域 ID */
  regionId: string;
  /** 操作系统类型 */
  osType: string;
  /** Agent IM ID */
  agentImId: string;
  /** 简单角色类型 */
  simplePersonaType: string;
  /** 简单模型类型 */
  simpleModelType: string;
  /** Agent 平台类型: ENTERPRISE / JVS / ENTERPRISE_JVS */
  agentPlatform: string;
  /** 运行时资源信息（桌面/资源） */
  runtimeResourceInfo?: AgentInstanceRuntimeResourceInfo;
}

export interface ListAgentInstancesParams {
  /** 会话 ID */
  sessionId: string;
  /** 登录令牌 */
  loginToken: string;
  /** 登录区域 ID */
  loginRegionId?: string;
  /** 客户端标识符 */
  clientId?: string;
  /** 客户端操作系统 */
  clientOS?: string;
  /** 客户端版本 */
  clientVersion?: string;
  /** 客户端渠道 */
  clientChannel?: string;
  /** 设备 UUID */
  uuid?: string;
  /** Agent 实例名称（模糊匹配） */
  agentInstanceName?: string;
  /** Agent 实例 ID 列表 */
  agentInstanceIdList?: string[];
  /** Agent 提供商列表 */
  agentProviderList?: string[];
  /** 操作系统类型列表 */
  osTypeList?: string[];
  /** 运行时类型列表 */
  runtimeTypeList?: string[];
  /** Agent 平台类型过滤（ENTERPRISE / ENTERPRISE_JVS） */
  agentPlatform?: string;
  /** 已授权用户 ID 列表（POP API 序列化为 AuthUsers.1, AuthUsers.2 ...） */
  authUsers?: string[];
}

export async function listAgentInstances(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListAgentInstancesParams
): Promise<ListAgentInstancesResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: ListAgentInstances: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: ListAgentInstances: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.clientOS) businessParams['ClientOS'] = params.clientOS;
  if (params.clientVersion) businessParams['ClientVersion'] = params.clientVersion;
  if (params.clientChannel) businessParams['ClientChannel'] = params.clientChannel;
  if (params.uuid) businessParams['Uuid'] = params.uuid;
  if (params.agentInstanceName) businessParams['AgentInstanceName'] = params.agentInstanceName;
  if (params.agentPlatform) businessParams['AgentPlatform'] = params.agentPlatform;

  // 数组参数序列化：索引从 1 开始（阿里云 POP API 标准）
  appendListParam(businessParams, 'AgentInstanceIdList', params.agentInstanceIdList);
  appendListParam(businessParams, 'AgentProviderList', params.agentProviderList);
  appendListParam(businessParams, 'OsTypeList', params.osTypeList);
  appendListParam(businessParams, 'RuntimeTypeList', params.runtimeTypeList);
  appendListParam(businessParams, 'AuthUsers', params.authUsers);

  const response = await client.doAnonymousRPC(
    context,
    'ListAgentInstances',
    AGENT_API_VERSION,
    businessParams
  );

  // 响应数据在 Data 字段中（与 Go 版本一致）
  const dataArray = response.Data || response.Instances || response.Agents || [];
  const agents: AgentInstanceItem[] = Array.isArray(dataArray)
    ? dataArray.map((item: Record<string, unknown>) => {
        const rri = item.RuntimeResourceInfo as Record<string, unknown> | undefined;
        const runtimeResourceInfo: AgentInstanceRuntimeResourceInfo | undefined = rri
          ? {
              resourceId: (rri.ResourceId ?? '') as string,
              resourceStatus: (rri.ResourceStatus ?? '') as string,
              resourceName: (rri.ResourceName ?? '') as string,
              localDeviceName: (rri.LocalDeviceName ?? '') as string,
            }
          : undefined;
        return {
          aliUid: Number(item.AliUid ?? 0),
          agentInstanceId: (item.AgentInstanceId ?? item.InstanceId) as string,
          agentProvider: (item.AgentProvider ?? '') as string,
          agentInstanceName: (item.AgentInstanceName ?? item.InstanceName) as string,
          agentInstanceStatus: (item.AgentInstanceStatus ?? item.Status) as string,
          avatarUrl: (item.AvatarUrl ?? '') as string,
          description: (item.Description ?? '') as string,
          runtimeId: (item.RuntimeId ?? '') as string,
          runtimeType: (item.RuntimeType ?? '') as string,
          regionId: (item.RegionId ?? '') as string,
          osType: (item.OsType ?? '') as string,
          agentImId: (item.AgentImId ?? item.ImId) as string,
          simplePersonaType: (item.SimplePersonaType ?? '') as string,
          simpleModelType: (item.SimpleModelType ?? '') as string,
          agentPlatform: (item.AgentPlatform ?? '') as string,
          runtimeResourceInfo,
        };
      })
    : [];

  return {
    agents,
    totalCount: response.TotalCount as number ?? agents.length,
    requestId: response.RequestId as string,
  };
}

function appendListParam(
  params: Record<string, string>,
  prefix: string,
  values?: string[]
): void {
  if (!values || values.length === 0) return;
  values.forEach((value, index) => {
    params[`${prefix}.${index + 1}`] = value;
  });
}
