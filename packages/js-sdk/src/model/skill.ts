/**
 * Skill 模型定义
 * 对应 Go 版本: model/skill.go
 */

export interface SkillTag {
  tagId: string;
  tagValue: string;
  tagType?: string;
}

export interface SkillInfo {
  skillId: string;
  defaultVersion: string;
  slug: string;
  description: string;
  skillName: string;
  displayName: string;
  skillIconUrl: string;
  categoryName: string;
  tags: SkillTag[];
  supportOSList: SkillTag[];
  supplierType: string;
  sourceMarket: string;
}

export interface SkillItem {
  skillId: string;
  skillName: string;
  slug: string;
  skillIconUrl: string;
  displayName: string;
  categoryName: string;
  tags: SkillTag[];
  supportOSList: SkillTag[];
  defaultVersion: string;
  description: string;
  supplierType: string;
  sourceMarket: string;
  enable: string;
}

export interface InstalledSkill {
  skillId: string;
  skillName: string;
  slug: string;
  version: string;
  displayName: string;
  description: string;
  skillSummary: string;
  skillIcon: string;
  skillIconUrl: string;
  categoryId: string;
  categoryName: string;
  userEnabled: boolean;
  adminEnabled: boolean;
  gmtInstalled: string;
  operationStatus: string;
  operationType: string;
  supplierType: string;
  author: string;
  sourceMarket: string;
  sourceLink: string;
  gmtCreated: string;
  tags: SkillTag[];
  supportOSList: SkillTag[];
  taskId: string;
  autoInstall: boolean;
}

export interface SkillCategory {
  categoryId: string;
  categoryName: string;
}

export interface OperationTask {
  taskId: string;
  skillId: string;
  operationType: string;
  operationStatus: string;
  errorMsg: string;
  gmtComplete: string;
  skillName: string;
}

/** Agent 授权的技能信息 */
export interface AgentAuthedSkill {
  skillId: string;
  autoInstall: boolean;
  channel: string;
  skillName: string;
  slug: string;
  displayName: string;
  description: string;
  skillIcon: string;
  skillIconUrl: string;
  skillSummary: string;
  categoryId: string;
  categoryName: string;
  categoryIcon: string;
  supplierType: string;
  author: string;
  sourceMarket: string;
  sourceLink: string;
  gmtCreated: string;
  version: string;
  adminEnabled: boolean;
  supportOSList: string[];
  identityResourceId: string;
  installed: boolean;
  userEnabled: boolean;
  gmtInstalled: string;
  taskId: string;
  operationStatus: string;
  operationType: string;
  triggerWords: string[];
  tags: SkillTag[];
}

/** ListAgentAuthedSkills 返回结果 */
export interface ListAgentAuthedSkillsResult {
  skills: AgentAuthedSkill[];
  totalCount: number;
}

/** EntInstall/EntUninstall 操作任务 */
export interface EntOperationTask {
  skillId: string;
  taskId: string;
}

/** EntInstallSkills 返回结果 */
export interface EntInstallSkillsResult {
  operationTasks: EntOperationTask[];
  skippedSkillIds: string[];
}

/** EntUninstallSkills 返回结果 */
export interface EntUninstallSkillsResult {
  operationTasks: EntOperationTask[];
  skippedSkillIds: string[];
}

/** 卸载技能信息 */
export interface UninstallSkillInfo {
  skillId: string;
  skillName: string;
}

// ============================================================================
// InstalledSkill 便捷操作方法
// ============================================================================

import type { ExecutionContext } from './credential';
import { ModelOperations } from './operations';

/**
 * 启用技能
 * @param skill InstalledSkill 实例
 * @param ctx 执行上下文
 * @throws Error 如果 Client 未初始化
 */
export async function skillEnable(
  skill: InstalledSkill,
  ctx: ExecutionContext
): Promise<void> {
  if (!ModelOperations.skillSetEnabled) {
    throw new Error('wuying: client not initialized, call Client.create() first');
  }
  return ModelOperations.skillSetEnabled(ctx, skill.skillName, true);
}

/**
 * 禁用技能
 * @param skill InstalledSkill 实例
 * @param ctx 执行上下文
 * @throws Error 如果 Client 未初始化
 */
export async function skillDisable(
  skill: InstalledSkill,
  ctx: ExecutionContext
): Promise<void> {
  if (!ModelOperations.skillSetEnabled) {
    throw new Error('wuying: client not initialized, call Client.create() first');
  }
  return ModelOperations.skillSetEnabled(ctx, skill.skillName, false);
}
