/**
 * 知识库模型定义
 * 对应 POP 接口: ecd::2020-10-02（skillMgmtClient）
 */

/** 知识库文件同步状态枚举 */
export type KnowledgeFileSyncStatus =
  | 'INIT'           // 上传任务已初始化，等待上传完成
  | 'PENDING'        // 待导入百炼
  | 'UPLOADED'       // 已导入百炼，解析中
  | 'PARSED'         // 解析完成，待向量化
  | 'INDEXING'       // 向量化中
  | 'COMPLETED'      // 向量化完成
  | 'PARSE_FAILED'   // 解析失败
  | 'INDEX_FAILED'   // 向量化失败
  | 'FAILED';        // 失败

/** 知识库空间 */
export interface KnowledgeSpace {
  /** 空间 ID */
  spaceId: string;
  /** 空间名称 */
  spaceName: string;
  /** 地域 ID */
  regionId: string;
  /** 关联 WyDrive ID */
  wyDriveId: string;
}

/** 知识库文件 */
export interface KnowledgeFile {
  /** 主键 ID */
  id: number;
  /** 文件 ID */
  fileId: string;
  /** 文件名 */
  fileName: string;
  /** 文件大小 (bytes) */
  fileSize: number;
  /** 文件类型 */
  fileType: string;
  /** 文件图标 URL */
  fileIconUrl: string;
  /** 文件 MD5 */
  fileMd5: string;
  /** 分类 ID */
  categoryId: string;
  /** 文件状态 */
  status: KnowledgeFileSyncStatus;
  /** 失败原因 */
  failReason?: string;
  /** 百炼文件 ID */
  bailianFileId?: string;
  /** 创建时间 */
  gmtCreated: string;
  /** 修改时间 */
  gmtModified: string;
  /** 完成时间（状态为 COMPLETED 时有值） */
  gmtCompleted?: string;
}

/** 下载任务 */
export interface DownloadTask {
  /** 任务 ID */
  taskId: string;
  /** 文件名 */
  fileName?: string;
  /** 文件路径 */
  filePath?: string;
}

/** 下载任务结果（包含下载 URL） */
export interface DownloadTaskResult {
  /** 任务 ID */
  taskId: string;
  /** 下载 URL */
  url: string;
}

// ============================================================================
// 请求类型
// ============================================================================

/** ListAgentKnowledgeSpaces 请求参数 */
export interface ListAgentKnowledgeSpacesRequest {
  /** Agent 实例 ID（必填），使用 agent.runtimeId || agent.id（JVS 运行实例 ID） */
  agentId: string;
  /** 业务资源类型。新版 AgentManager 要求显式提供，不从桌面内 Agent 推导。 */
  agentType?: string;
}

/** ListKnowledgeFiles 请求参数 */
export interface ListKnowledgeFilesRequest {
  /** 知识库空间 ID（必填） */
  knowledgeSpaceId: string;
  /** 分类 ID */
  categoryId?: string;
  /** 文件名过滤 */
  fileNameFilter?: string;
}

/** 下载文件引用（用于 InitKnowledgeFileDownloadTasks） */
export interface DownloadFileRef {
  /** 文件 ID（必填） */
  fileId: string;
  /** 文件名 */
  fileName?: string;
  /** 文件路径 */
  filePath?: string;
}

/** InitKnowledgeFileDownloadTasks 请求参数 */
export interface InitKnowledgeFileDownloadTasksRequest {
  /** 知识库空间 ID（必填） */
  knowledgeSpaceId: string;
  /** 要下载的文件列表（必填） */
  files: DownloadFileRef[];
  /** 幂等 UUID */
  uuid?: string;
}

/** StartKnowledgeFileDownloadTasks 请求参数 */
export interface StartKnowledgeFileDownloadTasksRequest {
  /** 知识库空间 ID（必填） */
  knowledgeSpaceId: string;
  /** 任务 ID 列表（必填） */
  taskIds: string[];
  /** 幂等 UUID */
  uuid?: string;
}

/** DownloadKnowledgeFiles 请求参数（一站式下载，内部自动串联 Init + Start） */
export interface DownloadKnowledgeFilesRequest {
  /** 知识库空间 ID（必填） */
  knowledgeSpaceId: string;
  /** 要下载的文件列表（必填） */
  files: DownloadFileRef[];
  /** 幂等 UUID（可选，不传则自动生成） */
  uuid?: string;
}

/** DownloadKnowledgeFiles 响应（单个文件下载结果） */
export interface DownloadKnowledgeFileResult {
  /** 任务 ID */
  taskId: string;
  /** 文件 ID（对应入参 fileId） */
  fileId: string;
  /** 文件名 */
  fileName: string;
  /** 下载 URL */
  url: string;
}

// ============================================================================
// 响应类型
// ============================================================================

/** ListKnowledgeFiles 响应 */
export interface ListKnowledgeFilesResponse {
  /** 文件列表 */
  files: KnowledgeFile[];
  /** 总数 */
  totalCount: number;
  /** 当前页码 */
  pageNumber: number;
  /** 每页大小 */
  pageSize: number;
}
