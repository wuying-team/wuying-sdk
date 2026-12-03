/**
 * Asp (Application Streaming Platform) Manager
 * 流化会话管理器
 * 
 * 负责管理无影云桌面/云应用的流化会话生命周期，
 * 通过 Service 层调用 Router 层，最终使用 wuyingWebSdk 创建和启动流化会话。
 */

import { ExecutionContext } from '../model/credential';
import {
  AspStreamSession,
} from '../model/stream';
import { AspService, IAspService } from '../internal/service/asp-service';
import { CallOption, CallOptionsFrom, WithAsync, AsyncCallback, executeWithCallback } from './call-options';
import { Container } from '../internal/interfaces/interfaces';

/**
 * 打开方式
 */
export type AspStreamOpenType = 'inline' | 'newTab';

/**
 * 启动 ASP 流化会话请求（仅浏览器环境）
 */
export interface StartAspStreamRequest {
  /** DOM 容器元素 ID（inline 模式必需） */
  containerElementId?: string;
  /** 云资源 ID（桌面ID或应用ID） */
  resourceId: string;
  /** 流化类型（desktop 或 application） */
  streamType?: import('../model/stream').AspStreamType;
  /** 区域 ID，默认 'cn-shanghai' */
  regionId?: string;
  /** 打开方式，默认 'inline' */
  openType?: AspStreamOpenType;
  /** 自定义 container.html 的 URL（可选，不提供则使用 SDK 内置模板） */
  containerUrl?: string;
  /** 宽度，默认 '100%'（仅 inline 模式） */
  width?: string;
  /** 高度，默认 '100%'（仅 inline 模式） */
  height?: string;
}

/**
 * BuildAspManager 的结果类型
 */
export interface BuildAspManagerResult {
  manager: AspManager;
  error: Error | null;
}

/**
 * AspManager 提供流化会话的高级管理接口
 * 
 * 主要功能：
 * - 启动流化渲染（浏览器环境，通过 Service → Router → WebSdkClient）
 * - 停止流化会话
 */
export class AspManager {
  private aspService: IAspService;
  private container: Container;

  constructor(
    aspService: IAspService,
    container: Container
  ) {
    this.aspService = aspService;
    this.container = container;
  }

  /**
   * 获取当前 ASP 流化会话信息
   * 
   * @returns 当前流化会话信息，如果未创建则返回 null
   */
  getAspStreamSession(): AspStreamSession | null {
    return this.aspService.getSession();
  }

  /**
   * 启动 ASP 流化会话（仅浏览器环境）
   * 
   * 通过 Service 层 → Router 层 → WebSdkClient 启动流化渲染。
   * 此方法需要在 HTML 中预先加载 Wuying 脚本。
   * 
   * @param context 执行上下文
   * @param req 启动请求参数
   * @throws 如果不在浏览器环境或 WebSDK 未加载
   * 
   * @example
   * ```typescript
   * await aspManager.startAspStream({}, {
   *   containerElementId: 'desktop-container',
   *   streamType: AspStreamType.Desktop,
   *   width: '100%',
   *   height: '100%',
   * });
   * ```
   */
  async startAspStream(
    context: ExecutionContext,
    req: StartAspStreamRequest
  ): Promise<void> {
    if (!req) {
      throw new Error('wuying: StartAspStream: req is required');
    }
    if (!req.resourceId) {
      throw new Error('wuying: StartAspStream: resourceId is required');
    }
    
    const openType = req.openType || 'inline';
    
    // inline 模式需要 containerElementId
    if (openType === 'inline' && !req.containerElementId) {
      throw new Error('wuying: StartAspStream: containerElementId is required for inline mode');
    }

    await this.aspService.startAspStream(context, {
      containerElementId: req.containerElementId,
      resourceId: req.resourceId,
      streamType: req.streamType,
      regionId: req.regionId,
      openType: openType,
      containerUrl: req.containerUrl,
      width: req.width || '100%',
      height: req.height || '100%',
    });
  }

  /**
   * 停止流化会话
   * 
   * 停止当前的流化会话并释放资源。
   * 如果在浏览器环境中，会停止 WebSDK 的渲染。
   */
  async stopAspStream(): Promise<void> {
    await this.aspService.stopAspStream();
  }

  /**
   * 工厂方法：构建并初始化 AspManager
   * 
   * @param context 执行上下文
   * @param container 服务容器
   * @param opts 调用选项（支持 WithAsync）
   * @returns 初始化完成的 AspManager
   * 
   * @example
   * ```typescript
   * const aspManager = await AspManager.buildAspManager({}, container);
   * ```
   */
  static async buildAspManager(
    context: ExecutionContext,
    container: Container,
    ...opts: CallOption[]
  ): Promise<AspManager | null> {
    const callback = CallOptionsFrom(opts);

    const doBuild = async (): Promise<AspManager> => {
      const aspService = container.aspService();
      return new AspManager(aspService, container);
    };

    return executeWithCallback<AspManager>(callback, doBuild);
  }

}
