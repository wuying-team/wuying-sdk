/**
 * Desktop 服务 - 业务逻辑编排
 * 对应 Go 版本: internal/service/desktop_service.go
 *
 * 服务层主要负责：业务逻辑编排、重试、错误分类。
 */

import { Container, DesktopService as IDesktopService } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import { DesktopList } from '../../model/desktop';
import { DescribeUserResourceFeaturesResponse } from '../integrate/cloudapi/desktop-api';
import { Retryer } from './retry';
import { ErrorHandler } from './error-handler';
import { BusinessError as ResourceError } from './business/common';
import type { GenerateSceneKeyResponse } from '../../model/scene';

export class DesktopServiceImpl implements IDesktopService {
  private container: Container;
  private retryer: Retryer;
  private logger: { debug: (msg: string, ...args: unknown[]) => void };

  constructor(container: Container) {
    this.container = container;
    const fullLogger = container.config().logger();
    this.logger = {
      debug: (msg: string, ...args: unknown[]) => {
        fullLogger.debug(`[module=desktop-service] ${msg}`, ...args);
      },
    };
    this.retryer = new Retryer({
      maxRetries: container.config().maxRetries(),
      baseDelay: container.config().retryBaseDelay(),
      maxDelay: container.config().retryMaxDelay(),
    });
  }

  /**
   * 查询桌面列表（带重试）
   * 对应 Go 版本: desktop_service.go:DescribeDesktops()
   */
  async describeDesktops(
    ctx: ExecutionContext,
    desktopIds: string[],
    queryFotaUpdate: boolean,
    protocolType: string,
    maxResults: number,
    nextToken: string,
    regionId?: string,
  ): Promise<DesktopList> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.desktopRouter();
        return router.describeDesktops(ctx, desktopIds, queryFotaUpdate, protocolType, maxResults, nextToken, regionId);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'DescribeDesktops');
      this.logger.debug('operation failed', 'op', 'DescribeDesktops', 'error', classified);
      throw classified;
    }
  }

  /**
   * 触发桌面 FOTA 升级（单次提交；未知结果不可重试）
   * 对应 Go 版本: desktop_service.go:ApproveFotaUpdate()
   */
  async approveFotaUpdate(
    ctx: ExecutionContext,
    desktopId: string,
    appVersion: string,
    uuid: string,
    targetStatus: string,
    regionId?: string,
  ): Promise<void> {
    // Uuid identifies the client device, not an idempotency key. Preserve the
    // transport's resource outcome instead of classifying/replaying this write.
    if (ctx.signal?.aborted) throw new ResourceError('CANCELLED', 'Request cancelled');
    await this.container.desktopRouter().approveFotaUpdate(ctx, desktopId, appVersion, uuid, targetStatus, regionId);
  }

  /**
   * 生成场景 URL（签发凭据，单次提交；未知结果不重试）
   * 对应 Go 版本: desktop_service.go:GenerateSceneUrl()
   */
  async generateSceneUrl(
    ctx: ExecutionContext,
    desktopId: string,
    regionId?: string,
    scene?: string,
    clientOS?: string,
    clientType?: string,
    uuid?: string,
  ): Promise<{ requestId: string; url: string; expireTime: string }> {
    if (ctx.signal?.aborted) throw new ResourceError('CANCELLED', 'Request cancelled');
    return this.container.desktopRouter().generateSceneUrl(ctx, desktopId, regionId, scene, clientOS, clientType, uuid);
  }

  async generateSceneKey(ctx: ExecutionContext, desktopId: string, regionId: string, scene: string): Promise<GenerateSceneKeyResponse> {
    if (ctx.signal?.aborted) throw new ResourceError('CANCELLED', 'Request cancelled');
    return this.container.desktopRouter().generateSceneKey(ctx, desktopId, regionId, scene);
  }

  /**
   * 查询桌面配置的应用/服务功能列表（带重试，内部使用）
   */
  async describeUserResourceFeatures(
    ctx: ExecutionContext,
    desktopId: string,
    regionId?: string,
  ): Promise<DescribeUserResourceFeaturesResponse> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.desktopRouter();
        return router.describeUserResourceFeatures(ctx, desktopId, regionId);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'DescribeUserResourceFeatures');
      this.logger.debug('operation failed', 'op', 'DescribeUserResourceFeatures', 'error', classified);
      throw classified;
    }
  }
}
