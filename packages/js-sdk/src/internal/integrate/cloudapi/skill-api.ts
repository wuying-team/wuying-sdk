/**
 * Skill 相关 CloudAPI
 * 对应 Go 版本: internal/integrate/cloudapi/skill_api.go
 *
 * Skill API 使用 2025-07-30 版本（ecd 端点，与 Go 版本一致）。
 * 通过 AnonymousClient 调用 POP API。
 */

import { AnonymousClient } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import { SkillInfo, SkillItem, SkillTag, InstalledSkill, SkillCategory, OperationTask, AgentAuthedSkill, ListAgentAuthedSkillsResult, EntOperationTask, EntInstallSkillsResult, EntUninstallSkillsResult, UninstallSkillInfo } from '../../../model/skill';
import { APIError } from '../../../model/errors';
import {skillOperationTasks, skillTaskIds} from './skill-task-receipt';

/** Native provider is explicit input; its default and routing remain server-owned. */
function appendSubAgentProvider(params: Record<string, string>, provider?: string): void {
  if (provider === undefined) return;
  if (typeof provider !== 'string' || provider.length > 64 || !/^[a-zA-Z-]+$/.test(provider)) throw new Error('Invalid subAgentProvider');
  params.SubAgentProvider = provider;
}

// Skill API 使用 ecd::2025-07-30 版本（与 Go 版本一致）
const SKILL_API_VERSION = '2025-07-30';

// ========== 请求参数类型 ==========

export interface GetSkillParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  skillId: string;
  skillChannel?: string;
}

export interface ListSkillsParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  skillIds?: string[];
  pageSize?: number;
  pageNumber?: number;
  supplierType?: string;
  skillChannel?: string;
  categoryId?: string;
  filter?: string;
}

export interface ListInstalledSkillsParams {
  subAgentProvider?: string;
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  desktopId?: string;
  categoryId?: string;
  skillName?: string;
}

export interface ListCategoriesParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
}

export interface SetSkillEnabledParams {
  subAgentProvider?: string;
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  desktopId?: string;
  skillNames: string[];
  enabled: boolean;
}

export interface GetOperationTaskParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  taskId: string;
}

export interface BatchGetOperationTaskParams {
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  taskIds: string[];
}

export interface ListIdentityAuthedSkillsParams {
  subAgentProvider?: string;
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  identityId: string;
  skillChannel?: string;
  agentPlatform?: string;
  agentProvider?: string;
  clientId?: string;
  clientOS?: string;
  clientVersion?: string;
}

export interface EntInstallSkillsParams {
  subAgentProvider?: string;
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  identityId: string;
  skillIds: string[];
  agentProvider?: string;
  agentPlatform?: string;
}

export interface EntUninstallSkillsParams {
  subAgentProvider?: string;
  loginToken: string;
  sessionId: string;
  loginRegionId?: string;
  identityId: string;
  skillInfos: UninstallSkillInfo[];
  agentProvider?: string;
  agentPlatform?: string;
}

// ========== 响应类型 ==========

export interface GetSkillResponse {
  requestId: string;
  skill: SkillInfo | null;
}

export interface ListSkillsResponse {
  requestId: string;
  skills: SkillItem[];
}

export interface ListInstalledSkillsResponse {
  requestId: string;
  installedSkills: InstalledSkill[];
}

export interface ListCategoriesResponse {
  requestId: string;
  categories: SkillCategory[];
}

export interface SetSkillEnabledResponse {
  requestId: string;
  taskIds: string[];
}

export interface GetOperationTaskResponse {
  requestId: string;
  operationTask: OperationTask | null;
}

export interface BatchGetOperationTaskResponse {
  requestId: string;
  operationTasks: OperationTask[];
}

export interface ListIdentityAuthedSkillsResponse {
  requestId: string;
  skills: AgentAuthedSkill[];
  totalCount: number;
}

export interface EntInstallSkillsResponse {
  requestId: string;
  operationTasks: EntOperationTask[];
  skippedSkillIds: string[];
}

export interface EntUninstallSkillsResponse {
  requestId: string;
  operationTasks: EntOperationTask[];
  skippedSkillIds: string[];
}

// ========== 辅助函数 ==========

/** POP can return boolean flags as strings; Boolean('false') is true. */
function skillBoolean(value: unknown): boolean {
  return value === true || value === 1 || (typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase()));
}

/**
 * 将数组参数序列化为 POP API 格式（索引从 1 开始）
 * 例如: ['a', 'b'] → { 'Param.1': 'a', 'Param.2': 'b' }
 */
function appendListParam(
  params: Record<string, string>,
  prefix: string,
  values?: string[],
): void {
  if (!values || values.length === 0) return;
  values.forEach((value, index) => {
    params[`${prefix}.${index + 1}`] = value;
  });
}

/**
 * 将 API 响应中的 SkillTag 数组转换为 model.SkillTag 数组
 */
function convertSkillTags(rawTags: Array<Record<string, unknown>> | undefined): SkillTag[] {
  if (!rawTags || !Array.isArray(rawTags)) return [];
  return rawTags.map((t) => ({
    tagId: (t.TagId ?? t.tagId ?? '') as string,
    tagValue: (t.TagValue ?? t.tagValue ?? '') as string,
    tagType: (t.TagType ?? t.tagType) as string | undefined,
  }));
}

/**
 * 将 API 响应中的 InstalledSkillTag 数组转换为 model.SkillTag 数组
 * InstalledSkillTag 没有 TagType 字段
 */
function convertInstalledSkillTags(rawTags: Array<Record<string, unknown>> | undefined): SkillTag[] {
  if (!rawTags || !Array.isArray(rawTags)) return [];
  return rawTags.map((t) => ({
    tagId: (t.TagId ?? t.tagId ?? '') as string,
    tagValue: (t.TagValue ?? t.tagValue ?? '') as string,
  }));
}

// ========== API 函数 ==========

/**
 * 获取指定 Skill 的详细信息
 *
 * @api Action: GetSkill, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns Skill 详细信息
 */
export async function getSkill(
  client: AnonymousClient,
  context: ExecutionContext,
  params: GetSkillParams,
): Promise<GetSkillResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: GetSkill: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: GetSkill: SessionId is required');
  }
  if (!params.skillId) {
    throw new Error('appstream: GetSkill: SkillId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    SkillId: params.skillId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.skillChannel) businessParams['SkillChannel'] = params.skillChannel;

  const response = await client.doAnonymousRPC(context, 'GetSkill', SKILL_API_VERSION, businessParams);

  const rawSkill = response.Skill as Record<string, unknown> | undefined;
  let skill: SkillInfo | null = null;
  if (rawSkill) {
    skill = {
      skillId: (rawSkill.SkillId ?? '') as string,
      defaultVersion: (rawSkill.DefaultVersion ?? '') as string,
      slug: (rawSkill.Slug ?? '') as string,
      description: (rawSkill.Description ?? '') as string,
      skillName: (rawSkill.SkillName ?? '') as string,
      displayName: (rawSkill.DisplayName ?? '') as string,
      skillIconUrl: (rawSkill.SkillIconUrl ?? '') as string,
      categoryName: (rawSkill.CategoryName ?? '') as string,
      tags: convertSkillTags(rawSkill.Tags as Array<Record<string, unknown>> | undefined),
      supportOSList: convertSkillTags(rawSkill.SupportOSList as Array<Record<string, unknown>> | undefined),
      supplierType: (rawSkill.SupplierType ?? '') as string,
      sourceMarket: (rawSkill.SourceMarket ?? '') as string,
    };
  }

  return {
    requestId: (response.RequestId ?? '') as string,
    skill,
  };
}

/**
 * 获取 Skill 列表
 *
 * @api Action: ListSkills, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns Skill 列表
 */
export async function listSkills(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListSkillsParams,
): Promise<ListSkillsResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: ListSkills: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: ListSkills: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.pageSize && params.pageSize > 0) businessParams['PageSize'] = String(params.pageSize);
  if (params.pageNumber && params.pageNumber > 0) businessParams['PageNumber'] = String(params.pageNumber);
  if (params.supplierType) businessParams['SupplierType'] = params.supplierType;
  if (params.skillChannel) businessParams['SkillChannel'] = params.skillChannel;
  if (params.categoryId) businessParams['CategoryId'] = params.categoryId;
  if (params.filter) businessParams['Filter'] = params.filter;

  appendListParam(businessParams, 'SkillIds', params.skillIds);

  const response = await client.doAnonymousRPC(context, 'ListSkills', SKILL_API_VERSION, businessParams);

  const rawSkills = (response.Skills ?? []) as Array<Record<string, unknown>>;
  const skills: SkillItem[] = rawSkills.map((s) => ({
    skillId: (s.SkillId ?? '') as string,
    skillName: (s.SkillName ?? '') as string,
    slug: (s.Slug ?? '') as string,
    skillIconUrl: (s.SkillIconUrl ?? '') as string,
    displayName: (s.DisplayName ?? '') as string,
    categoryName: (s.CategoryName ?? '') as string,
    tags: convertSkillTags(s.Tags as Array<Record<string, unknown>> | undefined),
    supportOSList: convertSkillTags(s.SupportOSList as Array<Record<string, unknown>> | undefined),
    defaultVersion: (s.DefaultVersion ?? '') as string,
    description: (s.Description ?? '') as string,
    supplierType: (s.SupplierType ?? '') as string,
    sourceMarket: (s.SourceMarket ?? '') as string,
    enable: (s.Enable ?? '') as string,
  }));

  return {
    requestId: (response.RequestId ?? '') as string,
    skills,
  };
}

/**
 * 获取已安装的 Skill 列表
 *
 * @api Action: ListInstalledSkills, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 已安装 Skill 列表
 */
export async function listInstalledSkills(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListInstalledSkillsParams,
): Promise<ListInstalledSkillsResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: ListInstalledSkills: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: ListInstalledSkills: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.desktopId) businessParams['DesktopId'] = params.desktopId;
  if (params.categoryId) businessParams['CategoryId'] = params.categoryId;
  if (params.skillName) businessParams['SkillName'] = params.skillName;

  appendSubAgentProvider(businessParams, params.subAgentProvider);
  const response = await client.doAnonymousRPC(context, 'ListInstalledSkills', SKILL_API_VERSION, businessParams);

  const rawInstalledSkills = (response.InstalledSkills ?? []) as Array<Record<string, unknown>>;
  const installedSkills: InstalledSkill[] = rawInstalledSkills.map((s) => ({
    skillId: (s.SkillId ?? '') as string,
    skillName: (s.SkillName ?? '') as string,
    slug: (s.Slug ?? '') as string,
    version: (s.Version ?? '') as string,
    displayName: (s.DisplayName ?? '') as string,
    description: (s.Description ?? '') as string,
    skillSummary: (s.SkillSummary ?? '') as string,
    skillIcon: (s.SkillIcon ?? '') as string,
    skillIconUrl: (s.SkillIconUrl ?? '') as string,
    categoryId: (s.CategoryId ?? '') as string,
    categoryName: (s.CategoryName ?? '') as string,
    userEnabled: skillBoolean(s.UserEnabled),
    adminEnabled: skillBoolean(s.AdminEnabled),
    gmtInstalled: (s.GmtInstalled ?? '') as string,
    operationStatus: (s.OperationStatus ?? '') as string,
    operationType: (s.OperationType ?? '') as string,
    supplierType: (s.SupplierType ?? '') as string,
    author: (s.Author ?? '') as string,
    sourceMarket: (s.SourceMarket ?? '') as string,
    sourceLink: (s.SourceLink ?? '') as string,
    gmtCreated: (s.GmtCreated ?? '') as string,
    tags: convertInstalledSkillTags(s.Tags as Array<Record<string, unknown>> | undefined),
    supportOSList: convertInstalledSkillTags(s.SupportOSList as Array<Record<string, unknown>> | undefined),
    taskId: (s.TaskId ?? '') as string,
    autoInstall: skillBoolean(s.AutoInstall),
  }));

  return {
    requestId: (response.RequestId ?? '') as string,
    installedSkills,
  };
}

/**
 * 获取 Skill 分类列表
 *
 * @api Action: ListCategories, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns Skill 分类列表
 */
export async function listCategories(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListCategoriesParams,
): Promise<ListCategoriesResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: ListCategories: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: ListCategories: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;

  const response = await client.doAnonymousRPC(context, 'ListCategories', SKILL_API_VERSION, businessParams);

  const rawCategories = (response.Categories ?? []) as Array<Record<string, unknown>>;
  const categories: SkillCategory[] = rawCategories.map((c) => ({
    categoryId: (c.CategoryId ?? '') as string,
    categoryName: (c.CategoryName ?? '') as string,
  }));

  return {
    requestId: (response.RequestId ?? '') as string,
    categories,
  };
}

/**
 * 启用/禁用 Skill
 *
 * @api Action: SetSkillEnabled, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 操作任务 ID 列表
 */
export async function setSkillEnabled(
  client: AnonymousClient,
  context: ExecutionContext,
  params: SetSkillEnabledParams,
): Promise<SetSkillEnabledResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: SetSkillEnabled: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: SetSkillEnabled: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    Enabled: String(params.enabled),
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.desktopId) businessParams['DesktopId'] = params.desktopId;

  appendListParam(businessParams, 'SkillNames', params.skillNames);

  appendSubAgentProvider(businessParams, params.subAgentProvider);
  const response = await client.doAnonymousRPC(context, 'SetSkillEnabled', SKILL_API_VERSION, businessParams);

  // Data.TaskIds 包含任务 ID 列表
  const data = response.Data as Record<string, unknown> | undefined;
  const taskIds = skillTaskIds(data?.TaskIds);

  return {
    requestId: (response.RequestId ?? '') as string,
    taskIds,
  };
}

/**
 * 获取单个操作任务状态
 *
 * @api Action: GetOperationTask, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 操作任务信息
 */
export async function getOperationTask(
  client: AnonymousClient,
  context: ExecutionContext,
  params: GetOperationTaskParams,
): Promise<GetOperationTaskResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: GetOperationTask: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: GetOperationTask: SessionId is required');
  }
  if (!params.taskId) {
    throw new Error('appstream: GetOperationTask: TaskId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    TaskId: params.taskId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;

  const response = await client.doAnonymousRPC(context, 'GetOperationTask', SKILL_API_VERSION, businessParams);

  const rawTask = response.OperationTask as Record<string, unknown> | undefined;
  let operationTask: OperationTask | null = null;
  if (rawTask) {
    operationTask = {
      taskId: (rawTask.TaskId ?? '') as string,
      skillId: (rawTask.SkillId ?? '') as string,
      operationType: (rawTask.OperationType ?? '') as string,
      operationStatus: (rawTask.OperationStatus ?? '') as string,
      errorMsg: (rawTask.ErrorMsg ?? '') as string,
      gmtComplete: (rawTask.GmtComplete ?? '') as string,
      skillName: (rawTask.SkillName ?? '') as string,
    };
  }

  return {
    requestId: (response.RequestId ?? '') as string,
    operationTask,
  };
}

/**
 * 批量获取操作任务状态
 *
 * @api Action: BatchGetOperationTask, Version: 2025-07-30
 *
 * @param client - 匿名客户端（ecd 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 操作任务列表
 */
export async function batchGetOperationTask(
  client: AnonymousClient,
  context: ExecutionContext,
  params: BatchGetOperationTaskParams,
): Promise<BatchGetOperationTaskResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: BatchGetOperationTask: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: BatchGetOperationTask: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;

  appendListParam(businessParams, 'TaskIds', params.taskIds);

  let response: Record<string, unknown>;
  try {
    response = await client.doAnonymousRPC(context, 'BatchGetOperationTask', SKILL_API_VERSION, businessParams);
  } catch (error) {
    // Some deployed POP metadata rejects a correctly flattened nonempty list.
    // Recover this read through the existing single-task endpoint, with the
    // same credentials and exact IDs. Never replay the originating mutation.
    let code: unknown;
    if (error instanceof APIError && error.statusCode === 400) {
      try { code = JSON.parse(error.rawBody).Code; } catch { /* preserve error */ }
    }
    if (code !== 'Missing.TaskIds' || !params.taskIds?.length || params.taskIds.length > 100 || params.taskIds.some(id => typeof id !== 'string' || !id.trim())) throw error;
    const operationTasks: OperationTask[] = [];
    for (const taskId of [...new Set(params.taskIds)]) {
      const result = await getOperationTask(client, context, { loginToken: params.loginToken, sessionId: params.sessionId, loginRegionId: params.loginRegionId, taskId });
      if (!result.operationTask || result.operationTask.taskId !== taskId) throw new Error('Skill operation task identity mismatch');
      operationTasks.push(result.operationTask);
    }
    return { requestId: '', operationTasks };
  }

  const rawTasks = (response.OperationTasks ?? []) as Array<Record<string, unknown>>;
  const operationTasks: OperationTask[] = rawTasks.map((t) => ({
    taskId: (t.TaskId ?? '') as string,
    skillId: (t.SkillId ?? '') as string,
    operationType: (t.OperationType ?? '') as string,
    operationStatus: (t.OperationStatus ?? '') as string,
    errorMsg: (t.ErrorMsg ?? '') as string,
    gmtComplete: (t.GmtComplete ?? '') as string,
    skillName: (t.SkillName ?? '') as string,
  }));

  return {
    requestId: (response.RequestId ?? '') as string,
    operationTasks,
  };
}

/**
 * 查询 Agent 授权的技能列表
 *
 * @api Action: ListAgentAuthedSkills, Version: 2025-07-30
 */
export async function listIdentityAuthedSkills(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListIdentityAuthedSkillsParams,
): Promise<ListIdentityAuthedSkillsResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: ListAgentAuthedSkills: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: ListAgentAuthedSkills: SessionId is required');
  }
  if (!params.identityId) {
    throw new Error('appstream: ListAgentAuthedSkills: IdentityId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    IdentityId: params.identityId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.skillChannel) businessParams['SkillChannel'] = params.skillChannel;
  if (params.agentPlatform) businessParams['AgentPlatform'] = params.agentPlatform;
  if (params.agentProvider) businessParams['AgentProvider'] = params.agentProvider;
  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.clientOS) businessParams['ClientOS'] = params.clientOS;
  if (params.clientVersion) businessParams['ClientVersion'] = params.clientVersion;

  appendSubAgentProvider(businessParams, params.subAgentProvider);
  const response = await client.doAnonymousRPC(context, 'ListAgentAuthedSkills', SKILL_API_VERSION, businessParams);

  const rawSkills = (response.Skills ?? []) as Array<Record<string, unknown>>;
  const skills: AgentAuthedSkill[] = rawSkills.map((s) => ({
    skillId: (s.SkillId ?? '') as string,
    autoInstall: skillBoolean(s.AutoInstall),
    channel: (s.Channel ?? '') as string,
    skillName: (s.SkillName ?? '') as string,
    slug: (s.Slug ?? '') as string,
    displayName: (s.DisplayName ?? '') as string,
    description: (s.Description ?? '') as string,
    skillIcon: (s.SkillIcon ?? '') as string,
    skillIconUrl: (s.SkillIconUrl ?? '') as string,
    skillSummary: (s.SkillSummary ?? '') as string,
    categoryId: (s.CategoryId ?? '') as string,
    categoryName: (s.CategoryName ?? '') as string,
    categoryIcon: (s.CategoryIcon ?? '') as string,
    supplierType: (s.SupplierType ?? '') as string,
    author: (s.Author ?? '') as string,
    sourceMarket: (s.SourceMarket ?? '') as string,
    sourceLink: (s.SourceLink ?? '') as string,
    gmtCreated: (s.GmtCreated ?? '') as string,
    version: (s.Version ?? '') as string,
    adminEnabled: skillBoolean(s.AdminEnabled),
    supportOSList: (s.SupportOSList ?? []) as string[],
    identityResourceId: (s.IdentityResourceId ?? '') as string,
    installed: skillBoolean(s.Installed),
    userEnabled: skillBoolean(s.UserEnabled),
    gmtInstalled: (s.GmtInstalled ?? '') as string,
    taskId: (s.TaskId ?? '') as string,
    operationStatus: (s.OperationStatus ?? '') as string,
    operationType: (s.OperationType ?? '') as string,
    triggerWords: (s.TriggerWords ?? []) as string[],
    tags: convertSkillTags(s.Tags as Array<Record<string, unknown>> | undefined),
  }));

  return {
    requestId: (response.RequestId ?? '') as string,
    skills,
    totalCount: (response.TotalCount ?? 0) as number,
  };
}

/**
 * 企业安装技能
 *
 * @api Action: EntInstallSkills, Version: 2025-07-30
 */
export async function entInstallSkills(
  client: AnonymousClient,
  context: ExecutionContext,
  params: EntInstallSkillsParams,
): Promise<EntInstallSkillsResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: EntInstallSkills: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: EntInstallSkills: SessionId is required');
  }
  if (!params.identityId) {
    throw new Error('appstream: EntInstallSkills: IdentityId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    IdentityId: params.identityId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.agentProvider) businessParams['AgentProvider'] = params.agentProvider;
  if (params.agentPlatform) businessParams['AgentPlatform'] = params.agentPlatform;

  appendListParam(businessParams, 'SkillIds', params.skillIds);

  appendSubAgentProvider(businessParams, params.subAgentProvider);
  const response = await client.doAnonymousRPC(context, 'EntInstallSkills', SKILL_API_VERSION, businessParams);

  const operationTasks = skillOperationTasks(response.OperationTasks);

  return {
    requestId: (response.RequestId ?? '') as string,
    operationTasks,
    skippedSkillIds: (response.SkippedSkillIds ?? []) as string[],
  };
}

/**
 * 企业卸载技能
 *
 * @api Action: EntUninstallSkills, Version: 2025-07-30
 */
export async function entUninstallSkills(
  client: AnonymousClient,
  context: ExecutionContext,
  params: EntUninstallSkillsParams,
): Promise<EntUninstallSkillsResponse> {
  if (!params.loginToken) {
    throw new Error('appstream: EntUninstallSkills: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('appstream: EntUninstallSkills: SessionId is required');
  }
  if (!params.identityId) {
    throw new Error('appstream: EntUninstallSkills: IdentityId is required');
  }
  if (!params.skillInfos || params.skillInfos.length === 0) {
    throw new Error('appstream: EntUninstallSkills: SkillInfos is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    IdentityId: params.identityId,
  };

  if (params.loginRegionId) businessParams['LoginRegionId'] = params.loginRegionId;
  if (params.agentProvider) businessParams['AgentProvider'] = params.agentProvider;
  if (params.agentPlatform) businessParams['AgentPlatform'] = params.agentPlatform;

  params.skillInfos.forEach((info, index) => {
    businessParams[`SkillInfos.${index + 1}.SkillId`] = info.skillId;
    if (info.skillName) {
      businessParams[`SkillInfos.${index + 1}.SkillName`] = info.skillName;
    }
  });

  appendSubAgentProvider(businessParams, params.subAgentProvider);
  const response = await client.doAnonymousRPC(context, 'EntUninstallSkills', SKILL_API_VERSION, businessParams);

  const operationTasks = skillOperationTasks(response.OperationTasks);

  return {
    requestId: (response.RequestId ?? '') as string,
    operationTasks,
    skippedSkillIds: (response.SkippedSkillIds ?? []) as string[],
  };
}
