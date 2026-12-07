/**
 * 知识库相关 CloudAPI
 * 对应 POP 接口: ecd::2020-10-02（skillMgmtClient 端点）
 *
 * 知识库 API 提供知识空间查询、文件列表、下载任务初始化与启动等能力。
 * 通过 AnonymousClient 调用 POP API。
 */

import { AnonymousClient } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import {
  KnowledgeSpace, KnowledgeFile, KnowledgeFileSyncStatus, DownloadTask, DownloadTaskResult,
  ListKnowledgeFilesResponse,
} from '../../../model/knowledge';

// 知识库 API 使用 ecd::2020-10-02 版本
const KNOWLEDGE_API_VERSION = '2020-10-02';

// ========== 请求参数类型 ==========

export interface ListAgentKnowledgeSpacesParams {
  loginToken: string;
  sessionId: string;
  agentId: string;
  agentType?: string;
  clientId?: string;
}

export interface ListKnowledgeFilesParams {
  loginToken: string;
  sessionId: string;
  knowledgeSpaceId: string;
  categoryId?: string;
  fileNameFilter?: string;
  pageNumber?: number;
  pageSize?: number;
  clientId?: string;
}

export interface InitKnowledgeFileDownloadTasksParams {
  loginToken: string;
  sessionId: string;
  knowledgeSpaceId: string;
  files: { fileId: string; fileName?: string; filePath?: string }[];
  uuid?: string;
  clientId?: string;
}

export interface StartKnowledgeFileDownloadTasksParams {
  loginToken: string;
  sessionId: string;
  knowledgeSpaceId: string;
  taskIds: string[];
  uuid?: string;
  clientId?: string;
}

// ========== 响应类型 ==========

export interface ListAgentKnowledgeSpacesResult {
  requestId: string;
  knowledgeSpaces: KnowledgeSpace[];
}

export interface ListKnowledgeFilesResult {
  requestId: string;
  files: KnowledgeFile[];
  totalCount: number;
  pageNumber: number;
  pageSize: number;
}

export interface InitKnowledgeFileDownloadTasksResult {
  requestId: string;
  tasks: DownloadTask[];
}

export interface StartKnowledgeFileDownloadTasksResult {
  requestId: string;
  taskResults: DownloadTaskResult[];
}

// ========== 辅助函数 ==========

/**
 * 将数组参数序列化为 POP API flat 格式（索引从 1 开始）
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
 * 将对象数组参数序列化为 POP API flat 格式（索引从 1 开始）
 * 例如: [{fileId:'a', fileName:'b'}] → { 'Files.1.FileId': 'a', 'Files.1.FileName': 'b' }
 */
function appendObjectListParam(
  params: Record<string, string>,
  prefix: string,
  items: Record<string, string | undefined>[],
  fieldMapping: Record<string, string>,
): void {
  if (!items || items.length === 0) return;
  items.forEach((item, index) => {
    const idx = index + 1;
    for (const [camelKey, popKey] of Object.entries(fieldMapping)) {
      const value = item[camelKey];
      if (value !== undefined && value !== '') {
        params[`${prefix}.${idx}.${popKey}`] = value;
      }
    }
  });
}

/**
 * 从响应中获取字段值，兼容 PascalCase（POP网关）和 camelCase（服务直通）两种格式
 */
function getField(obj: Record<string, unknown>, pascalKey: string, camelKey: string): unknown {
  return obj[pascalKey] !== undefined ? obj[pascalKey] : obj[camelKey];
}

/**
 * 从响应中获取列表数据，兼容多种响应格式：
 * - POP 格式: response.{PascalName} (如 KnowledgeSpaces)
 * - 直通格式: response.Data 或 response.data (数组或含子字段的对象)
 */
function getListFromResponse(
  response: Record<string, unknown>,
  pascalKey: string,
  nestedKey?: string,
): Array<Record<string, unknown>> {
  // 优先尝试 POP 标准格式
  if (Array.isArray(response[pascalKey])) {
    return response[pascalKey] as Array<Record<string, unknown>>;
  }
  const camelKey = pascalKey.charAt(0).toLowerCase() + pascalKey.slice(1);
  if (Array.isArray(response[camelKey])) return response[camelKey] as Array<Record<string, unknown>>;
  // 尝试 Data/data 字段
  const data = (response.Data ?? response.data) as unknown;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const object = data as Record<string, unknown>;
    const rows = object[pascalKey] ?? object[camelKey];
    if (Array.isArray(rows)) return rows as Array<Record<string, unknown>>;
  }
  if (nestedKey) {
    // 嵌套格式: data.{nestedKey} (如 data.tasks)
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const nested = (data as Record<string, unknown>);
      const arr = nested[nestedKey] ?? nested[nestedKey.charAt(0).toUpperCase() + nestedKey.slice(1)];
      if (Array.isArray(arr)) return arr as Array<Record<string, unknown>>;
    }
    // 直接数组格式: Data/data 本身就是列表（POP 网关返回 Data: [...]）
    if (Array.isArray(data)) return data as Array<Record<string, unknown>>;
  } else {
    // 直接数组格式: data 本身是数组
    if (Array.isArray(data)) return data as Array<Record<string, unknown>>;
  }
  throw new Error('knowledge: malformed list response');
}

// ========== API 函数 ==========

/**
 * 查询 Agent 关联的知识库空间列表
 *
 * @api Action: AnonymousListAgentKnowledgeSpaces, Version: 2020-10-02
 *
 * @param client - 匿名客户端（skillMgmt 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 知识库空间列表
 */
export async function listAgentKnowledgeSpaces(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListAgentKnowledgeSpacesParams,
): Promise<ListAgentKnowledgeSpacesResult> {
  if (!params.loginToken) {
    throw new Error('knowledge: AnonymousListAgentKnowledgeSpaces: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('knowledge: AnonymousListAgentKnowledgeSpaces: SessionId is required');
  }
  if (!params.agentId) {
    throw new Error('knowledge: AnonymousListAgentKnowledgeSpaces: AgentId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    AgentId: params.agentId,
  };

  if (params.agentType) businessParams['AgentType'] = params.agentType;
  if (params.clientId) businessParams['ClientId'] = params.clientId;

  const response = await client.doAnonymousRPC(
    context,
    'AnonymousListAgentKnowledgeSpaces',
    KNOWLEDGE_API_VERSION,
    businessParams,
  );

  const rawSpaces = getListFromResponse(response, 'KnowledgeSpaces');
  const knowledgeSpaces: KnowledgeSpace[] = rawSpaces.map((s) => ({
    spaceId: (getField(s, 'SpaceId', 'spaceId') ?? '') as string,
    spaceName: (getField(s, 'SpaceName', 'spaceName') ?? '') as string,
    regionId: (getField(s, 'RegionId', 'regionId') ?? '') as string,
    wyDriveId: (getField(s, 'WyDriveId', 'wyDriveId') ?? '') as string,
  }));

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    knowledgeSpaces,
  };
}

/**
 * 查询知识库文件列表
 *
 * @api Action: AnonymousListKnowledgeFiles, Version: 2020-10-02
 *
 * @param client - 匿名客户端（skillMgmt 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 知识库文件列表
 */
export async function listKnowledgeFiles(
  client: AnonymousClient,
  context: ExecutionContext,
  params: ListKnowledgeFilesParams,
): Promise<ListKnowledgeFilesResult> {
  if (!params.loginToken) {
    throw new Error('knowledge: AnonymousListKnowledgeFiles: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('knowledge: AnonymousListKnowledgeFiles: SessionId is required');
  }
  if (!params.knowledgeSpaceId) {
    throw new Error('knowledge: AnonymousListKnowledgeFiles: KnowledgeSpaceId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    KnowledgeSpaceId: params.knowledgeSpaceId,
  };

  if (params.categoryId) businessParams['CategoryId'] = params.categoryId;
  if (params.fileNameFilter) businessParams['FileNameFilter'] = params.fileNameFilter;
  if (params.pageNumber !== undefined) businessParams['PageNumber'] = String(params.pageNumber);
  if (params.pageSize !== undefined) businessParams['PageSize'] = String(params.pageSize);
  if (params.clientId) businessParams['ClientId'] = params.clientId;

  const response = await client.doAnonymousRPC(
    context,
    'AnonymousListKnowledgeFiles',
    KNOWLEDGE_API_VERSION,
    businessParams,
  );

  const rawFiles = getListFromResponse(response, 'Files');
  const data = response.Data ?? response.data;
  const pagination = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : response;
  const files: KnowledgeFile[] = rawFiles.map((f) => ({
    id: Number(getField(f, 'Id', 'id')) || 0,
    fileId: (getField(f, 'FileId', 'fileId') ?? '') as string,
    fileName: (getField(f, 'FileName', 'fileName') ?? '') as string,
    fileSize: Number(getField(f, 'FileSize', 'fileSize')) || 0,
    fileType: (getField(f, 'FileType', 'fileType') ?? '') as string,
    fileIconUrl: (getField(f, 'FileIconUrl', 'fileIconUrl') ?? '') as string,
    fileMd5: (getField(f, 'FileMd5', 'fileMd5') ?? '') as string,
    categoryId: (getField(f, 'CategoryId', 'categoryId') ?? '') as string,
    status: (getField(f, 'Status', 'status') ?? '') as KnowledgeFileSyncStatus,
    failReason: (getField(f, 'FailReason', 'failReason') ?? undefined) as string | undefined,
    bailianFileId: (getField(f, 'BailianFileId', 'bailianFileId') ?? undefined) as string | undefined,
    gmtCreated: (getField(f, 'GmtCreated', 'gmtCreated') ?? '') as string,
    gmtModified: (getField(f, 'GmtModified', 'gmtModified') ?? '') as string,
    gmtCompleted: (getField(f, 'GmtCompleted', 'gmtCompleted') ?? undefined) as string | undefined,
  }));

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    files,
    totalCount: Number(getField(pagination, 'TotalCount', 'totalCount')) || 0,
    pageNumber: Number(getField(pagination, 'PageNumber', 'pageNumber')) || 0,
    pageSize: Number(getField(pagination, 'PageSize', 'pageSize')) || 0,
  };
}

/**
 * 初始化知识库文件下载任务
 *
 * @api Action: AnonymousInitKnowledgeFileDownloadTasks, Version: 2020-10-02
 *
 * @param client - 匿名客户端（skillMgmt 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 初始化的下载任务列表
 */
export async function initKnowledgeFileDownloadTasks(
  client: AnonymousClient,
  context: ExecutionContext,
  params: InitKnowledgeFileDownloadTasksParams,
): Promise<InitKnowledgeFileDownloadTasksResult> {
  if (!params.loginToken) {
    throw new Error('knowledge: AnonymousInitKnowledgeFileDownloadTasks: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('knowledge: AnonymousInitKnowledgeFileDownloadTasks: SessionId is required');
  }
  if (!params.knowledgeSpaceId) {
    throw new Error('knowledge: AnonymousInitKnowledgeFileDownloadTasks: KnowledgeSpaceId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    KnowledgeSpaceId: params.knowledgeSpaceId,
  };

  if (params.uuid) businessParams['Uuid'] = params.uuid;
  if (params.clientId) businessParams['ClientId'] = params.clientId;

  // Files 使用 POP flat 格式序列化
  appendObjectListParam(
    businessParams,
    'Files',
    params.files.map((f) => ({ fileId: f.fileId, fileName: f.fileName, filePath: f.filePath })),
    { fileId: 'FileId', fileName: 'FileName', filePath: 'FilePath' },
  );

  const response = await client.doAnonymousRPC(
    context,
    'AnonymousInitKnowledgeFileDownloadTasks',
    KNOWLEDGE_API_VERSION,
    businessParams,
  );

  const rawTasks = getListFromResponse(response, 'Tasks', 'tasks');
  const tasks: DownloadTask[] = rawTasks.map((t) => ({
    taskId: (getField(t, 'TaskId', 'taskId') ?? '') as string,
    fileName: (getField(t, 'FileName', 'fileName') ?? undefined) as string | undefined,
    filePath: (getField(t, 'FilePath', 'filePath') ?? undefined) as string | undefined,
  }));

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    tasks,
  };
}

/**
 * 启动知识库文件下载任务（获取下载 URL）
 *
 * @api Action: AnonymousStartKnowledgeFileDownloadTasks, Version: 2020-10-02
 *
 * @param client - 匿名客户端（skillMgmt 端点）
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 下载任务结果（含下载 URL）
 */
export async function startKnowledgeFileDownloadTasks(
  client: AnonymousClient,
  context: ExecutionContext,
  params: StartKnowledgeFileDownloadTasksParams,
): Promise<StartKnowledgeFileDownloadTasksResult> {
  if (!params.loginToken) {
    throw new Error('knowledge: AnonymousStartKnowledgeFileDownloadTasks: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('knowledge: AnonymousStartKnowledgeFileDownloadTasks: SessionId is required');
  }
  if (!params.knowledgeSpaceId) {
    throw new Error('knowledge: AnonymousStartKnowledgeFileDownloadTasks: KnowledgeSpaceId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    KnowledgeSpaceId: params.knowledgeSpaceId,
  };

  if (params.uuid) businessParams['Uuid'] = params.uuid;
  if (params.clientId) businessParams['ClientId'] = params.clientId;

  // TaskIds 使用 POP flat 格式序列化
  appendListParam(businessParams, 'TaskIds', params.taskIds);

  const response = await client.doAnonymousRPC(
    context,
    'AnonymousStartKnowledgeFileDownloadTasks',
    KNOWLEDGE_API_VERSION,
    businessParams,
  );

  const rawResults = getListFromResponse(response, 'TaskResults', 'tasks');
  const taskResults: DownloadTaskResult[] = rawResults.map((r) => ({
    taskId: (getField(r, 'TaskId', 'taskId') ?? '') as string,
    url: (getField(r, 'Url', 'url') ?? '') as string,
  }));

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    taskResults,
  };
}
