# AspManager 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-nodejs/src/manager/asp-manager.ts`

`AspManager`（Application Streaming Platform Manager）提供了无影云桌面/云应用的流化会话管理能力。它是 SDK 的高层 API，适用于需要在浏览器中嵌入云桌面或云应用流化渲染的场景。

**核心能力**:
1. 获取当前流化会话信息
2. 启动 ASP 流化会话（仅浏览器环境）
3. 停止流化会话并释放资源
4. 通过静态工厂方法构建并初始化

与 `AgentManager` 不同，`AspManager` 专注于流化渲染的会话管理，不涉及 Agent 或 IM 消息。它通过 Service 层 → Router 层 → WebSdkClient 的分层架构完成流化渲染的启动和停止。

---

## 类型定义

### AspStreamOpenType

```typescript
type AspStreamOpenType = 'inline' | 'newTab';
```

| 值 | 说明 |
|------|------|
| 'inline' | 内嵌模式，在指定 DOM 容器中渲染（默认） |
| 'newTab' | 新标签页模式，在浏览器新标签页中打开 |

---

### StartAspStreamRequest

```typescript
interface StartAspStreamRequest {
  containerElementId?: string;
  resourceId: string;
  streamType?: AspStreamType;
  regionId?: string;
  openType?: AspStreamOpenType;
  containerUrl?: string;
  width?: string;
  height?: string;
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| containerElementId | string | inline 模式必填 | - | DOM 容器元素 ID，inline 模式下流化画面将渲染到该元素内 |
| resourceId | string | **是** | - | 云资源 ID（桌面 ID 或应用 ID） |
| streamType | AspStreamType | 否 | 'desktop' | 流化类型，桌面或应用 |
| regionId | string | 否 | 'cn-shanghai' | 区域 ID |
| openType | AspStreamOpenType | 否 | 'inline' | 打开方式 |
| containerUrl | string | 否 | SDK 内置模板 | 自定义 container.html 的 URL |
| width | string | 否 | '100%' | 渲染宽度（仅 inline 模式） |
| height | string | 否 | '100%' | 渲染高度（仅 inline 模式） |

**说明**: 启动流化会话的请求参数。`resourceId` 为必填项，用于指定要流化的云资源。inline 模式下 `containerElementId` 为必填项，用于指定页面中的渲染容器。

---

### AspStreamType

```typescript
enum AspStreamType {
  Desktop = 'desktop',         // 云电脑桌面
  Application = 'application', // 云应用
}
```

| 值 | 说明 |
|------|------|
| Desktop | 云电脑桌面流化 |
| Application | 云应用流化 |

---

### AspStreamSession

```typescript
interface AspStreamSession {
  id: string;
  streamType: AspStreamType;
  status: AspStreamStatus;
  resourceId: string;
  endUserId: string;
  regionId?: string;
  startTime?: Date;
  endTime?: Date;
  errorMessage?: string;
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| id | string | 会话 ID |
| streamType | AspStreamType | 流化类型 |
| status | AspStreamStatus | 会话状态 |
| resourceId | string | 云资源 ID |
| endUserId | string | 用户 ID |
| regionId | string | 区域 ID |
| startTime | Date | 开始时间 |
| endTime | Date | 结束时间 |
| errorMessage | string | 错误信息（状态为 Error 时） |

**说明**: 描述当前流化会话的完整信息，包含会话 ID、状态、关联的云资源等。通过 `getAspStreamSession()` 获取。

---

### AspStreamStatus

```typescript
enum AspStreamStatus {
  Creating = 'creating',         // 创建中
  Connecting = 'connecting',     // 连接中
  Connected = 'connected',       // 已连接
  Disconnected = 'disconnected', // 已断开
  Error = 'error',               // 错误
}
```

| 值 | 说明 |
|------|------|
| Creating | 会话正在创建 |
| Connecting | 正在建立连接 |
| Connected | 已连接，流化画面正常渲染 |
| Disconnected | 连接已断开 |
| Error | 发生错误 |

---

### BuildAspManagerResult

```typescript
interface BuildAspManagerResult {
  manager: AspManager;
  error: Error | null;
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| manager | AspManager | 构建成功的 AspManager 实例 |
| error | Error \| null | 构建失败时的错误信息 |

**说明**: `buildAspManager` 工厂方法的返回结果类型。

---

### AspManager

```typescript
class AspManager {
  private aspService: IAspService;
  private container: Container;
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| aspService | IAspService | ASP 服务层实例，负责流化会话的具体操作 |
| container | Container | 服务容器，提供所有依赖 |

**说明**: `AspManager` 是流化会话场景下的核心管理器。所有流化操作（启动、停止、查询）均委托给 `aspService` 执行。Manager 层负责参数校验和请求映射，不直接调用底层 API。

---

## 方法说明

### getAspStreamSession()

```typescript
getAspStreamSession(): AspStreamSession | null
```

**返回值**:

| 类型 | 说明 |
|------|------|
| AspStreamSession \| null | 当前会话信息；未创建会话时返回 null |

**功能描述**: 获取当前流化会话信息。如果尚未启动流化会话，返回 `null`。

**关键流程**:
1. 委托给 `aspService.getSession()` 获取会话信息
2. 返回会话对象或 null

---

### startAspStream()

```typescript
async startAspStream(context: ExecutionContext, req: StartAspStreamRequest): Promise<void>
```

| 参数 | 类型 | 说明 |
|------|------|------|
| context | ExecutionContext | 执行上下文 |
| req | StartAspStreamRequest | 启动请求参数 |

**返回值**:

| 类型 | 说明 |
|------|------|
| Promise\<void\> | 启动完成或抛出异常 |

**功能描述**: 启动 ASP 流化会话。**仅浏览器环境可用**。通过 Service 层 → Router 层 → WebSdkClient 启动流化渲染。此方法需要在 HTML 中预先加载 Wuying 脚本。

**参数校验**:
1. `req` 不能为空，否则抛出 `"wuying: StartAspStream: req is required"`
2. `req.resourceId` 不能为空，否则抛出 `"wuying: StartAspStream: resourceId is required"`
3. inline 模式下 `req.containerElementId` 不能为空，否则抛出 `"wuying: StartAspStream: containerElementId is required for inline mode"`

**关键流程**:
1. 校验请求参数（req、resourceId、containerElementId）
2. 设置默认值（openType='inline', width='100%', height='100%'）
3. 委托给 `aspService.startAspStream(context, mappedReq)` 启动流化

**启动模式**:
- **inline 模式**（默认）: 在页面指定 DOM 容器中嵌入渲染画面，需要提供 `containerElementId`
- **newTab 模式**: 在浏览器新标签页中打开流化画面，无需 `containerElementId`

---

### stopAspStream()

```typescript
async stopAspStream(): Promise<void>
```

**返回值**:

| 类型 | 说明 |
|------|------|
| Promise\<void\> | 停止完成或抛出异常 |

**功能描述**: 停止当前的流化会话并释放资源。在浏览器环境中，会停止 WebSDK 的渲染。

**关键流程**:
1. 委托给 `aspService.stopAspStream()` 停止流化
2. 释放 WebSDK 渲染资源

---

### buildAspManager()（静态工厂方法）

```typescript
static async buildAspManager(
  context: ExecutionContext,
  container: Container,
  ...opts: CallOption[]
): Promise<AspManager | null>
```

| 参数 | 类型 | 说明 |
|------|------|------|
| context | ExecutionContext | 执行上下文 |
| container | Container | 服务容器 |
| opts | ...CallOption | 调用选项（支持 `WithAsync`） |

**返回值**:

| 类型 | 说明 |
|------|------|
| Promise\<AspManager \| null\> | 初始化完成的 AspManager；异步模式下返回 null |

**功能描述**: 创建并初始化 `AspManager`。这是 Manager 的工厂方法，支持同步和异步两种模式。

**关键流程**:
1. 从 `opts` 提取异步回调（如果存在）
2. 从容器获取 `aspService` 实例
3. 构造 AspManager 实例
4. 同步模式直接返回；异步模式通过回调返回结果

---

## 伪代码示例

### 创建 AspManager

```typescript
// 方式一：通过 Client 构建（推荐）
const aspManager = await client.buildAspManager({});

// 方式二：通过静态工厂方法构建
const aspManager = await AspManager.buildAspManager({}, container);
```

### 启动云桌面流化（inline 模式）

```typescript
await aspManager.startAspStream({}, {
  containerElementId: 'desktop-container',
  resourceId: 'ecd-xxxxx',
  streamType: AspStreamType.Desktop,
  width: '100%',
  height: '100%',
});

// 流化画面将渲染到 id="desktop-container" 的 DOM 元素中
```

### 启动云应用流化（newTab 模式）

```typescript
await aspManager.startAspStream({}, {
  resourceId: 'app-xxxxx',
  streamType: AspStreamType.Application,
  openType: 'newTab',
  regionId: 'cn-shanghai',
});

// 流化画面将在浏览器新标签页中打开
```

### 查询当前会话状态

```typescript
const session = aspManager.getAspStreamSession();

if (session) {
  print("会话ID:", session.id);
  print("流化类型:", session.streamType);
  print("会话状态:", session.status);
  print("资源ID:", session.resourceId);
} else {
  print("当前无活跃的流化会话");
}
```

### 停止流化会话

```typescript
await aspManager.stopAspStream();
print("流化会话已停止，资源已释放");
```

### 使用自定义 container.html

```typescript
await aspManager.startAspStream({}, {
  containerElementId: 'desktop-container',
  resourceId: 'ecd-xxxxx',
  containerUrl: 'https://your-cdn.com/container.html',
  streamType: AspStreamType.Desktop,
});
```

### 完整使用流程

```typescript
// 1. 初始化 SDK
const client = new WuyingSDK({
  authCode: 'your_auth_code',
});

// 2. 构建 AspManager
const aspManager = await client.buildAspManager({});

// 3. 启动流化会话（inline 模式）
await aspManager.startAspStream({}, {
  containerElementId: 'desktop-container',
  resourceId: 'ecd-xxxxx',
  streamType: AspStreamType.Desktop,
});

// 4. 查询会话状态
const session = aspManager.getAspStreamSession();
print("当前状态:", session?.status);

// 5. 停止流化会话
await aspManager.stopAspStream();
```

### 异步构建 AspManager

```typescript
AspManager.buildAspManager({}, container, WithAsync((result, error) => {
  if (error) {
    print("构建失败:", error);
    return;
  }
  const aspManager = result;
  print("AspManager 构建完成");
}));

print("构建请求已提交...");
```

---

## 架构说明

### 调用链路

```
[应用层]             [AspManager]              [AspService]              [Router 层]           [WebSdkClient]
   |                      |                          |                         |                      |
   | startAspStream()    |                          |                         |                      |
   |--------------------->|                          |                         |                      |
   |                      | 参数校验 + 映射          |                         |                      |
   |                      |------------------------->|                         |                      |
   |                      |                          | startAspStream()       |                      |
   |                      |                          |------------------------>|                      |
   |                      |                          |                         | 加载并启动流化渲染  |
   |                      |                          |                         |--------------------->|
   |                      |                          |                         |                      |
   |                      |                          |                         |<---------------------|
   |                      |                          |                         | 事件回调             |
   |                      |                          |<------------------------|                      |
   |                      |<-------------------------|                         |                      |
   |<---------------------|  启动完成                |                         |                      |
```

### 职责分层

| 层级 | 职责 |
|------|------|
| **AspManager** | 参数校验、请求映射、默认值填充 |
| **AspService** | 业务逻辑编排、错误处理、会话状态管理 |
| **Router 层** | 路由分发、协议适配 |
| **WebSdkClient** | 底层 WebSDK 交互、流化渲染 |

---

## 注意事项

1. **浏览器环境限制**: `startAspStream()` 仅在浏览器环境中可用，Node.js 环境调用将抛出异常
2. **Wuying 脚本预加载**: 启动流化前，需要在 HTML 中预先加载 Wuying 的 WebSDK 脚本
3. **参数校验严格**: `resourceId` 为必填项；inline 模式下 `containerElementId` 也为必填项
4. **默认值**: `openType` 默认 `'inline'`，`width` 和 `height` 默认 `'100%'`，`regionId` 默认 `'cn-shanghai'`
5. **单次会话**: 当前 AspManager 同一时间只支持一个活跃的流化会话，启动新会话前需先停止旧会话
6. **资源释放**: 使用完毕后应调用 `stopAspStream()` 释放流化渲染资源，避免内存泄漏
7. **服务委托**: AspManager 本身不直接调用底层 API，而是通过 `aspService` 委托给服务层执行
8. **轻量级构建**: `buildAspManager()` 构建过程轻量，仅需从容器获取 aspService 即可，无需 Agent 发现、IM 初始化等重操作
9. **Client 单例缓存**: 通过 `client.buildAspManager()` 构建时，返回缓存的单例实例，首次构建后后续调用直接返回缓存
10. **与 AgentManager 的关系**: AspManager 与 AgentManager 完全独立，分别管理流化会话和 Agent 会话，互不依赖
