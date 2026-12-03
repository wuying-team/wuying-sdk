# 无影 WebSDK 流化能力集成方案

## 一、需求概述

### 1.1 背景
在现有 `wuying-sdk-nodejs` 基础上，集成无影WebSDK的流化能力，支持在浏览器中建立云电脑或云应用会话，实现内嵌渲染和生命周期事件管理。

### 1.2 目标
- **并行能力**：与现有 Agent 管理能力（IM交互）并行，新增 **Asp（Application Streaming Platform）管理能力**
- **统一鉴权**：复用 SDK 内部的 AuthCode 鉴权体系
- **浏览器友好**：提供适合浏览器环境的 Session 封装和组件
- **架构一致**：遵循现有四层架构设计模式

### 1.3 核心功能
| 功能模块 | 说明 |
|---------|------|
| 流化会话管理 | 创建、启动、停止云桌面/云应用会话 |
| 内嵌渲染 | 在网页DOM节点中渲染云桌面界面 |
| 事件监听 | 监听连接状态（票据获取、连通、断连等） |
| 会话控制 | 支持会话生命周期管理 |

---

## 二、架构设计

### 2.1 整体架构

```
┌─────────────────────────────────────────────────────────┐
│                    Client 层                             │
│  - Client: 入口，凭证管理，生命周期                       │
│  - buildSingleAgentManager(): Agent管理（现有）          │
│  - buildAspManager(): 流化管理（新增）                    │
└────────────────────┬────────────────────────────────────┘
                     │
        ┌────────────┴────────────┐
        │                         │
┌───────▼──────────┐    ┌────────▼──────────┐
│  Agent 管理域     │    │  Asp 管理域（新增） │
│  SingleAgentMgr  │    │   AspManager       │
│  - IM消息交互    │    │  - 流化会话管理     │
│  - 事件订阅      │    │  - 内嵌渲染控制     │
│  - 历史消息      │    │  - 连接状态监听     │
└───────┬──────────┘    └────────┬──────────┘
        │                         │
┌───────▼──────────┐    ┌────────▼──────────┐
│   Service 层      │    │   Service 层      │
│  AgentService    │    │  AspService       │
│  - 业务原子能力   │    │  - 会话生命周期    │
│  - 重试/错误处理  │    │  - 错误处理        │
└───────┬──────────┘    └────────┬──────────┘
        │                         │
┌───────▼──────────┐    ┌────────▼──────────┐
│   Router 层       │    │   Router 层       │
│  AgentRoutes     │    │  StreamRoutes     │
│  SessionRoutes   │    │  - 权限检查        │
│  MessageRoutes   │    │  - 会话路由        │
│  EventRoutes     │    │  - WebSDK集成      │
│  OpenIMRoutes    │    └───────────────────┘
└───────┬──────────┘    ┌───────────────────┐
        │               │   Integrate 层     │
┌───────▼──────────┐    │  CloudAPI 集成     │
│  Integrate 层     │    │  - 流化API（新增）  │
│  CloudAPI        │    │  WebSDK 浏览器集成  │
│  OpenIM          │    │  - wuyingSdk封装    │
└──────────────────┘    └───────────────────┘
```

### 2.2 设计原则
1. **职责分离**：Agent管理和Asp管理各自独立的服务链
2. **共享鉴权**：两者共用 AuthCode 认证体系
3. **延迟加载**：Asp相关服务按需初始化
4. **向后兼容**：不破坏现有API

---

## 三、详细设计

### 3.1 配置扩展

#### 3.1.1 UserConfig 新增字段

```typescript
export interface UserConfig {
  // ... 现有字段保持不变 ...
  
  // WebSDK 流化配置（新增）
  webSdkVersion?: string;         // WebSDK 版本号，默认 '1.0.0'
  webSdkCdnUrl?: string;          // WebSDK CDN 地址
  webSdkLoadingMode?: 'cdn' | 'local';  // WebSDK 加载模式
}
```

#### 3.1.2 Config 接口新增方法

```typescript
export interface Config {
  // ... 现有方法保持不变 ...
  
  // WebSDK 配置
  webSdkVersion(): string;
  webSdkCdnUrl(): string;
  webSdkLoadingMode(): 'cdn' | 'local';
}
```

#### 3.1.3 默认值

```typescript
const DEFAULT_WEB_SDK_VERSION = '1.0.0';
const DEFAULT_WEB_SDK_CDN_URL = 'https://wuying.aliyun.com/wuyingWebSdk/sdk/wuying-sdk.js';
const DEFAULT_WEB_SDK_LOADING_MODE: 'cdn' | 'local' = 'cdn';
```

---

### 3.2 模型扩展

#### 3.2.1 新增流化会话模型

```typescript
// src/model/stream.ts

/**
 * 流化会话状态
 */
export enum StreamSessionStatus {
  Creating = 'creating',         // 创建中
  Connecting = 'connecting',     // 连接中
  Connected = 'connected',       // 已连接
  Disconnected = 'disconnected', // 已断开
  Error = 'error',               // 错误
}

/**
 * 流化类型
 */
export enum StreamType {
  Desktop = 'desktop',           // 云电脑桌面
  Application = 'application',   // 云应用
}

/**
 * 流化会话信息
 */
export interface StreamSession {
  id: string;                    // 会话 ID
  streamType: StreamType;        // 流化类型
  status: StreamSessionStatus;   // 会话状态
  resourceId: string;            // 云资源 ID（桌面ID或应用ID）
  endUserId: string;             // 用户 ID
  startTime?: Date;              // 开始时间
  endTime?: Date;                // 结束时间
  errorMessage?: string;         // 错误信息
}

/**
 * 流化会话创建参数
 */
export interface CreateStreamSessionParams {
  streamType: StreamType;        // 流化类型
  resourceId: string;            // 云资源 ID
  regionId?: string;             // 区域 ID
  clientToken?: string;          // 客户端令牌（幂等性）
}

/**
 * WebSDK 事件类型
 */
export enum WebSdkEventType {
  OnTicketReady = 'onTicketReady',     // 票据准备就绪
  OnConnected = 'onConnected',         // 连接成功
  OnDisconnected = 'onDisconnected',   // 连接断开
  OnError = 'onError',                 // 发生错误
  OnStatusChanged = 'onStatusChanged', // 状态变化
}

/**
 * WebSDK 事件数据
 */
export interface WebSdkEventData {
  type: WebSdkEventType;
  data: Record<string, unknown>;
  timestamp: Date;
}

/**
 * WebSDK 事件回调
 */
export type WebSdkEventCallback = (event: WebSdkEventData) => void;
```

---

### 3.3 新增 StreamRoutes 层

#### 3.3.1 StreamRoutes 类

```typescript
// src/internal/router/stream_routes.ts

import { Container } from '../interfaces/interfaces';
import { Logger } from '../../config/config';
import { AuthChecker, type Capability } from './auth-checker';
import { ExecutionContext } from '../../model/credential';
import { 
  CreateStreamSessionParams, 
  StreamSession, 
  StreamSessionStatus,
  StreamType 
} from '../../model/stream';
import { createStreamSession, queryStreamSession } from '../integrate/cloudapi/stream-api';

export class StreamRoutes {
  private container: Container;
  private logger: Logger;

  constructor(container: Container, logger: Logger) {
    this.container = container;
    this.logger = logger;
  }

  /**
   * 创建流化会话
   */
  async createStreamSession(
    context: ExecutionContext,
    params: CreateStreamSessionParams
  ): Promise<StreamSession> {
    // 1. 权限检查
    AuthChecker.check('CreateStreamSession', this.container.credential().type());

    // 2. 等待认证完成
    const credential = this.container.credential();
    if (credential.waitForReady) {
      await credential.waitForReady(context);
    }

    // 3. 获取 LoginToken 和 SessionID
    const loginToken = credential.getLoginToken?.();
    const sessionId = credential.getSessionId?.();

    if (!loginToken || !sessionId) {
      throw new Error('wuying: credential not ready');
    }

    // 4. 调用 CloudAPI 创建流化会话
    const session = await createStreamSession(
      this.container.appstreamClient(),
      context,
      {
        ...params,
        loginToken,
        sessionId,
        clientId: this.container.config().clientId(),
      }
    );

    this.logger.info('Stream session created', { 
      sessionId: session.id, 
      streamType: params.streamType 
    });

    return session;
  }

  /**
   * 查询流化会话状态
   */
  async queryStreamSession(
    context: ExecutionContext,
    sessionId: string
  ): Promise<StreamSession> {
    AuthChecker.check('QueryStreamSession', this.container.credential().type());

    return queryStreamSession(
      this.container.appstreamClient(),
      context,
      { sessionId }
    );
  }
}
```

#### 3.3.2 扩展 AuthChecker 权限矩阵

```typescript
// src/internal/router/auth-checker.ts

export type Capability = 
  | 'GetAgentList'
  | 'GetAgentStatus'
  | 'CreateSession'
  | 'SendMessage'
  | 'GetHistory'
  | 'SubscribeEvent'
  | 'CreateStreamSession'    // 新增
  | 'QueryStreamSession';    // 新增

// AuthCode 支持所有能力（包括新增的流化能力）
const PERMISSION_MATRIX: Record<AuthType, Set<Capability>> = {
  [AuthType.AuthCode]: new Set([
    'GetAgentList',
    'GetAgentStatus',
    'CreateSession',
    'SendMessage',
    'GetHistory',
    'SubscribeEvent',
    'CreateStreamSession',    // 新增
    'QueryStreamSession',     // 新增
  ]),
};
```

---

### 3.4 新增 AspService 层

```typescript
// src/internal/service/asp-service.ts

import { Container } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import { 
  CreateStreamSessionParams, 
  StreamSession,
  WebSdkEventCallback,
  WebSdkEventData
} from '../../model/stream';
import { StreamSessionStatus } from '../../model/stream';
import { Retryer } from './retry';
import { ErrorHandler } from './error-handler';
import { Config } from '../../config/config';

export interface IAspService {
  createStreamSession(
    context: ExecutionContext,
    params: CreateStreamSessionParams
  ): Promise<StreamSession>;
  
  queryStreamSession(
    context: ExecutionContext,
    sessionId: string
  ): Promise<StreamSession>;
}

export class AspService implements IAspService {
  private container: Container;
  private retryer: Retryer;
  private errorHandler: ErrorHandler;
  private config: Config;

  constructor(container: Container) {
    this.container = container;
    this.config = container.config();
    this.retryer = new Retryer({
      maxRetries: this.config.maxRetries(),
      baseDelay: this.config.retryBaseDelay(),
      maxDelay: this.config.retryMaxDelay(),
    });
    this.errorHandler = new ErrorHandler();
  }

  async createStreamSession(
    context: ExecutionContext,
    params: CreateStreamSessionParams
  ): Promise<StreamSession> {
    return this.retryer.do(async () => {
      try {
        return await this.container.streamRoutes().createStreamSession(context, params);
      } catch (error) {
        throw this.errorHandler.classify(error, 'createStreamSession');
      }
    });
  }

  async queryStreamSession(
    context: ExecutionContext,
    sessionId: string
  ): Promise<StreamSession> {
    return this.retryer.do(async () => {
      try {
        return await this.container.streamRoutes().queryStreamSession(context, sessionId);
      } catch (error) {
        throw this.errorHandler.classify(error, 'queryStreamSession');
      }
    });
  }
}
```

---

### 3.5 新增 AspManager 层

```typescript
// src/manager/asp-manager.ts

import { ExecutionContext } from '../model/credential';
import { 
  CreateStreamSessionParams, 
  StreamSession,
  WebSdkEventCallback,
  WebSdkEventData,
  StreamType
} from '../model/stream';
import { AspService } from '../internal/service/asp-service';
import { CallOption, CallOptionsFrom, executeWithCallback } from './call-options';

export interface CreateStreamSessionRequest {
  streamType: StreamType;
  resourceId: string;
  regionId?: string;
  clientToken?: string;
}

export interface StartStreamRequest {
  containerElementId: string;  // DOM 容器元素 ID
  width?: string;              // 宽度，默认 '100%'
  height?: string;             // 高度，默认 '100%'
}

export class AspManager {
  private aspService: AspService;
  private currentSession: StreamSession | null = null;
  private webSdkSession: any = null;  // WebSDK session 实例
  private eventCallbacks: Map<string, WebSdkEventCallback> = new Map();

  constructor(aspService: AspService) {
    this.aspService = aspService;
  }

  /**
   * 获取当前流化会话信息
   */
  getSession(): StreamSession | null {
    return this.currentSession;
  }

  /**
   * 创建流化会话
   */
  async createStreamSession(
    context: ExecutionContext,
    req: CreateStreamSessionRequest,
    ...opts: CallOption[]
  ): Promise<StreamSession | null> {
    const callback = CallOptionsFrom(opts);

    return executeWithCallback<StreamSession>(callback, async () => {
      const params: CreateStreamSessionParams = {
        streamType: req.streamType,
        resourceId: req.resourceId,
        regionId: req.regionId,
        clientToken: req.clientToken,
      };

      this.currentSession = await this.aspService.createStreamSession(context, params);
      return this.currentSession;
    });
  }

  /**
   * 启动流化会话（在浏览器中渲染）
   * 
   * 注意：此方法仅在浏览器环境中可用
   * 需要在 HTML 中预先加载 wuyingSdk 脚本
   */
  async startStream(
    context: ExecutionContext,
    req: StartStreamRequest
  ): Promise<void> {
    if (!this.currentSession) {
      throw new Error('wuying: no stream session created');
    }

    // 检查 WebSDK 是否已加载
    if (typeof (window as any).wuyingSdk === 'undefined') {
      throw new Error('wuying: WebSDK not loaded. Please include wuying-sdk.js in your HTML');
    }

    const container = document.getElementById(req.containerElementId);
    if (!container) {
      throw new Error(`wuying: container element '${req.containerElementId}' not found`);
    }

    const wuyingSdk = (window as any).wuyingSdk;

    // 准备 session 参数
    const sessionParam = {
      sessionId: this.currentSession.id,
      loginToken: this.getSessionLoginToken(),
      containerElement: container,
      width: req.width || '100%',
      height: req.height || '100%',
    };

    // 创建 WebSDK 会话
    const streamType = this.currentSession.streamType === StreamType.Desktop 
      ? 'appstream' 
      : 'appstream';
    
    this.webSdkSession = wuyingSdk.createSession(streamType, sessionParam);

    // 注册事件监听
    this.registerWebSdkEvents();

    // 启动会话
    this.webSdkSession.start();

    this.currentSession.status = 'connecting';
  }

  /**
   * 注册 WebSDK 事件监听
   */
  private registerWebSdkEvents(): void {
    if (!this.webSdkSession) return;

    // 连接成功
    this.webSdkSession.addHandle('onConnected', (data: any) => {
      this.currentSession!.status = 'connected';
      this.currentSession!.startTime = new Date();
      this.emitEvent({
        type: 'onConnected',
        data,
        timestamp: new Date(),
      });
    });

    // 票据准备
    this.webSdkSession.addHandle('onTicketReady', (data: any) => {
      this.emitEvent({
        type: 'onTicketReady',
        data,
        timestamp: new Date(),
      });
    });

    // 连接断开
    this.webSdkSession.addHandle('onDisconnected', (data: any) => {
      this.currentSession!.status = 'disconnected';
      this.currentSession!.endTime = new Date();
      this.emitEvent({
        type: 'onDisconnected',
        data,
        timestamp: new Date(),
      });
    });

    // 错误处理
    this.webSdkSession.addHandle('onError', (data: any) => {
      this.currentSession!.status = 'error';
      this.currentSession!.errorMessage = data.message || 'Unknown error';
      this.emitEvent({
        type: 'onError',
        data,
        timestamp: new Date(),
      });
    });
  }

  /**
   * 订阅 WebSDK 事件
   */
  onEvent(callback: WebSdkEventCallback): () => void {
    const callbackId = `cb_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    this.eventCallbacks.set(callbackId, callback);

    return () => {
      this.eventCallbacks.delete(callbackId);
    };
  }

  /**
   * 停止流化会话
   */
  async stopStream(): Promise<void> {
    if (this.webSdkSession) {
      this.webSdkSession.stop?.();
      this.webSdkSession = null;
    }

    if (this.currentSession) {
      this.currentSession.status = 'disconnected';
      this.currentSession.endTime = new Date();
    }
  }

  /**
   * 发射事件到所有订阅者
   */
  private emitEvent(event: WebSdkEventData): void {
    this.eventCallbacks.forEach(callback => {
      try {
        callback(event);
      } catch (error) {
        console.error('wuying: event callback error', error);
      }
    });
  }

  /**
   * 获取 LoginToken（从凭证）
   */
  private getSessionLoginToken(): string {
    // 这个方法需要从 container 获取
    // 实际实现时需要注入 container 或 credential
    return '';
  }

  /**
   * 工厂方法：构建 AspManager
   */
  static async buildAspManager(
    context: ExecutionContext,
    container: any,  // Container 类型
    ...opts: CallOption[]
  ): Promise<AspManager | null> {
    const callback = CallOptionsFrom(opts);

    const doBuild = async (): Promise<AspManager> => {
      const aspService = container.aspService();
      return new AspManager(aspService);
    };

    return executeWithCallback<AspManager>(callback, doBuild);
  }
}
```

---

### 3.6 扩展 ServiceContainer

```typescript
// src/internal/container/container.ts

// 新增导入
import { StreamRoutes } from '../router/stream_routes';
import { AspService } from '../service/asp-service';

export class ServiceContainer implements Container {
  // ... 现有字段保持不变 ...

  // 新增 Lazy singletons
  private streamRoutesInstance: StreamRoutes | null = null;
  private aspSvc: AspService | null = null;

  // ... 现有方法保持不变 ...

  // 新增方法
  streamRoutes(): StreamRoutes {
    if (!this.streamRoutesInstance) {
      this.streamRoutesInstance = new StreamRoutes(this, this.logger);
    }
    return this.streamRoutesInstance;
  }

  aspService(): AspService {
    if (!this.aspSvc) {
      this.aspSvc = new AspService(this);
    }
    return this.aspSvc;
  }
}
```

---

### 3.7 扩展 Client 入口

```typescript
// src/client.ts

// 新增导入
import { AspManager } from './manager/asp-manager';

export class Client {
  // ... 现有字段和方法保持不变 ...

  /**
   * 构建 AspManager（流化会话管理）
   */
  async buildAspManager(
    context: ExecutionContext
  ): Promise<AspManager> {
    const ctx = withId(context, generateId());
    return AspManager.buildAspManager(ctx, this.container) as Promise<AspManager>;
  }
}
```

---

### 3.8 CloudAPI 流化集成

```typescript
// src/internal/integrate/cloudapi/stream-api.ts

import { AnonymousClient } from './anonymous-client';
import { ExecutionContext } from '../../../model/credential';
import { CreateStreamSessionParams, StreamSession, StreamSessionStatus } from '../../../model/stream';

export interface CreateStreamSessionApiParams extends CreateStreamSessionParams {
  loginToken: string;
  sessionId: string;
  clientId: string;
}

/**
 * 创建流化会话
 */
export async function createStreamSession(
  client: AnonymousClient,
  context: ExecutionContext,
  params: CreateStreamSessionApiParams
): Promise<StreamSession> {
  const response = await client.doRPC(
    context,
    'CreateStreamSession',
    {
      StreamType: params.streamType,
      ResourceId: params.resourceId,
      RegionId: params.regionId || 'cn-hangzhou',
      ClientToken: params.clientToken,
      LoginToken: params.loginToken,
      SessionId: params.sessionId,
      ClientId: params.clientId,
    }
  );

  return {
    id: response.SessionId,
    streamType: response.StreamType,
    status: StreamSessionStatus.Creating,
    resourceId: params.resourceId,
    endUserId: response.EndUserId,
    startTime: new Date(),
  };
}

/**
 * 查询流化会话状态
 */
export async function queryStreamSession(
  client: AnonymousClient,
  context: ExecutionContext,
  params: { sessionId: string }
): Promise<StreamSession> {
  const response = await client.doRPC(
    context,
    'DescribeStreamSession',
    {
      SessionId: params.sessionId,
    }
  );

  return {
    id: response.SessionId,
    streamType: response.StreamType,
    status: response.Status as StreamSessionStatus,
    resourceId: response.ResourceId,
    endUserId: response.EndUserId,
    startTime: response.StartTime ? new Date(response.StartTime) : undefined,
    endTime: response.EndTime ? new Date(response.EndTime) : undefined,
    errorMessage: response.ErrorMessage,
  };
}
```

---

### 3.9 浏览器端 Session 封装

```typescript
// src/browser/session.ts

/**
 * 浏览器端 WebSDK Session 封装
 * 用于在浏览器环境中简化 WebSDK 的使用
 */

import { 
  StreamSession, 
  WebSdkEventData, 
  WebSdkEventCallback,
  StreamType 
} from '../model/stream';

export interface BrowserSessionOptions {
  containerElementId: string;
  width?: string;
  height?: string;
  autoStart?: boolean;
}

export class BrowserSession {
  private session: StreamSession;
  private webSdkSession: any;
  private callbacks: Map<string, WebSdkEventCallback> = new Map();
  private containerId: string;

  constructor(session: StreamSession, options: BrowserSessionOptions) {
    this.session = session;
    this.containerId = options.containerElementId;
  }

  /**
   * 启动会话并渲染到页面
   */
  async start(): Promise<void> {
    const container = document.getElementById(this.containerId);
    if (!container) {
      throw new Error(`Container element '${this.containerId}' not found`);
    }

    if (typeof (window as any).wuyingSdk === 'undefined') {
      throw new Error('WebSDK not loaded');
    }

    const wuyingSdk = (window as any).wuyingSdk;

    const sessionParam = {
      sessionId: this.session.id,
      loginToken: this.getLoginToken(),
      containerElement: container,
      width: '100%',
      height: '100%',
    };

    const streamType = this.session.streamType === StreamType.Desktop 
      ? 'appstream' 
      : 'appstream';

    this.webSdkSession = wuyingSdk.createSession(streamType, sessionParam);

    // 注册事件
    this.registerEvents();

    // 启动
    this.webSdkSession.start();
  }

  /**
   * 停止会话
   */
  stop(): void {
    if (this.webSdkSession) {
      this.webSdkSession.stop?.();
      this.webSdkSession = null;
    }
  }

  /**
   * 订阅事件
   */
  onEvent(callback: WebSdkEventCallback): () => void {
    const callbackId = `cb_${Date.now()}`;
    this.callbacks.set(callbackId, callback);
    return () => this.callbacks.delete(callbackId);
  }

  /**
   * 注册 WebSDK 事件
   */
  private registerEvents(): void {
    const events = ['onConnected', 'onDisconnected', 'onError', 'onTicketReady'];

    events.forEach(eventName => {
      this.webSdkSession.addHandle(eventName, (data: any) => {
        this.emitEvent({
          type: eventName,
          data,
          timestamp: new Date(),
        });
      });
    });
  }

  /**
   * 发射事件
   */
  private emitEvent(event: WebSdkEventData): void {
    this.callbacks.forEach(cb => {
      try {
        cb(event);
      } catch (error) {
        console.error('Event callback error:', error);
      }
    });
  }

  /**
   * 获取 LoginToken
   */
  private getLoginToken(): string {
    // 从全局状态或存储中获取
    // 实际实现时需要与 SDK 的凭证系统集成
    return '';
  }
}
```

---

## 四、使用示例

### 4.1 Node.js 环境（服务端）

```typescript
import { Client } from '@aliyun/wuying-sdk-nodejs';
import { StreamType } from '@aliyun/wuying-sdk-nodejs/model/stream';

// 1. 初始化客户端
const client = new Client({
  authCode: 'your-auth-code',
});

// 2. 构建 AspManager
const aspManager = await client.buildAspManager({});

// 3. 创建流化会话
const session = await aspManager.createStreamSession({}, {
  streamType: StreamType.Desktop,
  resourceId: 'ecd-xxx',
  regionId: 'cn-hangzhou',
});

console.log('Stream session created:', session.id);

// 4. 查询会话状态
const status = await aspManager.queryStreamSession({}, session.id);
console.log('Session status:', status.status);
```

### 4.2 浏览器环境（客户端）

#### HTML 引入

```html
<!DOCTYPE html>
<html>
<head>
  <title>无影云桌面</title>
  <!-- 引入 WebSDK -->
  <script src="https://wuying.aliyun.com/wuyingWebSdk/sdk/wuying-sdk.js"></script>
  <!-- 引入 SDK Node.js 浏览器版本 -->
  <script src="wuying-sdk.browser.js"></script>
</head>
<body>
  <div id="desktop-container" style="width: 100vw; height: 100vh;"></div>

  <script>
    async function main() {
      // 1. 初始化客户端
      const client = new wuyingSdk.Client({
        authCode: 'your-auth-code',
      });

      // 2. 构建 AspManager
      const aspManager = await client.buildAspManager({});

      // 3. 创建流化会话
      const session = await aspManager.createStreamSession({}, {
        streamType: 'desktop',
        resourceId: 'ecd-xxx',
      });

      // 4. 订阅事件
      aspManager.onEvent((event) => {
        console.log('Event:', event.type, event.data);
        
        if (event.type === 'onConnected') {
          console.log('Desktop connected!');
        } else if (event.type === 'onError') {
          console.error('Error:', event.data.message);
        }
      });

      // 5. 启动流化（渲染到页面）
      await aspManager.startStream({}, {
        containerElementId: 'desktop-container',
        width: '100%',
        height: '100%',
      });
    }

    main().catch(console.error);
  </script>
</body>
</html>
```

### 4.3 完整工作流示例

```typescript
import { Client } from '@aliyun/wuying-sdk-nodejs';
import { StreamType, WebSdkEventType } from '@aliyun/wuying-sdk-nodejs/model/stream';

async function main() {
  // 初始化 SDK
  const client = new Client({
    authCode: process.env.WUYING_AUTH_CODE!,
  });

  try {
    // 并行使用 Agent 管理和 Asp 管理
    const agentManager = await client.buildSingleAgentManager({});
    const aspManager = await client.buildAspManager({});

    // Agent 管理：与 Agent 交互
    agentManager.subscribeEvent({}, { eventTypes: ['message'] }, (event) => {
      console.log('Agent message:', event.message?.content);
    });

    await agentManager.sendTextMessage({}, {
      content: '你好，请帮我查一下云桌面状态',
    });

    // Asp 管理：连接云桌面
    const session = await aspManager.createStreamSession({}, {
      streamType: StreamType.Desktop,
      resourceId: 'ecd-xxx',
    });

    // 订阅桌面事件
    aspManager.onEvent((event) => {
      switch (event.type) {
        case WebSdkEventType.OnConnected:
          console.log('Desktop connected');
          break;
        case WebSdkEventType.OnDisconnected:
          console.log('Desktop disconnected');
          break;
        case WebSdkEventType.OnError:
          console.error('Desktop error:', event.data);
          break;
      }
    });

    // 在浏览器中启动桌面
    await aspManager.startStream({}, {
      containerElementId: 'desktop-container',
    });

  } finally {
    await client.close();
  }
}
```

---

## 五、文件清单

### 5.1 新增文件

```
wuying-sdk-nodejs/
├── src/
│   ├── model/
│   │   └── stream.ts                          # 流化相关模型（新增）
│   │
│   ├── manager/
│   │   └── asp-manager.ts                     # AspManager 管理器（新增）
│   │
│   ├── internal/
│   │   ├── service/
│   │   │   └── asp-service.ts                 # AspService 业务层（新增）
│   │   │
│   │   ├── router/
│   │   │   ├── stream_routes.ts               # StreamRoutes 路由（新增）
│   │   │   └── auth-checker.ts                # 扩展权限矩阵（修改）
│   │   │
│   │   └── integrate/
│   │       └── cloudapi/
│   │           └── stream-api.ts              # 流化 CloudAPI（新增）
│   │
│   ├── browser/
│   │   └── session.ts                         # 浏览器 Session 封装（新增）
│   │
│   └── config/
│       └── config.ts                          # 扩展配置（修改）
│
├── examples/
│   └── asp-demo/
│       ├── node-demo.ts                       # Node.js 示例（新增）
│       └── browser-demo/                      # 浏览器示例（新增）
│           ├── index.html
│           └── main.ts
```

### 5.2 修改文件

| 文件 | 修改内容 |
|------|---------|
| `src/config/config.ts` | 新增 WebSDK 配置字段 |
| `src/internal/router/auth-checker.ts` | 新增流化相关权限 |
| `src/internal/container/container.ts` | 新增 streamRoutes 和 aspService |
| `src/client.ts` | 新增 buildAspManager 方法 |
| `src/index.ts` | 导出新增的公共 API |

---

## 六、构建与打包

### 6.1 浏览器版本构建

```typescript
// vite.config.ts 扩展

export default defineConfig({
  // ... 现有配置 ...
  
  build: {
    lib: {
      entry: {
        'index': './src/index.ts',          // Node.js 版本
        'browser': './src/browser/index.ts', // 浏览器版本
      },
      formats: ['es', 'umd'],
      name: 'wuyingSdk',
    },
  },
});
```

### 6.2 package.json 导出

```json
{
  "exports": {
    ".": {
      "import": "./dist/index.mjs",
      "require": "./dist/index.js",
      "types": "./dist/index.d.ts"
    },
    "./browser": {
      "import": "./dist/browser.mjs",
      "require": "./dist/browser.js",
      "types": "./dist/browser.d.ts"
    },
    "./model/stream": {
      "import": "./dist/model/stream.mjs",
      "require": "./dist/model/stream.js",
      "types": "./dist/model/stream.d.ts"
    }
  }
}
```

---

## 七、测试策略

### 7.1 单元测试

- StreamRoutes 单元测试
- AspService 单元测试
- AspManager 单元测试
- BrowserSession 单元测试（需要 JSDOM）

### 7.2 集成测试

- 创建流化会话流程
- 查询会话状态流程
- WebSDK 事件监听流程

### 7.3 E2E 测试

- 浏览器环境中 WebSDK 加载
- 云桌面渲染流程
- 事件触发和回调

---

## 八、注意事项

### 8.1 环境区分

| 特性 | Node.js 环境 | 浏览器环境 |
|------|-------------|-----------|
| 创建会话 | ✅ 支持 | ✅ 支持 |
| 查询状态 | ✅ 支持 | ✅ 支持 |
| 启动流化 | ❌ 不支持 | ✅ 支持 |
| 内嵌渲染 | ❌ 不支持 | ✅ 支持 |
| 事件监听 | ✅ 支持 | ✅ 支持 |

### 8.2 WebSDK 加载要求

1. 浏览器环境需要预先加载 `wuying-sdk.js`
2. 通过 `<script>` 标签或动态脚本加载
3. 检查 `window.wuyingSdk` 是否存在

### 8.3 安全考虑

1. LoginToken 不应暴露给前端，建议通过后端代理
2. 浏览器环境使用代理模式获取会话票据
3. 生产环境应使用 HTTPS

### 8.4 兼容性

1. 保持现有 API 完全向后兼容
2. 新增功能使用独立命名空间（Asp*）
3. 不修改现有 SingleAgentManager 的行为

---

## 九、实施计划

### 阶段一：基础架构（设计阶段）
- [x] 设计整体架构
- [x] 定义模型和接口
- [x] 规划文件结构

### 阶段二：核心实现
- [ ] 实现 StreamRoutes 层
- [ ] 实现 AspService 层
- [ ] 实现 AspManager 层
- [ ] 扩展 ServiceContainer
- [ ] 扩展 Client 入口

### 阶段三：CloudAPI 集成
- [ ] 实现流化 CloudAPI
- [ ] 扩展权限检查矩阵
- [ ] 添加配置支持

### 阶段四：浏览器支持
- [ ] 实现 BrowserSession 封装
- [ ] 配置浏览器版本构建
- [ ] 创建浏览器示例

### 阶段五：测试与文档
- [ ] 编写单元测试
- [ ] 编写集成测试
- [ ] 创建使用文档
- [ ] 更新 README

---

## 十、风险与缓解

| 风险 | 影响 | 缓解措施 |
|------|------|---------|
| WebSDK API 变化 | 集成失效 | 版本锁定，测试覆盖 |
| 浏览器兼容性 | 部分环境不支持 | 渐进增强，降级处理 |
| 性能问题 | 用户体验差 | 懒加载，资源优化 |
| 安全问题 | Token 泄露 | 后端代理，HTTPS |

---

## 十一、后续扩展

1. **多会话支持**：同时管理多个流化会话
2. **会话录制**：录制云桌面操作过程
3. **性能监控**：监控流化质量和延迟
4. **自适应码率**：根据网络状况调整质量
5. **移动端优化**：针对移动设备优化交互

---

**文档版本**: 1.0  
**创建时间**: 2026-04-15  
**状态**: 设计规划阶段（待评审）
