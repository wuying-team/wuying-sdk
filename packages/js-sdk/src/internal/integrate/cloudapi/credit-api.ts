/**
 * Credit 相关 CloudAPI
 * 对应 Go 版本: internal/integrate/cloudapi/credit_api.go
 *
 * Credit API 使用 ecd::2020-10-02 版本（salesEndpoint 端点，与 Go 版本一致）。
 * 通过 AnonymousClient 调用 POP API。
 */

import { AnonymousClient } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import { CreditPackageAgent, CreditUsageInfoItem, CreditUsageData, CreditTrendItem } from '../../../model/credit';

// Credit API 使用 ecd::2020-10-02 版本（与 Go 版本一致）
const CREDIT_API_VERSION = '2020-10-02';

// POP 周期类积分字段（PeriodTotalCredit / PeriodUsedCredit）的换算系数：原始值 / 100000 = 实际积分。
const CREDIT_PERIOD_UNIT = 100000;

// ========== 请求参数类型 ==========

export interface DescribeCreditPackageAgentsParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  agentType?: string;
  agentIds?: string[];
  fillAgent?: boolean;
}

export interface DescribeCreditUsageInfoParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  usageType?: string;
  instanceIds?: string[];   // POP 参数: InstanceIds
  fillInstance?: boolean;   // POP 参数: FillInstance
}

// ========== 响应类型 ==========

export interface DescribeCreditPackageAgentsResponse {
  requestId: string;
  agents: CreditPackageAgent[];
}

export interface DescribeCreditUsageInfoResponse {
  requestId: string;
  usageInfoList: CreditUsageInfoItem[];
}

// ========== 辅助函数 ==========

/**
 * 将数组参数序列化为 POP API 格式（索引从 1 开始）
 * 例如: ['a', 'b'] → { 'Param.1': 'a', 'Param.2': 'b' }
 */
function appendListParam(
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
 * 查询积分套餐绑定的 Agent 列表
 *
 * @api Action: AnonymousDescribeCreditPackageAgents, Version: 2020-10-02
 *
 * @param client - 匿名客户端（sales 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 积分套餐 Agent 列表
 */
export async function describeCreditPackageAgents(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeCreditPackageAgentsParams,
): Promise<DescribeCreditPackageAgentsResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: AnonymousDescribeCreditPackageAgents: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: AnonymousDescribeCreditPackageAgents: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.agentType) businessParams['AgentType'] = params.agentType;
  appendListParam(businessParams, 'AgentIds', params.agentIds);
  if (params.fillAgent) businessParams['FillAgent'] = 'true';

  const response = await client.doAnonymousRPC(
    context,
    'AnonymousDescribeCreditPackageAgents',
    CREDIT_API_VERSION,
    businessParams,
  );

  const rawAgents = (response.Agents ?? []) as Array<Record<string, unknown>>;
  const agents: CreditPackageAgent[] = rawAgents.map((a) => ({
    agentId: (a.AgentId ?? '') as string,
    usedCredit: (a.UsedCredit ?? '') as string,
    totalCredit: (a.TotalCredit ?? '') as string,
    expiredTime: (a.ExpiredTime ?? '') as string,
  }));

  return {
    requestId: (response.RequestId ?? '') as string,
    agents,
  };
}

/**
 * 查询积分使用信息
 *
 * @api Action: AnonymousDescribeCreditUsageInfo, Version: 2020-10-02
 *
 * @param client - 匿名客户端（sales 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 积分使用信息
 */
export async function describeCreditUsageInfo(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeCreditUsageInfoParams,
): Promise<DescribeCreditUsageInfoResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: AnonymousDescribeCreditUsageInfo: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: AnonymousDescribeCreditUsageInfo: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.usageType) businessParams['UsageType'] = params.usageType;
  appendListParam(businessParams, 'InstanceIds', params.instanceIds);
  if (params.fillInstance) businessParams['FillInstance'] = 'true';

  const response = await client.doAnonymousRPC(
    context,
    'AnonymousDescribeCreditUsageInfo',
    CREDIT_API_VERSION,
    businessParams,
  );

  const rawUsageInfoList = (response.UsageInfoList ?? []) as Array<Record<string, unknown>>;
  const usageInfoList: CreditUsageInfoItem[] = rawUsageInfoList.map((item) => {
    const rawUsageInfo = (item.UsageInfo ?? {}) as Record<string, unknown>;
    const rawTrendList = (rawUsageInfo.CreditTrendList ?? []) as Array<Record<string, unknown>>;
    const creditTrendList: CreditTrendItem[] = rawTrendList.map((t) => ({
      usedCredit: (t.UsedCredit ?? 0) as number,
      timePoint: (t.TimePoint ?? '') as string,
    }));

    const rawPeriodTotal = (rawUsageInfo.PeriodTotalCredit ?? 0) as number;
    const rawPeriodUsed = (rawUsageInfo.PeriodUsedCredit ?? 0) as number;

    const usageInfo: CreditUsageData = {
      // 共有字段
      totalUsedCredit: (rawUsageInfo.TotalUsedCredit ?? 0) as number,
      dayUsedCredit: (rawUsageInfo.DayUsedCredit ?? 0) as number,
      weekUsedCredit: (rawUsageInfo.WeekUsedCredit ?? 0) as number,
      // 周期内额度与已用量（API 原始值 / 100000）
      periodTotalCredit: rawPeriodTotal / CREDIT_PERIOD_UNIT,
      periodUsedCredit: rawPeriodUsed / CREDIT_PERIOD_UNIT,
      // Agent 模式特有
      totalCredit: (rawUsageInfo.TotalCredit ?? 0) as number,
      warnPercent: (rawUsageInfo.WarnPercent ?? 0) as number,
      // User 模式特有
      currentRemainCredit: (rawUsageInfo.CurrentRemainCredit ?? 0) as number,
      currentInstanceId: (rawUsageInfo.CurrentInstanceId ?? '') as string,
      remainCredit: (rawUsageInfo.RemainCredit ?? 0) as number,
      currentTotalCredit: (rawUsageInfo.CurrentTotalCredit ?? 0) as number,
      currentUsedCredit: (rawUsageInfo.CurrentUsedCredit ?? 0) as number,
      creditTrendList,
    };

    return {
      usageInfoKey: (item.UsageInfoKey ?? '') as string,
      usageInfo,
    };
  });

  return {
    requestId: (response.RequestId ?? '') as string,
    usageInfoList,
  };
}
