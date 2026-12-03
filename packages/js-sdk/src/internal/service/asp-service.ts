/**
 * Asp (Application Streaming Platform) Service
 * 流化业务服务层
 * 
 * 提供流化会话的业务逻辑处理，包括：
 * - 启动流化（浏览器环境）
 * - 停止流化
 * - 错误处理和重试机制
 */

import { Container } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import { 
  AspStreamSession,
  AspStreamEventCallback,
  GraphicMode,
  PingDiagnosisParams,
  AspUiConfig,
  MouseModeType,
} from '../../model/stream';
import { StartStreamRouteRequest } from '../router/stream_routes';
import { Retryer } from './retry';
import { ErrorHandler } from './error-handler';
import { Config } from '../../config/config';

/**
 * IAspService 定义 AspService 的接口
 */
export interface IAspService {
  /**
   * 启动流化会话
   */
  startAspStream(
    context: ExecutionContext,
    req: StartStreamRouteRequest
  ): Promise<void>;
  
  /**
   * 停止流化会话
   */
  stopAspStream(): Promise<void>;
  
  /**
   * 获取当前会话信息
   */
  getSession(): AspStreamSession | null;
  
  /**
   * 订阅事件
   */
  onEvent(callback: AspStreamEventCallback): () => void;
  
  /**
   * 获取底层 WebSDK Session 实例（用于高级功能调用）
   * 注意：此方法返回内部对象，谨慎使用
   */
  getWebSdkSession(): any;

  // ============ 输入控制 ============
  enableInput(enabled: boolean): void;
  enableKeyBoard(enabled: boolean): void;
  setInputEnabled(enabled: boolean): void;
  setTouchEnabled(enabled: boolean): void;
  openSoftKeyboard(open: boolean): void;

  // ============ 音视频与剪贴板 ============
  setMicrophoneEnabled(enabled: boolean): void;
  setClipboardEnabled(enabled: boolean): void;

  // ============ 显示控制 ============
  setResolution(width: number, height: number, degree?: number): void;
  setMonitorsConfig(scale: number): void;
  setGraphicConfig(mode: GraphicMode): void;
  setMouseMode(mode: MouseModeType): void;

  // ============ 文件传输 ============
  uploadFileAction(files: File[], showDialog?: boolean): void;
  downloadFileAction(showDialog?: boolean): void;
  getFileTransformInfo(callback: (eventName: string, data: any) => void): void;

  // ============ 截图与诊断 ============
  getScreenshot(callback: (blob: Blob) => any, immediate?: boolean): void;
  startPingDiagnosis(params: PingDiagnosisParams): void;
  getDesktopIdleTime(callback: (time: number) => any): void;

  // ============ 通信 ============
  sendRuntimeMsg(msg: string, appId: string): void;
  setUiParams(param: AspUiConfig): void;
  customASPAction(action: string, data: any[]): void;
  refreshConnect(userInfo: any): void;

  // ============ 其他功能 ============
  enableDataIsland(enable: boolean): void;
  setLocalConfig(action: string, enable: boolean, delay: number): void;
  setClipboardModule(action: string, data: any, extra?: any): void;
  setDpi(dpi: number): void;
  stopConnection(): void;

  // ============ 事件订阅 ============
  addHandle(name: string, callback: Function): void;
  addConnectionListener(actionName: string, callback: (eventName: string, data: any) => any): void;
  addClipboardListener(callback: (data: any) => any): void;
  addInputCallback(callback: (event: string, data: any) => any): void;

  // ============ 通道通信 ============
  sendLyncMessage(channel: string, message: string): void;
  addLyncListener(channel: string, action: string, callback: (data: any) => any): void;
  sendDataChannelMessage(channel: string, message: Uint8Array): void;
  addDataChannelListener(channel: string, action: string, callback: (data: any) => any): void;
}

/**
 * AspService 实现流化业务逻辑
 * 
 * 职责：
 * - 调用 Router 层执行具体操作
 * - 应用重试机制
 * - 错误分类和处理
 */
export class AspService implements IAspService {
  private container: Container;
  private retryer: Retryer;
  private config: Config;

  constructor(container: Container) {
    this.container = container;
    this.config = container.config();
    this.retryer = new Retryer({
      maxRetries: this.config.maxRetries(),
      baseDelay: this.config.retryBaseDelay(),
      maxDelay: this.config.retryMaxDelay(),
    });
  }

  /**
   * 启动流化会话
   * 
   * 带重试和错误处理的启动流程
   */
  async startAspStream(
    context: ExecutionContext,
    req: StartStreamRouteRequest
  ): Promise<void> {
    return this.retryer.do(async () => {
      try {
        return await this.container.streamRoutes().startAspStream(context, req);
      } catch (error) {
        throw ErrorHandler.classify(error, 'startAspStream');
      }
    });
  }

  /**
   * 停止流化会话
   */
  async stopAspStream(): Promise<void> {
    try {
      return await this.container.streamRoutes().stopAspStream();
    } catch (error) {
      throw ErrorHandler.classify(error, 'stopAspStream');
    }
  }

  /**
   * 获取当前会话信息
   */
  getSession(): AspStreamSession | null {
    return this.container.streamRoutes().getSession();
  }

  /**
   * 订阅事件
   */
  onEvent(callback: AspStreamEventCallback): () => void {
    return this.container.streamRoutes().onEvent(callback);
  }

  /**
   * 获取底层 WebSDK Client 实例（用于高级功能调用）
   * 注意：此方法返回内部对象，谨慎使用
   */
  getWebSdkSession(): any {
    return this.container.webSdkClient();
  }

  // ============ 输入控制 ============

  enableInput(enabled: boolean): void {
    this.container.streamRoutes().enableInput(enabled);
  }

  enableKeyBoard(enabled: boolean): void {
    this.container.streamRoutes().enableKeyBoard(enabled);
  }

  setInputEnabled(enabled: boolean): void {
    this.container.streamRoutes().setInputEnabled(enabled);
  }

  setTouchEnabled(enabled: boolean): void {
    this.container.streamRoutes().setTouchEnabled(enabled);
  }

  openSoftKeyboard(open: boolean): void {
    this.container.streamRoutes().openSoftKeyboard(open);
  }

  // ============ 音视频与剪贴板 ============

  setMicrophoneEnabled(enabled: boolean): void {
    this.container.streamRoutes().setMicrophoneEnabled(enabled);
  }

  setClipboardEnabled(enabled: boolean): void {
    this.container.streamRoutes().setClipboardEnabled(enabled);
  }

  // ============ 显示控制 ============

  setResolution(width: number, height: number, degree?: number): void {
    this.container.streamRoutes().setResolution(width, height, degree);
  }

  setMonitorsConfig(scale: number): void {
    this.container.streamRoutes().setMonitorsConfig(scale);
  }

  setGraphicConfig(mode: GraphicMode): void {
    this.container.streamRoutes().setGraphicConfig(mode);
  }

  setMouseMode(mode: MouseModeType): void {
    this.container.streamRoutes().setMouseMode(mode);
  }

  // ============ 文件传输 ============

  uploadFileAction(files: File[], showDialog?: boolean): void {
    this.container.streamRoutes().uploadFileAction(files, showDialog);
  }

  downloadFileAction(showDialog?: boolean): void {
    this.container.streamRoutes().downloadFileAction(showDialog);
  }

  getFileTransformInfo(callback: (eventName: string, data: any) => void): void {
    this.container.streamRoutes().getFileTransformInfo(callback);
  }

  // ============ 截图与诊断 ============

  getScreenshot(callback: (blob: Blob) => any, immediate?: boolean): void {
    this.container.streamRoutes().getScreenshot(callback, immediate);
  }

  startPingDiagnosis(params: PingDiagnosisParams): void {
    this.container.streamRoutes().startPingDiagnosis(params);
  }

  getDesktopIdleTime(callback: (time: number) => any): void {
    this.container.streamRoutes().getDesktopIdleTime(callback);
  }

  // ============ 通信 ============

  sendRuntimeMsg(msg: string, appId: string): void {
    this.container.streamRoutes().sendRuntimeMsg(msg, appId);
  }

  setUiParams(param: AspUiConfig): void {
    this.container.streamRoutes().setUiParams(param);
  }

  customASPAction(action: string, data: any[]): void {
    this.container.streamRoutes().customASPAction(action, data);
  }

  refreshConnect(userInfo: any): void {
    this.container.streamRoutes().refreshConnect(userInfo);
  }

  // ============ 其他功能 ============

  enableDataIsland(enable: boolean): void {
    this.container.streamRoutes().enableDataIsland(enable);
  }

  setLocalConfig(action: string, enable: boolean, delay: number): void {
    this.container.streamRoutes().setLocalConfig(action, enable, delay);
  }

  setClipboardModule(action: string, data: any, extra?: any): void {
    this.container.streamRoutes().setClipboardModule(action, data, extra);
  }

  setDpi(dpi: number): void {
    this.container.streamRoutes().setDpi(dpi);
  }

  stopConnection(): void {
    this.container.streamRoutes().stopConnection();
  }

  // ============ 事件订阅 ============

  addHandle(name: string, callback: Function): void {
    this.container.streamRoutes().addHandle(name, callback);
  }

  addConnectionListener(actionName: string, callback: (eventName: string, data: any) => any): void {
    this.container.streamRoutes().addConnectionListener(actionName, callback);
  }

  addClipboardListener(callback: (data: any) => any): void {
    this.container.streamRoutes().addClipboardListener(callback);
  }

  addInputCallback(callback: (event: string, data: any) => any): void {
    this.container.streamRoutes().addInputCallback(callback);
  }

  // ============ 通道通信 ============

  sendLyncMessage(channel: string, message: string): void {
    this.container.streamRoutes().sendLyncMessage(channel, message);
  }

  addLyncListener(channel: string, action: string, callback: (data: any) => any): void {
    this.container.streamRoutes().addLyncListener(channel, action, callback);
  }

  sendDataChannelMessage(channel: string, message: Uint8Array): void {
    this.container.streamRoutes().sendDataChannelMessage(channel, message);
  }

  addDataChannelListener(channel: string, action: string, callback: (data: any) => any): void {
    this.container.streamRoutes().addDataChannelListener(channel, action, callback);
  }
}
