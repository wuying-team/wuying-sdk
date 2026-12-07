/**
 * WyDrive 文件空间模型定义
 * 对应 POP 接口: ecd::2020-10-02 / ecd::2025-07-30 相关
 */

/** WyDrive 文件空间信息 */
export interface WyDrive {
  /** WyDrive ID */
  wyDriveId: string;
  /** 创建时间 */
  createdTime: string;
  /** 地域 ID */
  regionId: string;
  /** 空间名称 */
  name: string;
  /** 所有者 ID */
  ownerId: string;
  /** 总容量 (bytes) */
  totalSize: number;
  /** 已用容量 (bytes) */
  usedSize: number;
  /** 空间状态 */
  status: string;
  /** 关联 Bot ID */
  botId: string;
  /** Bot 图标 URL */
  botIcon: string;
  /** 是否可删除 */
  deletable: boolean;
  /** 是否启用自动同步 */
  enableAutoSync: boolean;
}

/** WyDrive 文件信息 */
export interface WyDriveFile {
  /** 文件 ID */
  fileId: string;
  /** 文件名 */
  fileName: string;
  /** 文件路径 */
  path: string;
  /** 文件类型 (folder/file) */
  fileType: string;
  /** 文件大小 (bytes) */
  size: number;
  /** 文件状态 */
  status: string;
  /** 文件格式图标 URL */
  fileFormatIconUrl: string;
  /** 创建时间 */
  gmtCreate: string;
  /** 修改时间 */
  gmtModified: string;
  /** ETag */
  eTag: string;
  /** 父文件夹 ID */
  parentFileId: string;
  /** 父文件夹名 */
  parentFileName: string;
  /** 是否支持预览 */
  supportPreview: boolean;
  /** 创建者 */
  creator: string;
  /** 文件标签列表 */
  tags: FileTag[];
}

/** 文件标签 */
export interface FileTag {
  /** 标签值 */
  value: string;
  /** 标签描述 */
  desc: string;
  /** 标签样式 */
  style: string;
  /** 标签类型 */
  type: string;
}

/** 下载 URL 信息 */
export interface DownloadUrlInfo {
  /** 下载 URL（有时效性，过期后需重新获取） */
  url: string;
  /** 过期时间（ISO 8601 格式，如 "2026-07-09T12:00:00Z"） */
  expireTime: string;
  /** 文件名 */
  fileName: string;
  /** 文件大小 (bytes) */
  size: number;
}

/** JVS 文件同步状态枚举 */
/** 文件同步状态枚举：synced=已同步到文件空间 / syncing=同步中 / auto=自动同步 / manual=需手动存储 */
export type JvsFileSyncStateEnum = 'synced' | 'syncing' | 'auto' | 'manual';

/** JVS 消息文件同步状态 */
export interface JvsMsgSyncState {
  /** JVS 消息 ID（对应聊天消息的 message.id） */
  jvsMsgId: string;
  /** 关联文件 ID（文件空间中的文件标识） */
  fileId: string;
  /** 文件名 */
  fileName: string;
  /** 同步状态：synced=已存储 / manual=需手动存储 / syncing=同步中 / auto=自动同步 */
  syncState: JvsFileSyncStateEnum;
  /** 是否支持在线预览 */
  supportPreview: boolean;
}

// ============================================================================
// 请求类型
// ============================================================================

/** DescribeWyDrives 请求参数 */
export interface DescribeWyDrivesRequest {
  /** 产品类型，固定传 "AIAgentProducts" */
  productType?: string;
  /** Bot ID */
  botId?: string;
}

/** DescribeWyDriveFiles 请求参数 */
export interface DescribeWyDriveFilesRequest {
  /** 地域 ID（必填） */
  regionId: string;
  /** WyDrive ID */
  wyDriveId?: string;
  /** 父文件夹 ID */
  parentFolderId?: string;
  /** 父文件夹路径 */
  parentFolderPath?: string;
  /** 文件名过滤 */
  fileNameFilter?: string;
  /** 排序方式（如 CreateTimeDesc / CreateTimeAsc / NameAsc / NameDesc） */
  orderType?: string;
  /** 产品类型，固定传 "AIAgentProducts" */
  productType?: string;
  /** JVS 会话 ID，从 session.groupId 获取 */
  jvsSessionId?: string;
}

/** DeleteWyDriveFile 请求参数 */
export interface DeleteWyDriveFileRequest {
  /** 地域 ID（必填） */
  regionId: string;
  /** 文件 ID */
  fileId?: string;
  /** 文件路径 */
  filePath?: string;
  /** WyDrive ID */
  wyDriveId?: string;
  /** 文件名 */
  fileName?: string;
  /** ETag */
  eTag?: string;
  /** 是否为同步盘（与知识库关联的自动同步空间） */
  isSyncDisk?: boolean;
  /** 产品类型，固定传 "AIAgentProducts"（必须传，否则后端 500） */
  productType?: string;
  /** 父文件夹路径 */
  parentFolderPath?: string;
}

/** GetDownloadUrl 请求参数 */
export interface GetDownloadUrlRequest {
  /** 地域 ID（必填） */
  regionId: string;
  /** 文件 ID */
  fileId?: string;
  /** 文件路径 */
  filePath?: string;
  /** WyDrive ID */
  wyDriveId?: string;
  /** 端点类型（一般不用传，后端自动选择） */
  endpointType?: string;
  /** 产品类型，固定传 "AIAgentProducts"（必须传，否则后端 500） */
  productType?: string;
}

/** AddJvsFileByOssUrl 请求参数 */
export interface AddJvsFileByOssUrlRequest {
  /** 地域 ID（必填） */
  regionId: string;
  /** OSS 文件 URL（必填），格式：https://bucket.oss-cn-xxx.aliyuncs.com/path/file */
  ossUrl: string;
  /** 文件名（可选，不传则从 URL 路径提取） */
  fileName?: string;
  /** JVS Bot ID，从 Agent.id 获取 */
  jvsBotId?: string;
  /** JVS Session ID，从 session.groupId 获取 */
  jvsSessionId?: string;
  /** JVS 消息 ID（关联聊天消息，从 message.id 获取） */
  jvsMsgId?: string;
  /** 产品类型，固定传 "AIAgentProducts" */
  productType?: string;
}

/** JVS 消息引用（用于 DescribeJvsFileSyncStates） */
export interface JvsMsg {
  /** 消息 ID */
  msgId: string;
  /** 消息时间 */
  msgTime: string;
}

/** DescribeJvsFileSyncStates 请求参数 */
export interface DescribeJvsFileSyncStatesRequest {
  /** 地域 ID（必填），如 "cn-shanghai" */
  regionId: string;
  /** WyDrive ID（必填），从 describeWyDrives() 返回获取 */
  wyDriveId: string;
  /** 产品类型（必填），固定传 "AIAgentProducts" */
  productType: string;
  /** JVS Session ID（必填），从 session.groupId 获取 */
  jvsSessionId: string;
  /** JVS 消息列表（必填），包含要查询同步状态的消息 ID 和时间 */
  jvsMsgs: JvsMsg[];
}

// ============================================================================
// 响应类型
// ============================================================================

/** DescribeWyDrives 响应 */
export interface DescribeWyDrivesResponse {
  /** WyDrive 列表 */
  drives: WyDrive[];
  /** 总容量 (bytes) */
  totalSize: number;
  /** 已用容量 (bytes) */
  usedSize: number;
  /** 容量是否不足 */
  capacityNotEnough: boolean;
}

/** DescribeWyDriveFiles 响应 */
export interface DescribeWyDriveFilesResponse {
  /** 文件列表 */
  files: WyDriveFile[];
  /** 文件总数 */
  totalCount: number;
}
