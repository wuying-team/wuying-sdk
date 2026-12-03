/**
 * wuyingWebSdk 客户端封装
 * 
 * 负责：
 * 1. WebSDK 环境检测
 * 2. Session 创建和生命周期管理
 * 3. 事件桥接（将 WebSDK 事件转换为统一格式）
 * 4. DOM 容器管理（inline 模式动态创建 iframe，newTab 模式使用 Blob URL）
 * 
 * 该模块对用户隐藏，由 AspManager 内部使用
 */

import { CONTAINER_HTML } from './container-template';
import { loadWuyingWebSDK, isWuyingWebSDKLoaded } from './sdk-loader';
import { Logger } from '../../../config/config';

/**
 * 打开方式
 */
export type WebSdkOpenType = 'inline' | 'newTab';

export interface WebSdkClientOptions {
  /** DOM 容器元素（仅 inline 模式） */
  containerElement?: HTMLElement;
  /** 云资源 ID（桌面ID或应用ID） */
  resourceId: string;
  /** 区域 ID，默认 'cn-shanghai' */
  regionId?: string;
  /** iframe 元素 ID，默认 'sessionIframe'（仅 inline 模式） */
  iframeId?: string;
  /** 桌面名称（仅 desktop 类型） */
  desktopName?: string;
  /** 打开方式，默认 'inline' */
  openType?: WebSdkOpenType;
  /** 自定义 container.html 的 URL（可选，不提供则使用 SDK 内置模板） */
  containerUrl?: string;
  /** newTab 模式的空白页面 URL（可选）
   * - 如果提供，SDK 会将内置的 container HTML 注入到这个页面中
   * - 如果不提供，将使用阿里云在线 container（resourceType: 'online'）
   * - 页面应该是一个简单的空白 HTML，SDK 会自动注入 WebSDK 所需的 container 内容
   */
  newTabBlankPageUrl?: string;
  /** 宽度，默认 '100%'（仅 inline 模式） */
  width?: string;
  /** 高度，默认 '100%'（仅 inline 模式） */
  height?: string;
  /** 终端用户 ID */
  endUserId?: string;
}

export interface WebSdkSessionHandle {
  unsubscribe: () => void;
}

export class WebSdkClient {
  private wuying: any = null;
  private session: any = null;
  private eventHandles: Map<string, WebSdkSessionHandle> = new Map();
  private iframe: HTMLIFrameElement | null = null;
  private blobUrl: string | null = null;
  private newTabWindow: Window | null = null;
  private logger: Logger;

  constructor(logger?: Logger) {
    // 延迟初始化，只在实际使用时检测 WebSDK
    this.logger = logger || {
      debug: (msg: string, ...args: unknown[]) => console.log(`[DEBUG] ${msg}`, ...args),
      info: (msg: string, ...args: unknown[]) => console.log(`[INFO] ${msg}`, ...args),
      warn: (msg: string, ...args: unknown[]) => console.warn(`[WARN] ${msg}`, ...args),
      error: (msg: string, ...args: unknown[]) => console.error(`[ERROR] ${msg}`, ...args),
    };
  }

  /**
   * 检测 WebSDK 是否已加载，如果未加载则自动加载内置的 WuyingWebSDK.js
   * 
   * @returns Wuying 全局对象
   * @throws 如果不在浏览器环境或 WebSDK 加载失败
   */
  private async detectWebSDK(): Promise<any> {
    if (this.wuying) {
      return this.wuying;
    }

    if (typeof window === 'undefined') {
      throw new Error(
        'wuying: WebSDK can only be used in browser environment. ' +
        'The startAspStream() method is not available in Node.js.'
      );
    }
    
    // 如果 WebSDK 还未加载，尝试加载内置的 WuyingWebSDK.js
    if (!isWuyingWebSDKLoaded()) {
      try {
        await loadWuyingWebSDK(this.logger);
      } catch (error) {
        throw new Error(
          'wuying: Failed to load WuyingWebSDK. ' +
          'Please ensure you are running in a browser environment.'
        );
      }
    }

    // WuyingWebSDK 导出为 window.Wuying.WebSDK
    const WuyingGlobal = (window as any).Wuying;
    if (!WuyingGlobal) {
      throw new Error('wuying: Wuying global object not found after loading SDK');
    }
    
    // 检查是 Wuying.WebSDK 还是 Wuying 直接就是 SDK
    if (WuyingGlobal.WebSDK && typeof WuyingGlobal.WebSDK.createSession === 'function') {
      this.wuying = WuyingGlobal.WebSDK;
    } else if (typeof WuyingGlobal.createSession === 'function') {
      this.wuying = WuyingGlobal;
    } else {
      this.logger.error('[WebSdkClient] Wuying object structure:', WuyingGlobal);
      throw new Error(
        'wuying: Invalid WuyingWebSDK structure. ' +
        'Expected Wuying.WebSDK or Wuying with createSession method.'
      );
    }
    
    this.logger.debug('[WebSdkClient] Wuying SDK detected successfully');
    this.logger.debug('[WebSdkClient] Available methods:', Object.keys(this.wuying).filter(k => typeof this.wuying[k] === 'function'));
    
    return this.wuying;
  }

  /**
   * 获取 container URL
   * 如果用户提供了自定义 URL 则使用，否则使用 Blob URL（基于内置模板）
   */
  private getContainerUrl(containerUrl?: string, sessionParam?: any): string {
    if (containerUrl) {
      return containerUrl;
    }

    // 创建包含参数的 Blob URL
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
    }

    // 如果有 sessionParam，将参数写入 HTML
    let html = CONTAINER_HTML;
    if (sessionParam) {
      const applicationItem = {
        ...sessionParam.appInfo,
        ...sessionParam.desktopInfo,
        ...sessionParam.userInfo,
        uiConfig: sessionParam.uiConfig,
      };

      // 在 <head> 中注入参数到 localStorage，供 WebSDK 使用
      const paramScript = `
    <script>
      try {
        // 将参数写入 localStorage，WebSDK 会从这里读取
        localStorage.setItem('applicationItem', ${JSON.stringify(JSON.stringify(applicationItem))});
        localStorage.setItem('connectType', ${JSON.stringify(sessionParam.connectType)});
        localStorage.setItem('regionId', ${JSON.stringify(sessionParam.regionId)});
      } catch(e) {
        // localStorage 设置失败，静默处理
      }
    <\/script>
`;
      html = html.replace('<head>', '<head>' + paramScript);
    }

    const blob = new Blob([html], { type: 'text/html' });
    this.blobUrl = URL.createObjectURL(blob);
    return this.blobUrl;
  }

  /**
   * 在 inline 模式下创建 iframe 并注入 container 内容
   */
  private createInlineIframe(
    containerElement: HTMLElement,
    iframeId: string,
    containerUrl?: string
  ): HTMLIFrameElement {
    // 检查是否已存在 iframe
    const existingIframe = containerElement.querySelector(`#${iframeId}`);
    if (existingIframe) {
      return existingIframe as HTMLIFrameElement;
    }

    // 创建 iframe
    const iframe = document.createElement('iframe');
    iframe.id = iframeId;
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = 'none';

    // 使用 srcdoc 注入 container 内容，或设置 src 为 Blob URL
    const url = this.getContainerUrl(containerUrl);
    
    // 优先使用 srcdoc（如果 URL 是 Blob URL）
    if (url.startsWith('blob:')) {
      // Blob URL 直接设置为 src
      iframe.src = url;
    } else {
      // 外部 URL 也设置为 src
      iframe.src = url;
    }

    containerElement.appendChild(iframe);
    this.iframe = iframe;
    return iframe;
  }

  /**
   * 在 newTab 模式下打开新窗口
   */
  private openNewTab(containerUrl?: string): Window | null {
    const url = this.getContainerUrl(containerUrl);
    const newWindow = window.open(url, '_blank');
    this.newTabWindow = newWindow;
    return newWindow;
  }

  /**
   * 创建 WebSDK Session
   * 
   * @param streamType 流化类型（'desktop' 或 'appstream'）
   * @param options Session 配置选项
   * @throws 如果 session 已经存在
   */
  async createSession(
    streamType: 'desktop' | 'appstream',
    options: WebSdkClientOptions & { sessionId: string; loginToken: string }
  ): Promise<void> {
    if (this.session) {
      throw new Error(
        'wuying: session already exists. Call stop() before creating a new session.'
      );
    }

    // 确保 WebSDK 已加载
    await this.detectWebSDK();

    const openType = options.openType || 'inline';
    const iframeId = options.iframeId || 'sessionIframe';
    const regionId = options.regionId || 'cn-shanghai';
    const desktopName = options.desktopName || 'Cloud Desktop';

    // 先构建 sessionParam，以便在创建 container URL 时注入参数
    const sessionParam: any = {
      openType: openType,
      iframeId: iframeId,
      resourceType: 'local',  // 使用 local 模式，因为我们提供了 container
      connectType: streamType === 'desktop' ? 'desktop' : 'app',
      loginType: 'normalLogin',
      userInfo: {
        loginToken: options.loginToken,
        sessionId: options.sessionId,
        endUserId: options.endUserId || '',
      },
      regionId: regionId,
      baseUrl: 'https://wuying.aliyun.com/',
      uiConfig: {
        vconsoleVisiable: false,
        language: 'zh-CN',
        toolbar: {
          detailTab: false,
          visible: typeof window !== 'undefined' ? window.innerWidth > 1200 : true,
          uploadMenu: true,
          downloadMenu: true,
          isShowDisconnect: false,
          winTaskManagerMenu: false,
          synergyMenu: false,
          isShowKeyboard: false,
          isShowFullScreen: false,
          adminMenu: false,
        },
        allowErrorDialog: false,
        exitCheck: false,
        backgroundColor: 'rgba(47, 58, 128, 0.08)',
        backgroundImg: 'none',
        useMobileMenu: typeof window !== 'undefined' ? window.innerWidth <= 1200 : false,
      },
    };

    // 根据流化类型添加不同的资源信息
    if (streamType === 'desktop') {
      sessionParam.desktopInfo = {
        desktopId: options.resourceId,
        realDesktopId: options.resourceId,
        desktopName: desktopName,
        loginRegionId: regionId,
        chargeType: '',
        creationTime: '',
        expiredTime: '',
        osType: '',
        connConfig: {},
      };
    } else {
      sessionParam.appInfo = {
        appId: options.resourceId,
        appVersion: '',
        loginRegionId: regionId,
        productType: '',
        resourceId: options.resourceId,
        connectionProperties: {},
      };
    }

    // 根据打开方式准备容器
    if (openType === 'inline') {
      if (!options.containerElement) {
        throw new Error('wuying: containerElement is required for inline mode');
      }
      // inline 模式：使用 Blob URL 作为 container
      const containerUrl = this.getContainerUrl(options.containerUrl, sessionParam);
      // 设置 sdkPath 为 Blob URL，防止 SDK 回退到本地路径 ./sdk/ASP/container.html
      sessionParam.sdkPath = containerUrl;
      this.createInlineIframe(
        options.containerElement,
        iframeId,
        this.blobUrl || undefined
      );
    } else {
      // newTab 模式：使用 Blob URL 作为 container
      const containerUrl = this.getContainerUrl(options.containerUrl, sessionParam);
      sessionParam.sdkPath = containerUrl;
      this.logger.debug('[WebSdkClient] newTab mode: using Blob URL');
    }

    this.session = this.wuying.createSession(streamType, sessionParam);
    this.logger.debug('[WebSdkClient] Session created:', {
      streamType,
      sessionParam: JSON.stringify(sessionParam, null, 2).substring(0, 500),
      hasSession: !!this.session,
      sessionMethods: this.session ? Object.keys(this.session).filter(k => typeof this.session[k] === 'function') : []
    });
  }

  /**
   * 启动 Session 开始流化渲染
   * 
   * @throws 如果 session 未创建
   */
  start(): void {
    if (!this.session) {
      throw new Error(
        'wuying: session not created. Call createSession() before start().'
      );
    }

    // 直接调用 WebSDK 的 start()，让它自己处理 inline 或 newTab 模式
    // WebSDK 会根据 openType 决定是创建 iframe 还是打开新标签页
    this.session.start();
  }

  /**
   * 停止 Session 并释放资源
   */
  stop(): void {
    if (this.session) {
      try {
        this.session.stop?.();
      } catch (error) {
        // 忽略停止时的错误
        this.logger.warn('wuying: Failed to stop WebSDK session', error);
      }
      this.session = null;
    }

    // 清理 iframe
    if (this.iframe && this.iframe.parentNode) {
      this.iframe.parentNode.removeChild(this.iframe);
      this.iframe = null;
    }

    // 关闭新标签页
    if (this.newTabWindow && !this.newTabWindow.closed) {
      this.newTabWindow.close();
      this.newTabWindow = null;
    }

    // 释放 Blob URL
    if (this.blobUrl) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }

    this.eventHandles.clear();
  }

  /**
   * 注册事件监听
   * 
   * @param eventType 事件类型
   * @param callback 事件回调
   * @returns 取消订阅句柄
   * @throws 如果 session 未创建
   */
  onEvent(
    eventType: string,
    callback: (data: any) => void
  ): WebSdkSessionHandle {
    if (!this.session) {
      throw new Error(
        'wuying: session not created. Call createSession() before registering events.'
      );
    }

    const handleId = `handle_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    this.session.addHandle(eventType, (data: any) => {
      try {
        callback(data);
      } catch (error) {
        this.logger.error('wuying: WebSDK event callback error', error);
      }
    });

    const handle: WebSdkSessionHandle = {
      unsubscribe: () => {
        this.eventHandles.delete(handleId);
        // 注意：WebSDK 可能不支持取消单个订阅
        // 这里只是清理内部的 handle 记录
      }
    };

    this.eventHandles.set(handleId, handle);
    return handle;
  }

  /**
   * 注册所有标准事件
   * 
   * @param handlers 事件处理器对象
   */
  registerStandardEvents(handlers: {
    onConnected: (data: any) => void;
    onDisconnected: (data: any) => void;
    onError: (data: any) => void;
    onTicketReady: (data: any) => void;
  }): void {
    this.onEvent('onConnected', handlers.onConnected);
    this.onEvent('onDisconnected', handlers.onDisconnected);
    this.onEvent('onError', handlers.onError);
    this.onEvent('onTicketReady', handlers.onTicketReady);
  }

  /**
   * 获取 Session 状态
   * 
   * @returns Session 状态字符串，如果不支持则返回 null
   */
  getSessionStatus(): string | null {
    return this.session?.getStatus?.() || null;
  }

  /**
   * 检查 Session 是否存在
   * 
   * @returns 是否有活跃的 session
   */
  hasSession(): boolean {
    return this.session !== null;
  }

  // ==================== Session 功能管理方法 ====================

  /**
   * 打开和关闭键鼠操作
   * 
   * @param enabled 是否打开
   */
  enableInput(enabled: boolean): void {
    this.session?.enableInput?.(enabled);
  }

  /**
   * 唤起和关闭键盘
   * 
   * @param enabled 是否打开
   */
  enableKeyBoard(enabled: boolean): void {
    this.session?.enableKeyBoard?.(enabled);
  }

  /**
   * 剪贴板控制
   * 
   * @param enabled 是否打开
   */
  setClipboardEnabled(enabled: boolean): void {
    this.session?.setClipboardEnabled?.(enabled);
  }

  /**
   * 麦克风控制
   * 
   * @param enabled 是否打开
   */
  setMicrophoneEnabled(enabled: boolean): void {
    this.session?.setMicrophoneEnabled?.(enabled);
  }

  /**
   * 输入控制
   * 
   * @param enabled 是否打开
   */
  setInputEnabled(enabled: boolean): void {
    this.session?.setInputEnabled?.(enabled);
  }

  /**
   * 触摸控制
   * 
   * @param enabled 是否打开
   */
  setTouchEnabled(enabled: boolean): void {
    this.session?.setTouchEnabled?.(enabled);
  }

  /**
   * 设置云电脑/应用画面分辨率
   * 
   * @param width 宽度
   * @param height 高度
   * @param degree 顺时针旋转角度（0 或 90）
   */
  setResolution(width: number, height: number, degree: number = 0): void {
    this.session?.setResolution?.(width, height, degree);
  }

  /**
   * 连接成功后修改画质设置
   * 
   * @param mode 'fluent' | 'high' | 'auto' （流畅优先、画质优先、智能模式）
   */
  setGraphicConfig(mode: 'fluent' | 'high' | 'auto'): void {
    this.session?.setGraphicConfig?.(mode);
  }

  /**
   * 设置鼠标模式
   * 
   * @param mode 鼠标模式
   */
  setMouseMode(mode: any): void {
    this.session?.setMouseMode?.(mode);
  }

  /**
   * 上传文件
   * 
   * @param files 上传的文件列表
   * @param showDialog 是否显示文件传输窗口
   */
  uploadFileAction(files: File[], showDialog: boolean = true): void {
    this.session?.uploadFileAction?.(files, showDialog);
  }

  /**
   * 下载文件
   * 
   * @param showDialog 是否显示文件传输窗口
   */
  downloadFileAction(showDialog: boolean = true): void {
    this.session?.downloadFileAction?.(showDialog);
  }

  /**
   * 发送消息给 Guest 内的应用
   * 
   * @param msg 消息内容
   * @param appId 目标应用 ID
   */
  sendRuntimeMsg(msg: string, appId: string): void {
    this.session?.sendRuntimeMsg?.(msg, appId);
  }

  /**
   * 检测网络状况
   * 
   * @param params 检测参数
   */
  startPingDiagnosis(params: { timeout?: number; callback?: (resourceId: string, response: any) => void }): void {
    this.session?.startPingDiagnosis?.(params);
  }

  /**
   * 获取当前截图
   * 
   * @param callback 截图回调，可获取截图的 blob
   * @param immediate 是否立即下载到本地
   */
  getScreenshot(callback: (blob: Blob) => any, immediate: boolean = false): void {
    this.session?.getScreenshot?.(callback, immediate);
  }

  /**
   * 设置 UI 配置
   * 
   * @param param UI 配置参数
   */
  setUiParams(param: any): void {
    this.session?.setUiParams?.(param);
  }

  /**
   * 唤起和关闭软键盘
   * 
   * @param open 是否打开
   */
  openSoftKeyboard(open: boolean): void {
    this.session?.openSoftKeyboard?.(open);
  }

  /**
   * 设置云电脑/云应用设备缩放比
   * 
   * @param num 缩放比（如 200 表示 200%）
   */
  setMonitorsConfig(num: number): void {
    this.session?.setMonitorsConfig?.(num);
  }

  /**
   * 获取云电脑无操作时间
   * 
   * @param callback 回调函数，返回无操作时间（单位 ms）
   */
  getDesktopIdleTime(callback: (time: number) => any): void {
    this.session?.getDesktopIdleTime?.(callback);
  }

  /**
   * 监听文件传输能力及信息
   * 
   * @param callback 回调函数
   */
  getFileTransformInfo(callback: (eventName: string, data: any) => void): void {
    this.session?.getFileTransformInfo?.(callback);
  }

  /**
   * 调用 asp api
   * 
   * @param action 方法名
   * @param data 参数数组
   */
  customASPAction(action: string, data: any[]): void {
    this.session?.customASPAction?.(action, data);
  }

  /**
   * 断开连接后使用新的连接信息重连
   * 
   * @param userInfo 用户登录态信息
   */
  refreshConnect(userInfo: any): void {
    this.session?.refreshConnect?.(userInfo);
  }

  /**
   * 监听连接事件
   * 
   * @param actionName 动作名称
   * @param callback 事件回调
   */
  addConnectionListener(actionName: string, callback: (eventName: string, data: any) => any): void {
    this.session?.addConnectionListener?.(actionName, callback);
  }

  /**
   * 监听剪贴板事件
   * 
   * @param callback 事件回调
   */
  addClipboardListener(callback: (data: any) => any): void {
    this.session?.addClipboardListener?.(callback);
  }

  /**
   * 获取输入事件回调
   * 
   * @param callback 输入事件回调
   */
  addInputCallback(callback: (event: string, data: any) => any): void {
    this.session?.addInputCallback?.(callback);
  }

  /**
   * Lync 通道发送消息
   * 
   * @param channel 通道名称
   * @param message 消息内容
   */
  sendLyncMessage(channel: string, message: string): void {
    this.session?.sendLyncMessage?.(channel, message);
  }

  /**
   * 监听 Lync 通道
   * 
   * @param channel 通道名称
   * @param action 动作名称
   * @param callback 回调函数
   */
  addLyncListener(channel: string, action: string, callback: (data: any) => any): void {
    this.session?.addLyncListener?.(channel, action, callback);
  }

  /**
   * 数据通道发送消息
   * 
   * @param channel 通道名称
   * @param message 消息内容（Uint8Array）
   */
  sendDataChannelMessage(channel: string, message: Uint8Array): void {
    this.session?.sendDataChannelMessage?.(channel, message);
  }

  /**
   * 监听数据通道
   * 
   * @param channel 通道名称
   * @param action 动作名称
   * @param callback 回调函数
   */
  addDataChannelListener(channel: string, action: string, callback: (data: any) => any): void {
    this.session?.addDataChannelListener?.(channel, action, callback);
  }

  /**
   * 设置 localConfig
   * 
   * @param action 动作名称
   * @param enable 是否启用
   * @param delay 延迟时间
   */
  setLocalConfig(action: string, enable: boolean, delay: number): void {
    this.session?.setLocalConfig?.(action, enable, delay);
  }

  /**
   * 剪贴板模块配置
   * 
   * @param action 动作名称
   * @param data 配置数据
   * @param extra 额外参数
   */
  setClipboardModule(action: string, data: any, extra?: any): void {
    this.session?.setClipboardModule?.(action, data, extra);
  }

  /**
   * 显示/隐藏数据岛
   * 
   * @param enable 是否启用
   */
  enableDataIsland(enable: boolean): void {
    this.session?.enableDataIsland?.(enable);
  }

  /**
   * 断开连接
   */
  stopConnection(): void {
    this.session?.stopConnection?.();
  }

  /**
   * 注册事件监听（直接透传 session.addHandle）
   * 
   * @param name 事件名称
   * @param callback 回调函数
   */
  addHandle(name: string, callback: Function): void {
    this.session?.addHandle?.(name, callback);
  }

  /**
   * 设置 DPI
   * 
   * @param dpi DPI 值
   */
  setDpi(dpi: number): void {
    this.session?.setDpi?.(dpi);
  }
}
