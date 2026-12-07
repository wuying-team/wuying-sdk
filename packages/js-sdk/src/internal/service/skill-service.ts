/**
 * Skill 服务 - 业务逻辑编排
 * 对应 Go 版本: internal/service/skill_service.go
 *
 * 服务层主要负责：业务逻辑编排、重试、错误分类。
 * 关键方法 SetSkillEnabledAndWait 实现了轮询等待操作任务完成。
 */

import { Container, SkillService as ISkillService } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import { SkillInfo, SkillItem, InstalledSkill, SkillCategory, OperationTask, ListAgentAuthedSkillsResult, EntInstallSkillsResult, EntUninstallSkillsResult, UninstallSkillInfo } from '../../model/skill';
import { Retryer } from './retry';
import { ErrorHandler } from './error-handler';
import { TaskPoller } from './task-poller';
import {SkillTaskReceiptError} from '../integrate/cloudapi/skill-task-receipt';

export class SkillServiceImpl implements ISkillService {
  private container: Container;
  private retryer: Retryer;
  private errorHandler: ErrorHandler;
  private taskPoller: TaskPoller;
  private logger: { debug: (msg: string, ...args: unknown[]) => void };

  constructor(container: Container) {
    this.container = container;
    this.errorHandler = new ErrorHandler();
    const fullLogger = container.config().logger();
    this.logger = {
      debug: (msg: string, ...args: unknown[]) => {
        fullLogger.debug(`[module=skill-service] ${msg}`, ...args);
      },
    };
    this.retryer = new Retryer({
      maxRetries: container.config().maxRetries(),
      baseDelay: container.config().retryBaseDelay(),
      maxDelay: container.config().retryMaxDelay(),
    });
    this.taskPoller = new TaskPoller(container.skillRouter(), fullLogger);
  }

  /**
   * 获取指定 Skill 的详细信息（带重试）
   * 对应 Go 版本: skill_service.go:GetSkill()
   */
  async getSkill(ctx: ExecutionContext, skillID: string, skillChannel: string): Promise<SkillInfo> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.getSkill(ctx, skillID, skillChannel);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'GetSkill');
      this.logger.debug('operation failed', 'op', 'GetSkill', 'error', classified);
      throw classified;
    }
  }

  /**
   * 获取 Skill 列表（带重试）
   * 对应 Go 版本: skill_service.go:ListSkills()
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
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.listSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'ListSkills');
      this.logger.debug('operation failed', 'op', 'ListSkills', 'error', classified);
      throw classified;
    }
  }

  /**
   * 获取已安装的 Skill 列表（带重试）
   * 对应 Go 版本: skill_service.go:ListInstalledSkills()
   */
  async listInstalledSkills(
    ctx: ExecutionContext,
    desktopID: string,
    categoryID: string,
    skillName: string,
    subAgentProvider?: string,
  ): Promise<InstalledSkill[]> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.listInstalledSkills(ctx, desktopID, categoryID, skillName, subAgentProvider);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'ListInstalledSkills');
      this.logger.debug('operation failed', 'op', 'ListInstalledSkills', 'error', classified);
      throw classified;
    }
  }

  /**
   * 获取 Skill 分类列表（带重试）
   * 对应 Go 版本: skill_service.go:ListCategories()
   */
  async listCategories(ctx: ExecutionContext): Promise<SkillCategory[]> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.listCategories(ctx);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'ListCategories');
      this.logger.debug('operation failed', 'op', 'ListCategories', 'error', classified);
      throw classified;
    }
  }

  /**
   * 启用/禁用 Skill，单次提交并返回任务 ID 列表
   * 对应 Go 版本: skill_service.go:SetSkillEnabled()
   */
  async setSkillEnabled(
    ctx: ExecutionContext,
    desktopID: string,
    skillNames: string[],
    enabled: boolean,
    subAgentProvider?: string,
  ): Promise<string[]> {
    try {
      // These mutations have no idempotency key. A network timeout may happen
      // after acceptance, so replaying the request would submit another task.
      return await this.container.skillRouter().setSkillEnabled(ctx, desktopID, skillNames, enabled, subAgentProvider);
    } catch (error) {
      if (error instanceof SkillTaskReceiptError) throw error;
      const classified = ErrorHandler.classify(error, 'SetSkillEnabled');
      this.logger.debug('operation failed', 'op', 'SetSkillEnabled', 'error', classified);
      throw classified;
    }
  }

  /**
   * 获取单个操作任务状态（带重试）
   * 对应 Go 版本: skill_service.go:GetOperationTask()
   */
  async getOperationTask(ctx: ExecutionContext, taskID: string): Promise<OperationTask> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.getOperationTask(ctx, taskID);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'GetOperationTask');
      this.logger.debug('operation failed', 'op', 'GetOperationTask', 'error', classified);
      throw classified;
    }
  }

  /**
   * 批量获取操作任务状态（带重试）
   * 对应 Go 版本: skill_service.go:BatchGetOperationTask()
   */
  async batchGetOperationTask(ctx: ExecutionContext, taskIDs: string[]): Promise<OperationTask[]> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.batchGetOperationTask(ctx, taskIDs);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'BatchGetOperationTask');
      this.logger.debug('operation failed', 'op', 'BatchGetOperationTask', 'error', classified);
      throw classified;
    }
  }

  /**
   * 启用/禁用 Skill 并等待所有操作任务完成
   * 对应 Go 版本: skill_service.go:SetSkillEnabledAndWait()
   *
   * 通过 TaskPoller 集中轮询，替代旧的 while 循环。
   *
   * @param ctx - 执行上下文
   * @param desktopID - 桌面 ID
   * @param skillNames - Skill 名称列表
   * @param enabled - true 启用 / false 禁用
   * @returns 操作任务结果列表
   */
  async setSkillEnabledAndWait(
    ctx: ExecutionContext,
    desktopID: string,
    skillNames: string[],
    enabled: boolean,
    subAgentProvider?: string,
  ): Promise<OperationTask[]> {
    const taskIDs = await this.setSkillEnabled(ctx, desktopID, skillNames, enabled, subAgentProvider);
    if (taskIDs.length === 0) {
      return [];
    }
    return this.taskPoller.watchTasks(taskIDs, 60000, ctx);
  }

  /**
   * 查询 Agent 授权的技能列表（带重试）
   * 对应 Go 版本: skill_service.go:ListAgentAuthedSkills()
   */
  async listAgentAuthedSkills(ctx: ExecutionContext, identityId: string, agentPlatform: string, agentProvider: string, subAgentProvider?: string): Promise<ListAgentAuthedSkillsResult> {
    try {
      return await this.retryer.do(async () => {
        const router = this.container.skillRouter();
        return router.listAgentAuthedSkills(ctx, identityId, agentPlatform, agentProvider, subAgentProvider);
      });
    } catch (error) {
      const classified = ErrorHandler.classify(error, 'ListAgentAuthedSkills');
      this.logger.debug('operation failed', 'op', 'ListAgentAuthedSkills', 'error', classified);
      throw classified;
    }
  }

  /**
   * 企业安装技能，单次提交
   * 对应 Go 版本: skill_service.go:EntInstallSkills()
   */
  async entInstallSkills(ctx: ExecutionContext, identityId: string, skillIds: string[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntInstallSkillsResult> {
    try {
      return await this.container.skillRouter().entInstallSkills(ctx, identityId, skillIds, agentProvider, agentPlatform, subAgentProvider);
    } catch (error) {
      if (error instanceof SkillTaskReceiptError) throw error;
      const classified = ErrorHandler.classify(error, 'EntInstallSkills');
      this.logger.debug('operation failed', 'op', 'EntInstallSkills', 'error', classified);
      throw classified;
    }
  }

  /**
   * 企业安装技能并等待所有操作任务完成
   * 对应 Go 版本: skill_service.go:EntInstallSkillsAndWait()
   */
  async entInstallSkillsAndWait(ctx: ExecutionContext, identityId: string, skillIds: string[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<OperationTask[]> {
    const result = await this.entInstallSkills(ctx, identityId, skillIds, agentProvider, agentPlatform, subAgentProvider);

    const taskIDs: string[] = [];
    for (const task of result.operationTasks) {
      if (task.taskId) {
        taskIDs.push(task.taskId);
      }
    }

    if (taskIDs.length === 0) {
      return [];
    }

    return this.taskPoller.watchTasks(taskIDs, 60000, ctx);
  }

  /**
   * 企业卸载技能，单次提交
   * 对应 Go 版本: skill_service.go:EntUninstallSkills()
   */
  async entUninstallSkills(ctx: ExecutionContext, identityId: string, skillInfos: UninstallSkillInfo[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<EntUninstallSkillsResult> {
    try {
      return await this.container.skillRouter().entUninstallSkills(ctx, identityId, skillInfos, agentProvider, agentPlatform, subAgentProvider);
    } catch (error) {
      if (error instanceof SkillTaskReceiptError) throw error;
      const classified = ErrorHandler.classify(error, 'EntUninstallSkills');
      this.logger.debug('operation failed', 'op', 'EntUninstallSkills', 'error', classified);
      throw classified;
    }
  }

  /**
   * 企业卸载技能并等待所有操作任务完成
   * 对应 Go 版本: skill_service.go:EntUninstallSkillsAndWait()
   */
  async entUninstallSkillsAndWait(ctx: ExecutionContext, identityId: string, skillInfos: UninstallSkillInfo[], agentProvider?: string, agentPlatform?: string, subAgentProvider?: string): Promise<OperationTask[]> {
    const result = await this.entUninstallSkills(ctx, identityId, skillInfos, agentProvider, agentPlatform, subAgentProvider);

    const taskIDs: string[] = [];
    for (const task of result.operationTasks) {
      if (task.taskId) {
        taskIDs.push(task.taskId);
      }
    }

    if (taskIDs.length === 0) {
      return [];
    }

    return this.taskPoller.watchTasks(taskIDs, 60000, ctx);
  }

  /**
   * 关闭 SkillService 持有的资源（TaskPoller）。
   * 对应 Go 版本: 无直接对应，由 Container.Close 触发。
   */
  close(): void {
    if (this.taskPoller) {
      this.taskPoller.stop();
    }
  }
}
