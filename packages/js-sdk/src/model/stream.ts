/**
 * 流化会话模型
 * 用于无影 WebSDK 流化能力
 */

/**
 * ASP 流化会话状态
 */
export enum AspStreamStatus {
  Creating = 'creating',           // 创建中
  Connecting = 'connecting',       // 连接中
  Connected = 'connected',         // 已连接
  Disconnected = 'disconnected',   // 已断开
  Error = 'error',                 // 错误
}

/**
 * ASP 流化类型
 */
export enum AspStreamType {
  Desktop = 'desktop',             // 云电脑桌面
  Application = 'application',     // 云应用
}

/**
 * ASP 流化会话信息
 */
export interface AspStreamSession {
  id: string;                      // 会话 ID
  streamType: AspStreamType;       // 流化类型
  status: AspStreamStatus;         // 会话状态
  resourceId: string;              // 云资源 ID（桌面ID或应用ID）
  endUserId: string;               // 用户 ID
  regionId?: string;               // 区域 ID
  startTime?: Date;                // 开始时间
  endTime?: Date;                  // 结束时间
  errorMessage?: string;           // 错误信息
}

/**
 * 创建 ASP 流化会话参数
 */
export interface CreateAspStreamParams {
  streamType: AspStreamType;       // 流化类型
  resourceId: string;              // 云资源 ID
  regionId?: string;               // 区域 ID
  clientToken?: string;            // 客户端令牌（幂等性）
}

/**
 * ASP 流化事件类型
 */
export enum AspStreamEventType {
  OnTicketReady = 'onTicketReady',       // 票据准备就绪
  OnConnected = 'onConnected',           // 连接成功
  OnDisconnected = 'onDisconnected',     // 连接断开
  OnError = 'onError',                   // 发生错误
  OnStatusChanged = 'onStatusChanged',   // 状态变化
}

/**
 * ASP 流化事件数据
 */
export interface AspStreamEventData {
  type: AspStreamEventType;
  data: Record<string, unknown>;
  timestamp: Date;
}

/**
 * ASP 流化事件回调
 */
export type AspStreamEventCallback = (event: AspStreamEventData) => void;

/**
 * 事件取消订阅句柄
 */
export interface EventHandle {
  unsubscribe(): void;
}

/**
 * 画质模式
 */
export type GraphicMode = 'fluent' | 'high' | 'auto';

/**
 * 网络诊断参数
 */
export interface PingDiagnosisParams {
  timeout?: number;
  callback?: (resourceId: string, response: any) => void;
}

/**
 * UI 配置参数
 */
export interface AspUiConfig {
  toolbar?: {
    visible?: boolean;
  };
  rotateDegree?: number;
  [key: string]: any;
}

/**
 * WuyingWebSDK Session 事件类型
 * 对应 Session.addHandle 的 name 参数
 */
export enum AspSessionEventType {
  /** 连接票据信息 */
  GetConnectionTicketInfo = 'getConnectionTicketInfo',
  /** 连接成功 */
  OnConnected = 'onConnected',
  /** 连接断开 */
  OnDisConnected = 'onDisConnected',
  /** 运行时消息 */
  OnRuntimeMsg = 'onRuntimeMsg',
  /** 文件传输进度 */
  ProgressEvent = 'progressEvent',
}

/**
 * 文件传输信息回调事件名
 */
export type FileTransformEventName = 'fileErrorEvent' | 'fileTransferAvailable' | 'transformFileList';

/**
 * 鼠标模式类型
 */
export type MouseModeType = string;
