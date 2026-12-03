/**
 * Credit 路由方法
 * 对应 Go 版本: internal/router/credit_routes.go
 *
 * 实现了与 Credit 相关的路由方法，包括查询积分套餐 Agent 列表和积分使用信息。
 * 路由层主要负责：权限校验、调用 creditApi、格式转换、错误包装。
 * 当前仅支持 AuthTypeAuthCode 认证类型。
 */

import { Container, CreditRouter } from '../interfaces/interfaces';
import { ExecutionContext, AuthType, isUserLoginAuth } from '../../model/credential';
import { CreditPackageAgent, CreditUsageInfo, DescribeCreditUsageInfoRequest } from '../../model/credit';
import type { DescribeCreditUsageInfoParams } from '../integrate/cloudapi/credit-api';
import { AuthChecker, type Capability } from './auth-checker';
import { SDKError, ErrorCode } from '../../model/errors';
import { Logger } from '../../config/config';

/**
 * 通用错误，表示当前认证类型不支持该操作
 */
const errNotImplemented = new SDKError(
  'operation not implemented for this auth type',
  ErrorCode.ErrCodeNotInitialized,
);

/**
 * CreditRoutes 类
 * 封装了所有 Credit 相关的路由方法，实现 CreditRouter 接口。
 * 对应 Go 版本: type CreditRouter struct
 */
export class CreditRoutes implements CreditRouter {
  private readonly container: Container;
  private readonly logger: Logger;

  constructor(container: Container, logger: Logger) {
    this.container = container;
    this.logger = logger;
  }

  /**
   * 查询积分套餐绑定的 Agent 列表
   * 对应 Go 版本: credit_routes.go:DescribeCreditPackageAgents()
   */
  async describeCreditPackageAgents(
    ctx: ExecutionContext,
    agentType: string,
    agentIds: string[],
    fillAgent: boolean,
  ): Promise<CreditPackageAgent[]> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('DescribeCreditPackageAgents', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { describeCreditPackageAgents } = await import('../integrate/cloudapi/credit-api');
    const response = await describeCreditPackageAgents(
      this.container.salesClient(),
      ctx,
      {
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginRegionId: '',
        agentType,
        agentIds,
        fillAgent,
      },
    );

    this.logger.debug('DescribeCreditPackageAgents returned', { count: response.agents.length });
    return response.agents;
  }

  /**
   * 查询积分使用信息
   * 对应 Go 版本: credit_routes.go:DescribeCreditUsageInfo()
   */
  async describeCreditUsageInfo(
    ctx: ExecutionContext,
    req: DescribeCreditUsageInfoRequest,
  ): Promise<CreditUsageInfo> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('DescribeCreditUsageInfo', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const usageType = req?.usageType || '';
    const agentIds = req?.agentIds || [];
    const fillAgent = req?.fillAgent || false;

    // User 模式：不传 instanceIds 和 fillInstance
    // Agent 模式：透传 instanceIds（来自 agentIds）和 fillInstance（来自 fillAgent）
    const apiParams: DescribeCreditUsageInfoParams = {
      loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
      sessionId: cred.getSessionId ? cred.getSessionId() : '',
      loginRegionId: '',
      usageType,
    };
    if (usageType !== 'User') {
      apiParams.instanceIds = agentIds;     // Manager agentIds → POP InstanceIds
      apiParams.fillInstance = fillAgent;   // Manager fillAgent → POP FillInstance
    }

    const { describeCreditUsageInfo } = await import('../integrate/cloudapi/credit-api');
    const response = await describeCreditUsageInfo(
      this.container.salesClient(),
      ctx,
      apiParams,
    );

    this.logger.debug('DescribeCreditUsageInfo returned', { count: response.usageInfoList.length });
    return {
      usageInfoList: response.usageInfoList,
    };
  }

  /**
   * 权限检查辅助方法
   */
  private checkAuth(capability: Capability, authType: AuthType): void {
    try {
      AuthChecker.check(capability, authType);
    } catch (err) {
      if (err instanceof SDKError) {
        throw err;
      }
      throw new SDKError(
        `permission check failed: ${err instanceof Error ? err.message : String(err)}`,
        ErrorCode.ErrCodePermissionDenied,
      );
    }
  }
}
