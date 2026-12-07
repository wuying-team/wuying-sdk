/**
 * Skill 路由方法
 * 对应 Go 版本: internal/router/skill_routes.go
 *
 * 实现了与 Skill 相关的路由方法，包括获取 Skill 详情、列表查询、
 * 已安装列表、分类列表、启用/禁用、操作任务查询等。
 * 路由层主要负责：权限校验、调用 skillApi、格式转换、错误包装。
 * 当前仅支持 AuthTypeAuthCode 认证类型。
 */

import { Container, SkillRouter } from '../interfaces/interfaces';
import { ExecutionContext, AuthType, isUserLoginAuth } from '../../model/credential';
import { SkillInfo, SkillItem, InstalledSkill, SkillCategory, OperationTask, ListAgentAuthedSkillsResult, EntInstallSkillsResult, EntUninstallSkillsResult, UninstallSkillInfo } from '../../model/skill';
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
 * SkillRoutes 类
 * 封装了所有 Skill 相关的路由方法，实现 SkillRouter 接口。
 * 对应 Go 版本: type SkillRouter struct
 */
export class SkillRoutes implements SkillRouter {
  private readonly container: Container;
  private readonly logger: Logger;

  constructor(container: Container, logger: Logger) {
    this.container = container;
    this.logger = logger;
  }

  /**
   * 获取指定 Skill 的详细信息
   * 对应 Go 版本: skill_routes.go:GetSkill()
   */
  async getSkill(ctx: ExecutionContext, skillID: string, skillChannel: string): Promise<SkillInfo> {
    // 1. 获取认证信息并进行权限检查
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('GetSkill', authType);

    // 2. 根据认证类型分发
    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    // 2.1 等待认证完成
    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    // 2.2 调用 CloudAPI
    const { getSkill } = await import('../integrate/cloudapi/skill-api');
    const response = await getSkill(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        skillId: skillID,
        skillChannel: skillChannel,
      },
    );

    if (!response.skill) {
      throw new SDKError('skill not found', ErrorCode.ErrCodeInvalidParameter);
    }

    this.logger.debug('GetSkill returned', { skillId: skillID });
    return response.skill;
  }

  /**
   * 获取 Skill 列表
   * 对应 Go 版本: skill_routes.go:ListSkills()
   */
  async listSkills(
    ctx: ExecutionContext,
    skillIDs: string[],
    supplierType: string,
    skillChannel: string,
    categoryId: string,
    filter: string,
    pageSize: number,
    pageNumber: number,
  ): Promise<SkillItem[]> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('ListSkills', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { listSkills } = await import('../integrate/cloudapi/skill-api');
    const response = await listSkills(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        skillIds: skillIDs,
        pageSize,
        pageNumber,
        supplierType,
        skillChannel,
        categoryId,
        filter,
      },
    );

    this.logger.debug('ListSkills returned', { count: response.skills.length });
    return response.skills;
  }

  /**
   * 获取已安装的 Skill 列表
   * 对应 Go 版本: skill_routes.go:ListInstalledSkills()
   */
  async listInstalledSkills(
    ctx: ExecutionContext,
    desktopID: string,
    categoryID: string,
    skillName: string,
    subAgentProvider?: string,
  ): Promise<InstalledSkill[]> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('ListInstalledSkills', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { listInstalledSkills } = await import('../integrate/cloudapi/skill-api');
    const response = await listInstalledSkills(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        desktopId: desktopID,
        categoryId: categoryID,
        skillName: skillName,
        subAgentProvider,
      },
    );

    this.logger.debug('ListInstalledSkills returned', { count: response.installedSkills.length });
    return response.installedSkills;
  }

  /**
   * 获取 Skill 分类列表
   * 对应 Go 版本: skill_routes.go:ListCategories()
   */
  async listCategories(ctx: ExecutionContext): Promise<SkillCategory[]> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('ListCategories', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { listCategories } = await import('../integrate/cloudapi/skill-api');
    const response = await listCategories(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
      },
    );

    this.logger.debug('ListCategories returned', { count: response.categories.length });
    return response.categories;
  }

  /**
   * 启用/禁用 Skill，返回操作任务 ID 列表
   * 对应 Go 版本: skill_routes.go:SetSkillEnabled()
   */
  async setSkillEnabled(
    ctx: ExecutionContext,
    desktopID: string,
    skillNames: string[],
    enabled: boolean,
    subAgentProvider?: string,
  ): Promise<string[]> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('SetSkillEnabled', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { setSkillEnabled } = await import('../integrate/cloudapi/skill-api');
    const response = await setSkillEnabled(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        desktopId: desktopID,
        skillNames,
        enabled,
        subAgentProvider,
      },
    );

    this.logger.debug('SetSkillEnabled returned', { taskIds: response.taskIds });
    return response.taskIds;
  }

  /**
   * 获取单个操作任务状态
   * 对应 Go 版本: skill_routes.go:GetOperationTask()
   */
  async getOperationTask(ctx: ExecutionContext, taskID: string): Promise<OperationTask> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('GetOperationTask', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { getOperationTask } = await import('../integrate/cloudapi/skill-api');
    const response = await getOperationTask(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        taskId: taskID,
      },
    );

    if (!response.operationTask) {
      throw new SDKError('operation task not found', ErrorCode.ErrCodeInvalidParameter);
    }

    return response.operationTask;
  }

  /**
   * 批量获取操作任务状态
   * 对应 Go 版本: skill_routes.go:BatchGetOperationTask()
   */
  async batchGetOperationTask(ctx: ExecutionContext, taskIDs: string[]): Promise<OperationTask[]> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('BatchGetOperationTask', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { batchGetOperationTask } = await import('../integrate/cloudapi/skill-api');
    const response = await batchGetOperationTask(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        taskIds: taskIDs,
      },
    );

    this.logger.debug('BatchGetOperationTask returned', { count: response.operationTasks.length });
    return response.operationTasks;
  }

  /**
   * 查询 Agent 授权的技能列表
   * 对应 Go 版本: skill_routes.go:ListAgentAuthedSkills()
   */
  async listAgentAuthedSkills(ctx: ExecutionContext, identityId: string, agentPlatform: string, agentProvider: string, subAgentProvider?: string): Promise<ListAgentAuthedSkillsResult> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('ListAgentAuthedSkills', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { listIdentityAuthedSkills } = await import('../integrate/cloudapi/skill-api');
    const response = await listIdentityAuthedSkills(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        identityId,
        agentPlatform: agentPlatform || undefined,
        agentProvider: agentProvider || undefined,
        subAgentProvider,
      },
    );

    this.logger.debug('ListAgentAuthedSkills returned', { count: response.skills.length, totalCount: response.totalCount });
    return {
      skills: response.skills,
      totalCount: response.totalCount,
    };
  }

  /**
   * 企业安装技能
   * 对应 Go 版本: skill_routes.go:EntInstallSkills()
   */
  async entInstallSkills(ctx: ExecutionContext, identityId: string, skillIds: string[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntInstallSkillsResult> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('EntInstallSkills', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { entInstallSkills } = await import('../integrate/cloudapi/skill-api');
    const response = await entInstallSkills(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        identityId,
        skillIds,
        agentProvider,
        agentPlatform,
        subAgentProvider,
      },
    );

    this.logger.debug('EntInstallSkills returned', { tasks: response.operationTasks.length, skipped: response.skippedSkillIds.length });
    return {
      operationTasks: response.operationTasks,
      skippedSkillIds: response.skippedSkillIds,
    };
  }

  /**
   * 企业卸载技能
   * 对应 Go 版本: skill_routes.go:EntUninstallSkills()
   */
  async entUninstallSkills(ctx: ExecutionContext, identityId: string, skillInfos: UninstallSkillInfo[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntUninstallSkillsResult> {
    const cred = this.container.credential();
    const authType = cred.type();
    this.checkAuth('EntUninstallSkills', authType);

    if (!isUserLoginAuth(authType)) {
      throw errNotImplemented;
    }

    if (cred.waitForReady) {
      await cred.waitForReady(ctx);
    }

    const { entUninstallSkills } = await import('../integrate/cloudapi/skill-api');
    const response = await entUninstallSkills(
      this.container.skillMgmtClient(),
      ctx,
      {
        sessionId: cred.getSessionId ? cred.getSessionId() : '',
        loginToken: cred.getLoginToken ? cred.getLoginToken() : '',
        loginRegionId: cred.getLoginRegionId?.() || '',
        identityId,
        skillInfos,
        agentProvider,
        agentPlatform,
        subAgentProvider,
      },
    );

    this.logger.debug('EntUninstallSkills returned', { tasks: response.operationTasks.length, skipped: response.skippedSkillIds.length });
    return {
      operationTasks: response.operationTasks,
      skippedSkillIds: response.skippedSkillIds,
    };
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
