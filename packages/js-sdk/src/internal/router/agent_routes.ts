/**
 * Agent 路由方法
 * 对应 Go 版本: internal/router/agent_routes.go
 *
 * 实现了与 Agent（智能体）相关的路由方法，包括获取 Agent 列表和查询 Agent 状态。
 * 这些方法通过 CapabilityRouter 的方法集提供，根据认证类型将请求分发到对应的后端 API。
 * 当前仅支持 AuthTypeAuthCode 认证类型。
 */

import { Container } from '../interfaces/interfaces';
import { ExecutionContext, AuthType, isUserLoginAuth } from '../../model/credential';
import { AgentStatus, AgentOnlineStatus } from '../../model/agent';
import type { RuntimeInstance as Agent } from '../model/runtime-instance';
import { AuthChecker, type Capability } from './auth-checker';
import { SDKError, ErrorCode } from '../../model/errors';
import { Logger } from '../../config/config';

/**
 * 通用错误，表示当前认证类型不支持该操作
 * 对应 Go 版本: var errNotImplemented = errors.New("...")
 */
const errNotImplemented = new SDKError(
  'operation not implemented for this auth type',
  ErrorCode.ErrCodeNotInitialized,
);

/**
 * AgentRoutes 类
 * 封装了所有 Agent 相关的路由方法，供 CapabilityRouter 组合使用。
 * 对应 Go 版本: CapabilityRouter 的 GetAgentList / GetAgentStatus 方法。
 */
export class AgentRoutes {
  private readonly container: Container;
  private readonly logger: Logger;

  constructor(container: Container, logger: Logger) {
    this.container = container;
    this.logger = logger;
  }

  /**
   * 获取可用 Agent 实例列表
   * 对应 Go 版本: agent_routes.go:GetAgentList()
   *
   * @param ctx - 请求上下文
   * @param pageNum - 页码（当前未使用，API 默认获取全部）
   * @param pageSize - 每页大小（当前未使用，API 默认获取全部）
   * @returns Agent 列表和总数
   */
  async getAgentList(
    ctx: ExecutionContext,
    _pageNum: number,
    _pageSize: number,
    agentPlatform?: string,
  ): Promise<{ agents: Agent[]; totalCount: number }> {
    // 1. 获取认证信息并进行权限检查
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('GetAgentList', authType);

    // 2. 根据认证类型分发
    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    // 2.1 等待认证完成（确保 LoginToken 和 SessionId 已获取）
    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    // 2.2 构建 API 请求
    const { listAgentInstances } = await import('../integrate/cloudapi/agent-api');

    // 从凭证中获取当前已授权用户 endUserId，自动作为 AuthUsers 传递，
    // 使查询结果仅返回当前用户已授权的 agent
    const endUserId = cred.getEndUserId ? cred.getEndUserId() : '';
    const authUsers = endUserId ? [endUserId] : undefined;

    const response = await listAgentInstances(
      this.container.appstreamClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() ?? '',
        clientId: this.container.config().clientId(),
        runtimeTypeList: ['CloudDesktop'],  // 固定过滤运行时类型
        agentPlatform: agentPlatform || undefined,
        authUsers,
      },
    );

    // 2.3 字段映射（与文档描述一致）
    // | API 响应字段          | model.Agent 字段      | 说明              |
    // |-----------------------|-----------------------|-------------------|
    // | AgentInstanceId       | ID                    | Agent 实例唯一标识 |
    // | AgentInstanceName     | Name                  | Agent 名称         |
    // | AgentProvider         | Type                  | Agent 提供方       |
    // | AvatarUrl             | AvatarUrl             | 头像 URL          |
    // | Description           | Description           | Agent 描述        |
    // | RuntimeId             | RuntimeID             | 运行时 ID         |
    // | RuntimeType           | RuntimeType           | 运行时类型        |
    // | RegionId              | RegionID              | 区域 ID           |
    // | OsType                | OsType                | 操作系统类型      |
    // | AgentImId             | IMID                  | IM 标识           |
    // | SimplePersonaType     | SimplePersonaType     | 简单人格类型      |
    // | SimpleModelType       | SimpleModelType       | 简单模型类型      |
    const agents: Agent[] = response.agents.map((a) => ({
      id: a.agentInstanceId,
      name: a.agentInstanceName,
      type: a.agentProvider,
      status: mapAgentStatus(a.agentInstanceStatus),
      avatarUrl: a.avatarUrl,
      description: a.description,
      runtimeId: a.runtimeId,
      runtimeType: a.runtimeType,
      regionId: a.regionId,
      osType: a.osType,
      imId: a.agentImId,
      simplePersonaType: a.simplePersonaType,
      simpleModelType: a.simpleModelType,
      agentPlatform: a.agentPlatform,
      runtimeResourceInfo: a.runtimeResourceInfo
        ? {
            resourceId: a.runtimeResourceInfo.resourceId || '',
            resourceStatus: a.runtimeResourceInfo.resourceStatus || '',
            resourceName: a.runtimeResourceInfo.resourceName || '',
            localDeviceName: a.runtimeResourceInfo.localDeviceName || '',
          }
        : undefined,
      // 根据云 API 返回的 agentInstanceStatus 设置在线状态，不启动 IM 订阅
      onlineStatus: a.agentInstanceStatus === 'Running'
        ? AgentOnlineStatus.Online
        : AgentOnlineStatus.Offline,
      createdAt: new Date(),
    }));

    this.logger.debug('GetAgentList returned agents', {
      count: agents.length,
      totalCount: response.totalCount,
    });

    return { agents, totalCount: response.totalCount };
  }

  /**
   * 查询指定 Agent 的状态
   * 对应 Go 版本: agent_routes.go:GetAgentStatus()
   *
   * 当前版本未实现，仅进行权限检查后返回 errNotImplemented。
   *
   * @param ctx - 请求上下文
   * @param agentId - Agent 唯一标识
   * @returns Agent 信息（当前抛出 errNotImplemented）
   */
  async getAgentStatus(ctx: ExecutionContext, agentId: string): Promise<Agent> {
    // 1. 权限检查
    const authType = this.container.credential().type();
    this.checkAuth('GetAgentStatus', authType);

    // 2. 当前未实现（与 Go 版本一致）
    this.logger.debug('GetAgentStatus called but not implemented', { agentId });
    throw errNotImplemented;
  }

  /**
   * 权限检查辅助方法
   * 调用 AuthChecker.check(capability, authType)，将异常转换为 SDKError。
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

/**
 * 将 API 返回的 agentInstanceStatus 映射为 AgentStatus 枚举
 */
function mapAgentStatus(apiStatus: string): AgentStatus {
  switch (apiStatus) {
    case 'Running':
      return AgentStatus.Ready;
    case 'Building':
    case 'Creating':
    case 'Starting':
      return AgentStatus.Building;
    case 'Error':
    case 'Failed':
      return AgentStatus.Error;
    default:
      return AgentStatus.Unknown;
  }
}
