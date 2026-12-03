/**
 * Stream Routes
 * 流化路由层
 * 
 * 处理流化相关的 API 路由，包括：
 * - 权限检查
 * - 启动流化（浏览器环境）
 * - 停止流化
 */

import { Container } from '../interfaces/interfaces';
import { Logger } from '../../config/config';
import { AuthChecker, type Capability } from './auth-checker';
import { ExecutionContext } from '../../model/credential';
import { 
  AspStreamSession, 
  AspStreamStatus,
  AspStreamType,
  AspStreamEventCallback,
  GraphicMode,
  PingDiagnosisParams,
  AspUiConfig,
  MouseModeType,
} from '../../model/stream';
import { operationId } from '../trace/trace';

/**
 * 打开方式
 */
export type StreamOpenType = 'inline' | 'newTab';

/**
 * 启动流化请求参数
 */
export interface StartStreamRouteRequest {
  containerElementId?: string;
  resourceId: string;
  streamType?: AspStreamType;
  regionId?: string;
  openType?: StreamOpenType;
  containerUrl?: string;
  width?: string;
  height?: string;
}

/**
 * StreamRoutes 处理流化相关的 API 路由
 */
export class StreamRoutes {
  private container: Container;
  private logger: Logger;
  private currentSession: AspStreamSession | null = null;
  private eventCallbacks: Map<string, AspStreamEventCallback> = new Map();

  constructor(container: Container, logger: Logger) {
    this.container = container;
    this.logger = logger;
  }

  /**
   * 启动流化会话（仅浏览器环境）
   * 
   * 流程：
   * 1. 权限检查
   * 2. 等待认证完成
   * 3. 获取 LoginToken 和 SessionID
   * 4. 使用 WebSdkClient 创建并启动流化
   */
  async startAspStream(
    context: ExecutionContext,
    req: StartStreamRouteRequest
  ): Promise<void> {
    if (context.signal?.aborted) throw new Error('wuying: ASP start cancelled');
    // 1. 权限检查
    AuthChecker.check('StartAspStream', this.container.credential().type());

    // 2. 检查是否在浏览器环境
    if (typeof window === 'undefined') {
      throw new Error(
        'wuying: startAspStream is only supported in browser environment. ' +
        'This method cannot be used in Node.js.'
      );
    }

    // 3. 检查打开方式和容器元素
    const openType = req.openType || 'inline';
    let containerElement: HTMLElement | undefined;
    
    if (openType === 'inline') {
      if (!req.containerElementId) {
        throw new Error('wuying: containerElementId is required for inline mode');
      }
      containerElement = document.getElementById(req.containerElementId) || undefined;
      if (!containerElement) {
        throw new Error(`wuying: container element '${req.containerElementId}' not found`);
      }
    }

    // 4. 等待认证完成
    const credential = this.container.credential();
    if (credential.waitForReady) {
      await credential.waitForReady(context);
    }
    if (context.signal?.aborted) throw new Error('wuying: ASP start cancelled');

    // 5. 获取 LoginToken、SessionID 和 EndUserId
    const loginToken = credential.getLoginToken?.();
    const sessionId = credential.getSessionId?.();
    const endUserId = credential.getEndUserId?.();

    if (!loginToken || !sessionId) {
      throw new Error('wuying: credential not ready, cannot start stream');
    }

    // 6. 创建本地会话对象
    const streamType = req.streamType || AspStreamType.Desktop;
    const regionId = req.regionId || 'cn-shanghai';
    this.currentSession = {
      id: sessionId,
      streamType,
      status: AspStreamStatus.Connecting,
      resourceId: req.resourceId,
      endUserId: endUserId || '',
      regionId,
      startTime: new Date(),
    };

    // 7. 使用容器中的 WebSdkClient 单例创建并启动流化
    const websdkClient = this.container.webSdkClient();

    // 根据流化类型确定 WebSDK 的类型
    const webSdkStreamType = streamType === AspStreamType.Desktop ? 'desktop' : 'appstream';

    await websdkClient.createSession(webSdkStreamType, {
      sessionId,
      loginToken,
      resourceId: req.resourceId,
      regionId,
      containerElement,
      openType,
      containerUrl: req.containerUrl,
      width: req.width || '100%',
      height: req.height || '100%',
      endUserId,
    });
    if (context.signal?.aborted) {
      websdkClient.stop();
      this.currentSession.status = AspStreamStatus.Disconnected;
      throw new Error('wuying: ASP start cancelled');
    }

    // 8. 注册事件（桥接到 StreamRoutes 的事件系统）
    websdkClient.registerStandardEvents({
      onConnected: (data) => this.handleWebSdkConnected(data),
      onDisconnected: (data) => this.handleWebSdkDisconnected(data),
      onError: (data) => this.handleWebSdkError(data),
      onTicketReady: (data) => this.handleWebSdkTicketReady(data),
    });

    websdkClient.start();

    this.logger.info('ASP stream started', { 
      sessionId, 
      streamType,
      openType 
    });
  }

  /**
   * 停止流化会话
   */
  async stopAspStream(): Promise<void> {
    // 使用容器中的 WebSdkClient 单例停止
    const websdkClient = this.container.webSdkClient();
    websdkClient.stop();

    // 更新会话状态
    if (this.currentSession) {
      this.currentSession.status = AspStreamStatus.Disconnected;
      this.currentSession.endTime = new Date();
    }

    // 清理事件监听
    this.eventCallbacks.clear();

    this.logger.info('ASP stream stopped');
  }

  /**
   * 获取当前会话信息
   */
  getSession(): AspStreamSession | null {
    return this.currentSession;
  }

  /**
   * 订阅事件
   */
  onEvent(callback: AspStreamEventCallback): () => void {
    const callbackId = `cb_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    this.eventCallbacks.set(callbackId, callback);

    return () => {
      this.eventCallbacks.delete(callbackId);
    };
  }

  /**
   * 处理 WebSDK 连接成功事件
   */
  private handleWebSdkConnected(data: any): void {
    if (this.currentSession) {
      this.currentSession.status = AspStreamStatus.Connected;
      this.currentSession.startTime = new Date();
    }
    this.emitEvent({
      type: 'onConnected' as any,
      data,
      timestamp: new Date(),
    });
  }

  /**
   * 处理 WebSDK 票据就绪事件
   */
  private handleWebSdkTicketReady(data: any): void {
    this.emitEvent({
      type: 'onTicketReady' as any,
      data,
      timestamp: new Date(),
    });
  }

  /**
   * 处理 WebSDK 连接断开事件
   */
  private handleWebSdkDisconnected(data: any): void {
    if (this.currentSession) {
      this.currentSession.status = AspStreamStatus.Disconnected;
      this.currentSession.endTime = new Date();
    }
    this.emitEvent({
      type: 'onDisconnected' as any,
      data,
      timestamp: new Date(),
    });
  }

  /**
   * 处理 WebSDK 错误事件
   */
  private handleWebSdkError(data: any): void {
    if (this.currentSession) {
      this.currentSession.status = AspStreamStatus.Error;
      this.currentSession.errorMessage = data.message || 'Unknown error';
    }
    this.emitEvent({
      type: 'onError' as any,
      data,
      timestamp: new Date(),
    });
  }

  /**
   * 发射事件到所有订阅者
   */
  private emitEvent(event: any): void {
    this.eventCallbacks.forEach(callback => {
      try {
        callback(event);
      } catch (error) {
        this.logger.error('wuying: event callback error', error);
      }
    });
  }

  // ==================== 功能管理方法 ====================

  /**
   * 获取 WebSdkClient 实例
   */
  private getWebSdkClient() {
    const webSdkClient = this.container.webSdkClient();
    if (!webSdkClient) {
      throw new Error('ASP stream not started');
    }
    return webSdkClient;
  }

  // ============ 输入控制 ============

  enableInput(enabled: boolean): void {
    this.getWebSdkClient().enableInput(enabled);
  }

  enableKeyBoard(enabled: boolean): void {
    this.getWebSdkClient().enableKeyBoard(enabled);
  }

  setInputEnabled(enabled: boolean): void {
    this.getWebSdkClient().setInputEnabled(enabled);
  }

  setTouchEnabled(enabled: boolean): void {
    this.getWebSdkClient().setTouchEnabled(enabled);
  }

  openSoftKeyboard(open: boolean): void {
    this.getWebSdkClient().openSoftKeyboard(open);
  }

  // ============ 音视频与剪贴板 ============

  setMicrophoneEnabled(enabled: boolean): void {
    this.getWebSdkClient().setMicrophoneEnabled(enabled);
  }

  setClipboardEnabled(enabled: boolean): void {
    this.getWebSdkClient().setClipboardEnabled(enabled);
  }

  // ============ 显示控制 ============

  setResolution(width: number, height: number, degree?: number): void {
    this.getWebSdkClient().setResolution(width, height, degree);
  }

  setMonitorsConfig(scale: number): void {
    this.getWebSdkClient().setMonitorsConfig(scale);
  }

  setGraphicConfig(mode: GraphicMode): void {
    this.getWebSdkClient().setGraphicConfig(mode);
  }

  setMouseMode(mode: MouseModeType): void {
    this.getWebSdkClient().setMouseMode(mode);
  }

  // ============ 文件传输 ============

  uploadFileAction(files: File[], showDialog?: boolean): void {
    this.getWebSdkClient().uploadFileAction(files, showDialog);
  }

  downloadFileAction(showDialog?: boolean): void {
    this.getWebSdkClient().downloadFileAction(showDialog);
  }

  getFileTransformInfo(callback: (eventName: string, data: any) => void): void {
    this.getWebSdkClient().getFileTransformInfo(callback);
  }

  // ============ 截图与诊断 ============

  getScreenshot(callback: (blob: Blob) => any, immediate?: boolean): void {
    this.getWebSdkClient().getScreenshot(callback, immediate);
  }

  startPingDiagnosis(params: PingDiagnosisParams): void {
    this.getWebSdkClient().startPingDiagnosis(params);
  }

  getDesktopIdleTime(callback: (time: number) => any): void {
    this.getWebSdkClient().getDesktopIdleTime(callback);
  }

  // ============ 通信 ============

  sendRuntimeMsg(msg: string, appId: string): void {
    this.getWebSdkClient().sendRuntimeMsg(msg, appId);
  }

  setUiParams(param: AspUiConfig): void {
    this.getWebSdkClient().setUiParams(param);
  }

  customASPAction(action: string, data: any[]): void {
    this.getWebSdkClient().customASPAction(action, data);
  }

  refreshConnect(userInfo: any): void {
    this.getWebSdkClient().refreshConnect(userInfo);
  }

  // ============ 其他功能 ============

  enableDataIsland(enable: boolean): void {
    this.getWebSdkClient().enableDataIsland(enable);
  }

  setLocalConfig(action: string, enable: boolean, delay: number): void {
    this.getWebSdkClient().setLocalConfig(action, enable, delay);
  }

  setClipboardModule(action: string, data: any, extra?: any): void {
    this.getWebSdkClient().setClipboardModule(action, data, extra);
  }

  setDpi(dpi: number): void {
    this.getWebSdkClient().setDpi(dpi);
  }

  stopConnection(): void {
    this.getWebSdkClient().stopConnection();
  }

  // ============ 事件订阅方法 ============

  addHandle(name: string, callback: Function): void {
    this.getWebSdkClient().addHandle(name, callback);
  }

  addConnectionListener(actionName: string, callback: (eventName: string, data: any) => any): void {
    this.getWebSdkClient().addConnectionListener(actionName, callback);
  }

  addClipboardListener(callback: (data: any) => any): void {
    this.getWebSdkClient().addClipboardListener(callback);
  }

  addInputCallback(callback: (event: string, data: any) => any): void {
    this.getWebSdkClient().addInputCallback(callback);
  }

  // ============ 通道通信 ============

  sendLyncMessage(channel: string, message: string): void {
    this.getWebSdkClient().sendLyncMessage(channel, message);
  }

  addLyncListener(channel: string, action: string, callback: (data: any) => any): void {
    this.getWebSdkClient().addLyncListener(channel, action, callback);
  }

  sendDataChannelMessage(channel: string, message: Uint8Array): void {
    this.getWebSdkClient().sendDataChannelMessage(channel, message);
  }

  addDataChannelListener(channel: string, action: string, callback: (data: any) => any): void {
    this.getWebSdkClient().addDataChannelListener(channel, action, callback);
  }
}
