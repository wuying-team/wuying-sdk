/**
 * Credit 服务 - 业务逻辑编排
 * 对应 Go 版本: internal/service/credit_service.go
 *
 * 服务层主要负责：业务逻辑编排、重试、错误分类。
 */

import { Container, CreditService as ICreditService } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import { CreditPackageAgent, CreditUsageInfo, DescribeCreditUsageInfoRequest } from '../../model/credit';
import { Retryer } from './retry';
import { ErrorHandler } from './error-handler';
import { APIError } from '../../model/errors';

export class CreditServiceImpl implements ICreditService {
  private container: Container;
  private retryer: Retryer;
  private logger: { debug: (msg: string, ...args: unknown[]) => void };

  constructor(container: Container) {
    this.container = container;
    const fullLogger = container.config().logger();
    this.logger = {
      debug: (msg: string, ...args: unknown[]) => {
        fullLogger.debug(`[module=credit-service] ${msg}`, ...args);
      },
    };
    this.retryer = new Retryer({
      maxRetries: container.config().maxRetries(),
      baseDelay: container.config().retryBaseDelay(),
      maxDelay: container.config().retryMaxDelay(),
    });
  }

  /**
   * 查询积分套餐绑定的 Agent 列表（带重试）
   * 对应 Go 版本: credit_service.go:DescribeCreditPackageAgents()
   */
  async describeCreditPackageAgents(
    ctx: ExecutionContext,
    agentType: string,
    agentIds: string[],
    fillAgent: boolean,
  ): Promise<CreditPackageAgent[]> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.creditRouter();
        return router.describeCreditPackageAgents(ctx, agentType, agentIds, fillAgent);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'DescribeCreditPackageAgents');
      if (error instanceof APIError) Object.assign(classified, { requestId: error.requestId, statusCode: error.statusCode });
      this.logger.debug('operation failed', 'op', 'DescribeCreditPackageAgents', 'error', classified);
      throw classified;
    }
  }

  /**
   * 查询积分使用信息（带重试）
   * 对应 Go 版本: credit_service.go:DescribeCreditUsageInfo()
   */
  async describeCreditUsageInfo(
    ctx: ExecutionContext,
    req: DescribeCreditUsageInfoRequest,
  ): Promise<CreditUsageInfo> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.creditRouter();
        return router.describeCreditUsageInfo(ctx, req);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'DescribeCreditUsageInfo');
      if (error instanceof APIError) Object.assign(classified, { requestId: error.requestId, statusCode: error.statusCode });
      this.logger.debug('operation failed', 'op', 'DescribeCreditUsageInfo', 'error', classified);
      throw classified;
    }
  }
}
