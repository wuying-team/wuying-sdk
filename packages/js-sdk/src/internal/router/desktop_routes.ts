/**
 * Desktop 路由方法
 * 对应 Go 版本: internal/router/desktop_routes.go
 *
 * 实现了与 Desktop 相关的路由方法，包括查询桌面列表和触发 FOTA 升级。
 * 路由层主要负责：权限校验、调用 desktopApi、格式转换、错误包装。
 * 当前仅支持 AuthTypeAuthCode 认证类型。
 */

import { Container } from '../interfaces/interfaces';
import { ExecutionContext, AuthType, isUserLoginAuth } from '../../model/credential';
import { Desktop, DesktopList } from '../../model/desktop';
import { DescribeUserResourceFeaturesResponse } from '../integrate/cloudapi/desktop-api';
import { AuthChecker, type Capability } from './auth-checker';
import { SDKError, ErrorCode } from '../../model/errors';
import { Logger } from '../../config/config';
import type { GenerateSceneKeyResponse } from '../../model/scene';

/**
 * 通用错误，表示当前认证类型不支持该操作
 */
const errNotImplemented = new SDKError(
  'operation not implemented for this auth type',
  ErrorCode.ErrCodeNotInitialized,
);

/**
 * DesktopRoutes 类
 * 封装了所有 Desktop 相关的路由方法。
 * 对应 Go 版本: type DesktopRoutes struct
 */
export class DesktopRoutes {
  private readonly container: Container;
  private readonly logger: Logger;

  constructor(container: Container, logger: Logger) {
    this.container = container;
    this.logger = logger;
  }

  /**
   * 查询桌面列表（可选 FOTA 升级检测）
   * 对应 Go 版本: desktop_routes.go:DescribeDesktops()
   *
   * @param ctx - 请求上下文
   * @param desktopIds - 桌面 ID 列表（可选，最多 100 个）
   * @param queryFotaUpdate - 是否查询 FOTA 升级信息
   * @param protocolType - 协议类型（"0"=HDX, "1"=ASP，默认 "1"）
   * @param maxResults - 每页大小（可选）
   * @param nextToken - 分页 Token（可选）
   * @returns 桌面列表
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
    // 1. 获取认证信息并进行权限检查
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('DescribeDesktops', authType);

    // 2. 根据认证类型分发
    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    // 2.1 等待认证完成
    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    // 2.2 调用 CloudAPI
    const { describeDesktops } = await import('../integrate/cloudapi/desktop-api');
    const cfg = this.container.config();

    // 地域默认 cn-shanghai；SalesClient 按 regionId 动态创建端点并缓存
    const effectiveRegionId = regionId || 'cn-shanghai';

    const response = await describeDesktops(
      this.container.salesClientForRegion(effectiveRegionId),
      ctx,
      {
        regionId: effectiveRegionId,
        clientId: cfg.clientId(),
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        desktopIds,
        queryFotaUpdate,
        protocolType,
        maxResults,
        nextToken,
      },
    );

    // 2.3 转换响应
    const desktops: Desktop[] = response.desktops.map((d) => {
      const desktop: Desktop = {
        desktopId: d.desktopId,
        desktopName: d.desktopName,
        status: d.desktopStatus,
      };
      if (d.fotaUpdate) {
        desktop.fotaUpdate = {
          newDcdVersion: d.fotaUpdate.newDcdVersion,
        };
        if (d.fotaUpdate.currentAppVersion !== undefined) {
          desktop.fotaUpdate.currentAppVersion = d.fotaUpdate.currentAppVersion;
        }
        if (d.fotaUpdate.newAppVersion !== undefined) {
          desktop.fotaUpdate.newAppVersion = d.fotaUpdate.newAppVersion;
        }
        if (d.fotaUpdate.releaseNote !== undefined) {
          desktop.fotaUpdate.releaseNote = d.fotaUpdate.releaseNote;
        }
        if (d.fotaUpdate.size !== undefined) {
          desktop.fotaUpdate.size = d.fotaUpdate.size;
        }
      }
      return desktop;
    });

    this.logger.debug('DescribeDesktops returned', { count: desktops.length });

    return {
      desktops,
      nextToken: response.nextToken || undefined,
    };
  }

  /**
   * 触发桌面 FOTA 升级
   * 对应 Go 版本: desktop_routes.go:ApproveFotaUpdate()
   *
   * @param ctx - 请求上下文
   * @param desktopId - 桌面 ID
   * @param appVersion - 目标应用版本
   * @param uuid - 客户端 UUID（可选）
   * @param targetStatus - 目标状态（可选）
   */
  async approveFotaUpdate(
    ctx: ExecutionContext,
    desktopId: string,
    appVersion: string,
    uuid: string,
    targetStatus: string,
    regionId?: string,
  ): Promise<void> {
    // 1. 获取认证信息并进行权限检查
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('ApproveFotaUpdate', authType);

    // 2. 根据认证类型分发
    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    // 2.1 等待认证完成
    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    // 2.2 调用 CloudAPI
    const { approveFotaUpdate } = await import('../integrate/cloudapi/desktop-api');
    const cfg = this.container.config();

    // 地域默认 cn-shanghai；SalesClient 按 regionId 动态创建端点并缓存
    const effectiveRegionId = regionId || 'cn-shanghai';

    await approveFotaUpdate(
      this.container.salesClientForRegion(effectiveRegionId),
      ctx,
      {
        regionId: effectiveRegionId,
        clientId: cfg.clientId(),
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        desktopId,
        appVersion,
        uuid,
        targetStatus,
      },
    );

    this.logger.debug('ApproveFotaUpdate succeeded', { desktopId });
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

  /**
   * 生成场景 URL
   * 对应 Go 版本: desktop_routes.go:GenerateSceneUrl()
   *
   * @param ctx - 请求上下文
   * @param desktopId - 桌面 ID
   * @param regionId - 地域 ID（默认 cn-shanghai）
   * @param scene - 场景标识（可选）
   * @param clientOS - 客户端 OS（可选）
   * @param clientType - 客户端类型（可选）
   * @param uuid - 客户端 UUID（可选）
   * @returns 场景 URL 和过期时间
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
    // 1. 获取认证信息并进行权限检查
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('GenerateSceneUrl', authType);

    // 2. 根据认证类型分发
    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    // 2.1 等待认证完成
    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    // 2.2 调用 CloudAPI
    const { generateSceneUrl } = await import('../integrate/cloudapi/desktop-api');
    const cfg = this.container.config();

    // 地域默认 cn-shanghai；SalesClient 按 regionId 动态创建端点并缓存
    const effectiveRegionId = regionId || 'cn-shanghai';

    const response = await generateSceneUrl(
      this.container.salesClientForRegion(effectiveRegionId),
      ctx,
      {
        regionId: effectiveRegionId,
        clientId: cfg.clientId(),
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        desktopId,
        scene,
        loginRegionId: cred.getLoginRegionId ? cred.getLoginRegionId() : '',
        clientOS,
        clientType,
        uuid,
      },
    );

    this.logger.debug('GenerateSceneUrl succeeded', { desktopId });

    return {
      requestId: response.requestId,
      url: response.url,
      expireTime: response.expireTime,
    };
  }

  /** Issue one scene credential through the same user credential and sales client. */
  async generateSceneKey(ctx: ExecutionContext, desktopId: string, regionId: string, scene: string): Promise<GenerateSceneKeyResponse> {
    const cred = this.container.credential();
    this.checkAuth('GenerateSceneKey', cred.type());
    if (!isUserLoginAuth(cred.type())) throw errNotImplemented;
    if (cred.waitForReady) await cred.waitForReady(ctx);
    const { generateSceneKey } = await import('../integrate/cloudapi/desktop-api');
    return generateSceneKey(this.container.salesClientForRegion(regionId), ctx, {
      regionId, desktopId, scene, clientId: this.container.config().clientId(),
      loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
      sessionId: cred.getSessionId ? cred.getSessionId() : '',
      loginRegionId: cred.getLoginRegionId ? cred.getLoginRegionId() : '',
    });
  }

  /**
   * 查询桌面配置的应用/服务功能列表（内部方法，不注册 capability）
   *
   * @param ctx - 请求上下文
   * @param desktopId - 桌面 ID
   * @param regionId - 地域 ID（默认 cn-shanghai）
   * @returns 资源功能列表响应
   */
  async describeUserResourceFeatures(
    ctx: ExecutionContext,
    desktopId: string,
    regionId?: string,
  ): Promise<DescribeUserResourceFeaturesResponse> {
    // 1. 获取认证信息（内部方法，不进行 capability 权限检查）
    const cred = this.container.credential();
    const authType = cred.type();

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    // 1.1 等待认证完成
    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    // 2. 调用 CloudAPI
    const { describeUserResourceFeatures } = await import('../integrate/cloudapi/desktop-api');
    const cfg = this.container.config();

    const effectiveRegionId = regionId || 'cn-shanghai';

    const response = await describeUserResourceFeatures(
      this.container.salesClientForRegion(effectiveRegionId),
      ctx,
      {
        regionId: effectiveRegionId,
        clientId: cfg.clientId(),
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        desktopId,
      },
    );

    this.logger.debug('DescribeUserResourceFeatures succeeded', { desktopId });

    return response;
  }
}
