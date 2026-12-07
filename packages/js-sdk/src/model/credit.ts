/**
 * Credit（积分）模型定义
 * 对应 Go 版本: model/credit.go
 */

/** 积分套餐绑定的 Agent 信息。 */
export interface CreditPackageAgent {
  agentId: string;
  usedCredit: string;
  totalCredit: string;
  expiredTime: string;
}

/** 积分使用信息。 */
export interface CreditUsageInfo {
  usageInfoList: CreditUsageInfoItem[];
}

/** 单条积分使用明细。 */
export interface CreditUsageInfoItem {
  usageInfoKey: string;
  usageInfo: CreditUsageData;
}

/** 积分使用趋势单点数据。 */
export interface CreditTrendItem {
  usedCredit: number;
  timePoint: string;
}

/**
 * 积分使用详情数据（Agent 模式和 User 模式字段合集）。
 * periodTotalCredit / periodUsedCredit 已在 API 解析层除以 100000 换算成积分单位。
 */
export interface CreditUsageData {
  // 两种模式共有
  totalUsedCredit: number;
  dayUsedCredit: number;
  weekUsedCredit: number;

  // 周期内额度与已用量（API 原始值 / 100000 后的积分单位）
  periodTotalCredit: number;
  periodUsedCredit: number;

  // Agent 模式特有（可选）
  totalCredit?: number;
  warnPercent?: number;

  // User 模式特有（可选）
  currentRemainCredit?: number;
  currentInstanceId?: string;
  remainCredit?: number;
  currentTotalCredit?: number;
  currentUsedCredit?: number;
  creditTrendList?: CreditTrendItem[];
}

/** 查询积分使用信息的请求参数。 */
export interface DescribeCreditUsageInfoRequest {
  usageType?: string;
  agentIds?: string[];    // Agent ID 列表，映射为 POP 的 InstanceIds
  fillAgent?: boolean;    // 映射为 POP 的 FillInstance
}
