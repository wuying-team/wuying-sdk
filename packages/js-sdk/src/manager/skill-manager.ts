import { BusinessError } from '../internal/service/business/common';
import { ListPagination, splitListOptions, flattenPage, cloudListOwner } from '../internal/service/business/list-pagination';
import type * as M from '../model/business';
/**
 * Skill Manager
 * 对应 Go 版本: manager/skill_manager.go
 */

import { ExecutionContext } from '../model/credential';
import { ServiceContainer } from '../internal/container/container';
import { AgentAuthedSkill, SkillCategory, SkillItem, InstalledSkill, OperationTask, ListAgentAuthedSkillsResult, UninstallSkillInfo } from '../model/skill';

// runtimeId is the legacy public argument name for the cloud skill target.
// Supply the service-confirmed desktop/identity ID; it is not automatically an IM Runtime ID.
// 请求类型
export interface ListCategoriesRequest {
  // 无参数
}

export interface ListSkillsRequest {
  skillIDs?: string[];
  supplierType?: string;
  skillChannel?: string;
  categoryId?: string;
  filter?: string;
  pageSize?: number;
  pageNumber?: number;
}

export interface ListInstalledSkillsRequest {
  /** Native skill owner, e.g. MindAgent; omission preserves the service default. */
  subAgentProvider?: string;
  runtimeId?: string;      // Agent 的 RuntimeId（优先使用）
  /** @deprecated 请使用 runtimeId */
  desktopID?: string;
  categoryID?: string;
  skillName?: string;
}

export interface SetSkillEnabledRequest {
  subAgentProvider?: string;
  runtimeId?: string;      // Agent 的 RuntimeId（优先使用）
  /** @deprecated 请使用 runtimeId */
  desktopID?: string;
  skillNames: string[];
  enabled: boolean;
}

export interface ListAgentAuthedSkillsRequest {
  subAgentProvider?: string;
  runtimeId: string;       // Required: Agent 的 RuntimeId
  agentPlatform?: string;
  agentProvider?: string;
}

export interface EntInstallSkillsRequest {
  subAgentProvider?: string;
  runtimeId: string;       // Required: Agent 的 RuntimeId
  skillIds: string[];
  /** 服务端确认的 Provider / Platform；不使用 Gateway Agent UUID 推导。 */
  agentProvider?: string;
  agentPlatform?: string;
}

export interface EntUninstallSkillsRequest {
  subAgentProvider?: string;
  runtimeId: string;       // Required: Agent 的 RuntimeId
  skillInfos: UninstallSkillInfo[];
  agentProvider?: string;
  agentPlatform?: string;
}

export class SkillManager {
  private readonly listPagination = new ListPagination(() => cloudListOwner(this.container));
  async listCategories(ctx: M.Context, request?: (ListCategoriesRequest) & M.ListOptions) { const [req, options] = splitListOptions(request ?? {}); return this.listPagination.page(await this.readListCategories(ctx, req), options, {method: 'listCategories', ...req}); }
  async listInstalledSkills(ctx: M.Context, request: (ListInstalledSkillsRequest) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.page(await this.readListInstalledSkills(ctx, req), options, {method: 'listInstalledSkills', ...req}); }
  async listAgentAuthedSkills(ctx: M.Context, request: (ListAgentAuthedSkillsRequest) & M.ListOptions) { const [req, options] = splitListOptions(request); const value = await this.readListAgentAuthedSkills(ctx, req); if (value.skills.length < value.totalCount) throw new BusinessError('UNSUPPORTED', 'Upstream skill list is truncated'); return this.listPagination.page(value.skills, options, {method: 'listAgentAuthedSkills', ...req}); }
  private container: ServiceContainer;

  static async buildSkillManager(ctx: ExecutionContext, container: ServiceContainer): Promise<SkillManager> {
    return new SkillManager(container);
  }

  private constructor(container: ServiceContainer) {
    this.container = container;
  }

  /**
   * 获取技能分类列表
   */
  private async readListCategories(ctx: ExecutionContext, req?: ListCategoriesRequest): Promise<SkillCategory[]> {
    return this.container.skillService().listCategories(ctx);
  }

  /**
   * 获取技能列表（支持分页和多维度过滤）
   * @internal 暂不对外暴露，内部保留
   */
  private async listSkills(ctx: ExecutionContext, req?: ListSkillsRequest): Promise<SkillItem[]> {
    const r = req || {};
    return this.container.skillService().listSkills(
      ctx,
      r.skillIDs || [],
      r.supplierType || '',
      r.skillChannel || '',
      r.categoryId || '',
      r.filter || '',
      r.pageSize || 20,
      r.pageNumber || 1
    );
  }

  /**
   * 获取已安装技能列表
   */
  private async readListInstalledSkills(ctx: ExecutionContext, req: ListInstalledSkillsRequest): Promise<InstalledSkill[]> {
    const identityId = req?.runtimeId || req?.desktopID || '';
    if (!identityId) {
      throw new Error('wuying: ListInstalledSkills: runtimeId is required');
    }
    return this.container.skillService().listInstalledSkills(
      ctx,
      identityId,
      req.categoryID || '',
      req.skillName || '',
      req.subAgentProvider
    );
  }

  /**
   * 启用/禁用技能并等待操作完成
   * 内部自动轮询 OperationTask 直到完成
   */
  async setSkillEnabled(ctx: ExecutionContext, req: SetSkillEnabledRequest): Promise<OperationTask[]> {
    if (!req || !req.skillNames || req.skillNames.length === 0) {
      throw new Error('wuying: SetSkillEnabled: skillNames is required');
    }
    const identityId = req.runtimeId || req.desktopID || '';
    return this.container.skillService().setSkillEnabledAndWait(
      ctx,
      identityId,
      req.skillNames,
      req.enabled,
      req.subAgentProvider
    );
  }

  /**
   * 查询 Agent 授权的技能列表
   */
  private async readListAgentAuthedSkills(ctx: ExecutionContext, req: ListAgentAuthedSkillsRequest): Promise<ListAgentAuthedSkillsResult> {
    if (!req || !req.runtimeId) {
      throw new Error('wuying: ListAgentAuthedSkills: runtimeId is required');
    }
    return this.container.skillService().listAgentAuthedSkills(ctx, req.runtimeId, req.agentPlatform || '', req.agentProvider || '', req.subAgentProvider);
  }

  /**
   * 企业安装技能并等待操作完成
   * 内部自动轮询 OperationTask 直到完成
   */
  async entInstallSkills(ctx: ExecutionContext, req: EntInstallSkillsRequest): Promise<OperationTask[]> {
    if (!req) {
      throw new Error('wuying: EntInstallSkills: request is nil');
    }
    if (!req.skillIds || req.skillIds.length === 0) {
      throw new Error('wuying: EntInstallSkills: skillIds is required');
    }
    return this.container.skillService().entInstallSkillsAndWait(
      ctx,
      req.runtimeId,
      req.skillIds,
      req.agentProvider,
      req.agentPlatform,
      req.subAgentProvider
    );
  }

  /**
   * 企业卸载技能并等待操作完成
   * 内部自动轮询 OperationTask 直到完成
   */
  async entUninstallSkills(ctx: ExecutionContext, req: EntUninstallSkillsRequest): Promise<OperationTask[]> {
    if (!req) {
      throw new Error('wuying: EntUninstallSkills: request is nil');
    }
    if (!req.skillInfos || req.skillInfos.length === 0) {
      throw new Error('wuying: EntUninstallSkills: skillInfos is required');
    }
    return this.container.skillService().entUninstallSkillsAndWait(
      ctx,
      req.runtimeId,
      req.skillInfos,
      req.agentProvider,
      req.agentPlatform,
      req.subAgentProvider
    );
  }
}
