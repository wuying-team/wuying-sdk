/**
 * WyDrive 文件空间相关 CloudAPI
 * 对应 POP 接口: ecd::2020-10-02 / ecd::2025-07-30
 *
 * WyDrive API 提供文件空间管理能力，包括空间查询、文件列表、文件删除、下载链接获取、
 * JVS 文件同步等功能。通过 AnonymousClient 调用 POP API。
 */

import { AnonymousClient } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import { APIError } from '../../../model/errors';
import {
  WyDrive, WyDriveFile, FileTag, DownloadUrlInfo, JvsMsgSyncState,
  JvsFileSyncStateEnum,
  DescribeWyDrivesResponse,
  DescribeWyDriveFilesResponse,
} from '../../../model/wydrive';

// DescribeWyDrives 使用 ecd::2025-07-30 版本
const WYDRIVE_STORAGE_VERSION = '2025-07-30';
// 其余 WyDrive API 使用 ecd::2020-10-02 版本
const WYDRIVE_API_VERSION = '2020-10-02';

// ========== 请求参数类型 ==========

export interface DescribeWyDrivesParams {
  loginToken: string;
  sessionId: string;
  clientId?: string;
  productType?: string;
  botId?: string;
}

export interface DescribeWyDriveFilesParams {
  loginToken: string;
  sessionId: string;
  clientId?: string;
  regionId: string;
  wyDriveId?: string;
  parentFolderId?: string;
  parentFolderPath?: string;
  fileNameFilter?: string;
  pageSize?: number;
  pageNumber?: number;
  orderType?: string;
  productType?: string;
  jvsSessionId?: string;
}

export interface DeleteWyDriveFileParams {
  loginToken: string;
  sessionId: string;
  clientId?: string;
  sessionToken?: string;
  regionId: string;
  fileId?: string;
  filePath?: string;
  wyDriveId?: string;
  fileName?: string;
  eTag?: string;
  isSyncDisk?: boolean;
  productType?: string;
  parentFolderPath?: string;
}

export interface GetDownloadUrlParams {
  loginToken: string;
  sessionId: string;
  clientId?: string;
  sessionToken?: string;
  regionId: string;
  fileId?: string;
  filePath?: string;
  wyDriveId?: string;
  endpointType?: string;
  productType?: string;
}

export interface AddJvsFileByOssUrlParams {
  loginToken: string;
  sessionId: string;
  clientId?: string;
  sessionToken?: string;
  regionId: string;
  ossUrl: string;
  fileName?: string;
  jvsBotId?: string;
  jvsSessionId?: string;
  jvsMsgId?: string;
  productType?: string;
}

export interface DescribeJvsFileSyncStatesParams {
  loginToken: string;
  sessionId: string;
  clientId?: string;
  sessionToken?: string;
  regionId: string;
  wyDriveId: string;
  productType: string;
  jvsSessionId: string;
  jvsMsgs: { msgId: string; msgTime: string }[];
}

// ========== 响应类型 ==========

export interface DescribeWyDrivesResult {
  requestId: string;
  drives: WyDrive[];
  totalSize: number;
  usedSize: number;
  capacityNotEnough: boolean;
}

export interface DescribeWyDriveFilesResult {
  requestId: string;
  files: WyDriveFile[];
  totalCount: number;
}

export interface GetDownloadUrlResult {
  requestId: string;
  url: string;
  expireTime: string;
  fileName: string;
  size: number;
}

export interface DescribeJvsFileSyncStatesResult {
  requestId: string;
  jvsMsgSyncStates: JvsMsgSyncState[];
}

// ========== 辅助函数 ==========

/**
 * 兼容 PascalCase 和 camelCase 字段名
 */
function getField(obj: Record<string, unknown>, pascalKey: string, camelKey: string): unknown {
  return obj[pascalKey] !== undefined ? obj[pascalKey] : obj[camelKey];
}

/**
 * 解包 data 层：服务可能返回 {Data: {...}} / {data: {...}} 或直接 {...}
 */
function getDataPayload(response: Record<string, unknown>): Record<string, unknown> {
  const data = response.Data ?? response.data;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return data as Record<string, unknown>;
  }
  return response;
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
 * 将对象数组参数序列化为 POP API flat 格式（索引从 1 开始）
 * 例如: [{msgId:'a', msgTime:'b'}] → { 'JvsMsgs.1.MsgId': 'a', 'JvsMsgs.1.MsgTime': 'b' }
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

// ========== API 函数 ==========

/**
 * 查询 WyDrive 文件空间列表
 *
 * @api Action: AnonymousDescribeWyDrives, Version: 2025-07-30
 *
 * @param client - 匿名客户端
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns WyDrive 空间列表
 */
export async function describeWyDrives(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeWyDrivesParams,
): Promise<DescribeWyDrivesResult> {
  if (!params.loginToken) {
    throw new Error('wydrive: DescribeWyDrives: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('wydrive: DescribeWyDrives: SessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.productType) businessParams['ProductType'] = params.productType;
  if (params.botId) businessParams['BotId'] = params.botId;

  const response = await client.doAnonymousRPC(
    context,
    'DescribeWyDrives',
    WYDRIVE_STORAGE_VERSION,
    businessParams,
  );

  const payload = getDataPayload(response);
  const rawDrives = (getField(payload, 'WyDrives', 'wyDrives') ?? []) as Array<Record<string, unknown>>;
  const drives: WyDrive[] = rawDrives.map((d) => ({
    wyDriveId: (getField(d, 'WyDriveId', 'wyDriveId') ?? '') as string,
    createdTime: (getField(d, 'CreatedTime', 'createdTime') ?? '') as string,
    regionId: (getField(d, 'RegionId', 'regionId') ?? '') as string,
    name: (getField(d, 'Name', 'name') ?? '') as string,
    ownerId: (getField(d, 'OwnerId', 'ownerId') ?? '') as string,
    totalSize: Number(getField(d, 'TotalSize', 'totalSize')) || 0,
    usedSize: Number(getField(d, 'UsedSize', 'usedSize')) || 0,
    status: (getField(d, 'Status', 'status') ?? '') as string,
    botId: (getField(d, 'BotId', 'botId') ?? '') as string,
    botIcon: (getField(d, 'BotIcon', 'botIcon') ?? '') as string,
    deletable: getField(d, 'Deletable', 'deletable') === true || getField(d, 'Deletable', 'deletable') === 'true',
    enableAutoSync: getField(d, 'EnableAutoSync', 'enableAutoSync') === true || getField(d, 'EnableAutoSync', 'enableAutoSync') === 'true',
  }));

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    drives,
    totalSize: Number(getField(payload, 'TotalSize', 'totalSize')) || 0,
    usedSize: Number(getField(payload, 'UsedSize', 'usedSize')) || 0,
    capacityNotEnough: getField(payload, 'CapacityNotEnough', 'capacityNotEnough') === true || getField(payload, 'CapacityNotEnough', 'capacityNotEnough') === 'true',
  };
}

/**
 * 查询 WyDrive 文件列表
 *
 * @api Action: AnonymousDescribeWyDriveFiles, Version: 2020-10-02
 *
 * @param client - 匿名客户端
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns WyDrive 文件列表
 */
export async function describeWyDriveFiles(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeWyDriveFilesParams,
): Promise<DescribeWyDriveFilesResult> {
  if (!params.loginToken) {
    throw new Error('wydrive: DescribeWyDriveFiles: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('wydrive: DescribeWyDriveFiles: SessionId is required');
  }
  if (!params.regionId) {
    throw new Error('wydrive: DescribeWyDriveFiles: RegionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    RegionId: params.regionId,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.wyDriveId) businessParams['WyDriveId'] = params.wyDriveId;
  if (params.parentFolderId) businessParams['ParentFolderId'] = params.parentFolderId;
  if (params.parentFolderPath) businessParams['ParentFolderPath'] = params.parentFolderPath;
  if (params.fileNameFilter) businessParams['FileNameFilter'] = params.fileNameFilter;
  if (params.pageSize !== undefined) businessParams['PageSize'] = String(params.pageSize);
  if (params.pageNumber !== undefined) businessParams['PageNumber'] = String(params.pageNumber);
  if (params.orderType) businessParams['OrderType'] = params.orderType;
  if (params.productType) businessParams['ProductType'] = params.productType;
  if (params.jvsSessionId) businessParams['JvsSessionId'] = params.jvsSessionId;

  const response = await client.doAnonymousRPC(
    context,
    'DescribeWyDriveFiles',
    WYDRIVE_API_VERSION,
    businessParams,
  );

  const payload = getDataPayload(response);
  const rawFiles = (getField(payload, 'WyDriveFiles', 'wyDriveFiles') ?? getField(payload, 'Files', 'files') ?? []) as Array<Record<string, unknown>>;
  const files: WyDriveFile[] = rawFiles.map((f) => {
    const rawTags = (getField(f, 'Tags', 'tags') ?? []) as Array<Record<string, unknown>>;
    const tags: FileTag[] = rawTags.map((t) => ({
      value: (getField(t, 'Value', 'value') ?? '') as string,
      desc: (getField(t, 'Desc', 'desc') ?? '') as string,
      style: (getField(t, 'Style', 'style') ?? '') as string,
      type: (getField(t, 'Type', 'type') ?? '') as string,
    }));

    return {
      fileId: (getField(f, 'FileId', 'fileId') ?? '') as string,
      fileName: (getField(f, 'FileName', 'fileName') ?? '') as string,
      path: (getField(f, 'Path', 'path') ?? '') as string,
      fileType: (getField(f, 'FileType', 'fileType') ?? '') as string,
      size: Number(getField(f, 'Size', 'size')) || 0,
      status: (getField(f, 'Status', 'status') ?? '') as string,
      fileFormatIconUrl: (getField(f, 'FileFormatIconUrl', 'fileFormatIconUrl') ?? '') as string,
      gmtCreate: (getField(f, 'GmtCreate', 'gmtCreate') ?? '') as string,
      gmtModified: (getField(f, 'GmtModified', 'gmtModified') ?? '') as string,
      eTag: (getField(f, 'ETag', 'eTag') ?? '') as string,
      parentFileId: (getField(f, 'ParentFileId', 'parentFileId') ?? '') as string,
      parentFileName: (getField(f, 'ParentFileName', 'parentFileName') ?? '') as string,
      supportPreview: getField(f, 'SupportPreview', 'supportPreview') === true || getField(f, 'SupportPreview', 'supportPreview') === 'true',
      creator: (getField(f, 'Creator', 'creator') ?? '') as string,
      tags,
    };
  });

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    files,
    totalCount: Number(getField(payload, 'TotalCount', 'totalCount')) || 0,
  };
}

/**
 * 删除 WyDrive 文件
 *
 * @api Action: AnonymousDeleteWyDriveFile, Version: 2020-10-02
 *
 * @param client - 匿名客户端
 * @param context - 执行上下文
 * @param params - 请求参数
 */
export async function deleteWyDriveFile(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DeleteWyDriveFileParams,
): Promise<void> {
  if (!params.loginToken) {
    throw new Error('wydrive: DeleteWyDriveFile: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('wydrive: DeleteWyDriveFile: SessionId is required');
  }
  if (!params.regionId) {
    throw new Error('wydrive: DeleteWyDriveFile: RegionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    RegionId: params.regionId,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.sessionToken) businessParams['SessionToken'] = params.sessionToken;
  if (params.fileId) businessParams['FileId'] = params.fileId;
  if (params.filePath) businessParams['FilePath'] = params.filePath;
  if (params.wyDriveId) businessParams['WyDriveId'] = params.wyDriveId;
  if (params.fileName) businessParams['FileName'] = params.fileName;
  if (params.eTag) businessParams['ETag'] = params.eTag;
  if (params.isSyncDisk !== undefined) businessParams['IsSyncDisk'] = params.isSyncDisk ? 'true' : 'false';
  if (params.productType) businessParams['ProductType'] = params.productType;
  if (params.parentFolderPath) businessParams['ParentFolderPath'] = params.parentFolderPath;

  let response: Record<string, unknown>;
  try {
    response = await client.doAnonymousRPC(context, 'DeleteWyDriveFile', WYDRIVE_API_VERSION, businessParams);
  } catch (error) {
    // The legacy transport treats every Code as an error. This endpoint also
    // returns the documented successful Code=200 envelope after deleting.
    let successful: Record<string, unknown> | undefined;
    if (error instanceof APIError && error.statusCode === 200) {
      try { const value=JSON.parse(error.rawBody); if(value?.Code==='200'||value?.Code===200)successful=value; } catch { /* preserve original error */ }
    }
    if (!successful) throw error;
    response=successful;
  }

  // 防御性检查：兼容 Success/success 字段，若明确返回 false 则抛出错误
  const payload = getDataPayload(response);
  const success = getField(payload, 'Success', 'success');
  const envelopeSuccess = getField(response, 'Success', 'success');
  if (success === false || success === 'false' || envelopeSuccess === false || envelopeSuccess === 'false') {
    throw new Error('wydrive: DeleteWyDriveFile: server returned success=false');
  }
}

/**
 * 获取文件下载 URL
 *
 * @api Action: AnonymousGetDownloadUrl, Version: 2020-10-02
 *
 * @param client - 匿名客户端
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns 下载 URL 信息
 */
export async function getDownloadUrl(
  client: AnonymousClient,
  context: ExecutionContext,
  params: GetDownloadUrlParams,
): Promise<GetDownloadUrlResult> {
  if (!params.loginToken) {
    throw new Error('wydrive: GetDownloadUrl: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('wydrive: GetDownloadUrl: SessionId is required');
  }
  if (!params.regionId) {
    throw new Error('wydrive: GetDownloadUrl: RegionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    RegionId: params.regionId,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.sessionToken) businessParams['SessionToken'] = params.sessionToken;
  if (params.fileId) businessParams['FileId'] = params.fileId;
  if (params.filePath) businessParams['FilePath'] = params.filePath;
  if (params.wyDriveId) businessParams['WyDriveId'] = params.wyDriveId;
  if (params.endpointType) businessParams['EndpointType'] = params.endpointType;
  if (params.productType) businessParams['ProductType'] = params.productType;

  const response = await client.doAnonymousRPC(
    context,
    'GetDownloadUrl',
    WYDRIVE_API_VERSION,
    businessParams,
  );

  const payload = getDataPayload(response);
  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    url: (getField(payload, 'Url', 'url') ?? '') as string,
    expireTime: (getField(payload, 'ExpireTime', 'expireTime') ?? '') as string,
    fileName: (getField(payload, 'FileName', 'fileName') ?? '') as string,
    size: Number(getField(payload, 'Size', 'size')) || 0,
  };
}

/**
 * 通过 OSS URL 添加 JVS 文件
 *
 * @api Action: AnonymousAddJvsFileByOssUrl, Version: 2020-10-02
 *
 * @param client - 匿名客户端
 * @param context - 执行上下文
 * @param params - 请求参数
 */
export async function addJvsFileByOssUrl(
  client: AnonymousClient,
  context: ExecutionContext,
  params: AddJvsFileByOssUrlParams,
): Promise<void> {
  if (!params.loginToken) {
    throw new Error('wydrive: AddJvsFileByOssUrl: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('wydrive: AddJvsFileByOssUrl: SessionId is required');
  }
  if (!params.regionId) {
    throw new Error('wydrive: AddJvsFileByOssUrl: RegionId is required');
  }
  if (!params.ossUrl) {
    throw new Error('wydrive: AddJvsFileByOssUrl: OssUrl is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    RegionId: params.regionId,
    OssUrl: params.ossUrl,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.sessionToken) businessParams['SessionToken'] = params.sessionToken;
  if (params.fileName) businessParams['FileName'] = params.fileName;
  if (params.jvsBotId) businessParams['JvsBotId'] = params.jvsBotId;
  if (params.jvsSessionId) businessParams['JvsSessionId'] = params.jvsSessionId;
  if (params.jvsMsgId) businessParams['JvsMsgId'] = params.jvsMsgId;
  if (params.productType) businessParams['ProductType'] = params.productType;

  const response = await client.doAnonymousRPC(
    context,
    'AddJvsFileByOssUrl',
    WYDRIVE_API_VERSION,
    businessParams,
  );

  // 防御性检查：兼容 Success/success 和 FileId/fileId 字段
  const payload = getDataPayload(response);
  const success = getField(payload, 'Success', 'success');
  if (success === false || success === 'false') {
    throw new Error('wydrive: AddJvsFileByOssUrl: server returned success=false');
  }
}

/**
 * 查询 JVS 文件同步状态
 *
 * @api Action: AnonymousDescribeJvsFileSyncStates, Version: 2020-10-02
 *
 * @param client - 匿名客户端
 * @param context - 执行上下文
 * @param params - 请求参数
 * @returns JVS 消息文件同步状态列表
 */
export async function describeJvsFileSyncStates(
  client: AnonymousClient,
  context: ExecutionContext,
  params: DescribeJvsFileSyncStatesParams,
): Promise<DescribeJvsFileSyncStatesResult> {
  if (!params.loginToken) {
    throw new Error('wydrive: DescribeJvsFileSyncStates: LoginToken is required');
  }
  if (!params.sessionId) {
    throw new Error('wydrive: DescribeJvsFileSyncStates: SessionId is required');
  }
  if (!params.regionId) {
    throw new Error('wydrive: DescribeJvsFileSyncStates: RegionId is required');
  }
  if (!params.wyDriveId) {
    throw new Error('wydrive: DescribeJvsFileSyncStates: WyDriveId is required');
  }
  if (!params.productType) {
    throw new Error('wydrive: DescribeJvsFileSyncStates: ProductType is required');
  }
  if (!params.jvsSessionId) {
    throw new Error('wydrive: DescribeJvsFileSyncStates: JvsSessionId is required');
  }

  const businessParams: Record<string, string> = {
    LoginToken: params.loginToken,
    SessionId: params.sessionId,
    RegionId: params.regionId,
    WyDriveId: params.wyDriveId,
    ProductType: params.productType,
    JvsSessionId: params.jvsSessionId,
  };

  if (params.clientId) businessParams['ClientId'] = params.clientId;
  if (params.sessionToken) businessParams['SessionToken'] = params.sessionToken;

  // JvsMsgs 对象数组 flat 序列化
  appendObjectListParam(
    businessParams,
    'JvsMsgs',
    params.jvsMsgs.map((m) => ({ msgId: m.msgId, msgTime: m.msgTime })),
    { msgId: 'MsgId', msgTime: 'MsgTime' },
  );

  const response = await client.doAnonymousRPC(
    context,
    'DescribeJvsFileSyncStates',
    WYDRIVE_API_VERSION,
    businessParams,
  );

  // 响应格式兼容：服务端可能返回 {MsgFileSyncStates: [...]} 或 {Data: [...]} 或 {JvsMsgSyncStates: [...]}
  const dataField = response.Data ?? response.data;
  let rawStates: Array<Record<string, unknown>>;

  if (Array.isArray(dataField)) {
    rawStates = dataField as Array<Record<string, unknown>>;
  } else {
    // 优先从顶层字段取，兼容 MsgFileSyncStates / JvsMsgSyncStates
    const topLevelStates = response.MsgFileSyncStates ?? response.JvsMsgSyncStates ?? response.jvsMsgSyncStates;
    if (Array.isArray(topLevelStates)) {
      rawStates = topLevelStates as Array<Record<string, unknown>>;
    } else {
      const payload = getDataPayload(response);
      rawStates = (getField(payload, 'MsgFileSyncStates', 'msgFileSyncStates')
        ?? getField(payload, 'JvsMsgSyncStates', 'jvsMsgSyncStates')
        ?? []) as Array<Record<string, unknown>>;
    }
  }

  const jvsMsgSyncStates: JvsMsgSyncState[] = rawStates.map((s) => ({
    jvsMsgId: (getField(s, 'JvsMsgId', 'jvsMsgId') || getField(s, 'MsgId', 'msgId') || '') as string,
    fileId: (getField(s, 'FileId', 'fileId') ?? '') as string,
    fileName: (getField(s, 'FileName', 'fileName') ?? '') as string,
    syncState: (getField(s, 'SyncState', 'syncState') ?? '') as JvsFileSyncStateEnum,
    supportPreview: getField(s, 'SupportPreview', 'supportPreview') === true || getField(s, 'SupportPreview', 'supportPreview') === 'true',
  }));

  return {
    requestId: (response.RequestId ?? response.requestId ?? '') as string,
    jvsMsgSyncStates,
  };
}
