# 无影 SDK - 跨语言逻辑文档与伪代码库

> 历史设计资料：本目录由 `wuying-sdk-doc/` 迁入，包含已经退役的 OpenIM、全局单例和 V1 接口。当前接入以各包 README 和 [文档导航](../README.md) 为准。原文的版本、源码路径和结论保留为历史记录；未入库的历史参考改为路径文字，不补造文件。

Go / Android / iOS 三个云管理 Manager 请阅读 [当前云管理接入](../../packages/go-sdk/docs/CLOUD_MANAGERS.md)。本目录旧的全局构建示例不能用于实例版 SDK。

Node.js 新版对客接口请阅读 [Node.js SDK API V3](../../packages/js-sdk/docs/NodeJS-SDK-API-V3.md)。本目录保留旧版跨语言设计和 V1 使用参考，不替代新版接口的签名、运行前提和迁移说明。

2026-10-16 新流式消息接入：

- [Node.js / Web 流式消息接入指南 v1](../../packages/js-sdk/docs/流式消息接入指南-v1.md)：原始事件订阅、缺包恢复和结束条件。
- [Go / AG 宿主流式消息接入指南 v1](../../packages/go-sdk/docs/流式消息接入指南-v1.md)：业务端接收、宿主发布、原子 Store 与安全重试。

> 本文档库为阿里云无影（Wuying）SDK 的完整逻辑文档和伪代码参考，描述跨语言通用的 SDK 架构和接口设计。当前覆盖 Go SDK（`wuying-sdk-go/`）和 Node.js SDK（`wuying-sdk-nodejs/`）两个实现。

## 文档版本信息

- **SDK 版本**: 1.0.0
- **文档生成日期**: 2026-04-13
- **最后更新**: 2026-04-29（新增 Credit/Model 模块，Skill 扩展）
- **对应源码**: `wuying-sdk-go/` 和 `wuying-sdk-nodejs/` 目录
- **文档总数**: 60+ 个文件（含 11 个示例代码文档）

---

## 架构更新：全局单例模式 (2026-04-17)

本次更新将 **Client** 和 **ServiceContainer** 改为**全局单例模式**，解决多次调用 `NewClient()` 导致的对象重复创建和内存增长问题。

### 核心变更

| 组件 | 变更前 | 变更后 |
|------|--------|--------|
| Client | 每次 NewClient() 创建新实例 | 全局单例，多次调用返回同一实例 |
| ServiceContainer | 每个 Client 独立创建 | 全局单例，所有 Client 共享 |
| 内部对象 | 每个 Container 独立持有 | 全局共享，避免重复 |

### 架构对比

**优化前**:
```
Client1 ──> ServiceContainer1 ──> 内部对象集1
Client2 ──> ServiceContainer2 ──> 内部对象集2
Client3 ──> ServiceContainer3 ──> 内部对象集3
```

**优化后**:
```
Client1 ──┐
Client2 ──┼──> 全局 ServiceContainer ──> 内部对象集（单例）
Client3 ──┘
```

### 使用注意

- 只有首次调用 `NewClient()` 的参数生效
- 后续调用返回同一实例，传入的参数被忽略
- 调用 `Close()` 会释放全局资源，之后不应继续使用

详细文档：[GLOBAL_SINGLETON.md](GLOBAL_SINGLETON.md)

### 架构更新：全局事件中心 (2026-04-17)

本次更新引入 **EventCenter（全局事件中心）**，实现了发布-订阅模式的事件管理架构，将所有事件（消息、连接、生命周期、会话同步、Agent状态）统一到 EventCenter。

#### 核心变更

| 组件 | 变更前 | 变更后 |
|------|--------|--------|
| 事件订阅 | 每次订阅都在OpenIM listener中添加handler | 通过EventCenter统一管理，底层只注册一次 |
| 多订阅支持 | 后一个覆盖前一个 | 所有订阅独立工作，互不干扰 |
| Unsubscribe | 空操作（no-op） | 真正移除订阅 |
| 过滤能力 | 仅支持Session/ContentType | 7种内置Filter + 自定义过滤 |
| 扩展性 | 难以扩展新事件类型 | 只需添加新Adapter即可 |
| API设计 | 分散的SetOn*回调 | 统一的EventCenter.Subscribe |

#### 架构对比

**优化前**:
```
SubscribeEvent #1 ──> OpenIM.AddOnRecvNewMessage(handler1)
SubscribeEvent #2 ──> OpenIM.AddOnRecvNewMessage(handler2)  // 覆盖handler1
SubscribeEvent #3 ──> OpenIM.AddOnRecvNewMessage(handler3)  // 覆盖handler2
结果: 只有handler3生效
```

**优化后**:
```
SubscribeEvent #1 ──┐
SubscribeEvent #2 ──┼──> EventCenter ──> OpenIM Adapter (唯一handler)
SubscribeEvent #3 ──┘                         ↓
                                       分发到3个订阅
结果: 所有订阅都生效
```

#### 使用注意

- **已移除废弃API**：`AddOnRecvNewMessage` 和 `AddOnRecvOfflineNewMessage` 已完全移除
- EventRoutes 接口签名完全不变，现有代码无需修改
- 第一次订阅时自动启动底层Adapter（延迟加载）
- 无论订阅多少次，OpenIM listener 只注册一次
- 支持灵活的过滤规则：Session、EventType、发送者、内容关键字、时间范围、自定义函数等
- 所有事件类型：消息、连接、生命周期、会话同步、Agent状态

详细文档：[EventCenter 架构](internal/eventcenter/event_center.md)

### 架构更新：Agent 在线状态订阅 (2026-04-18)

本次更新在 `getAgentList` 功能中集成 OpenIM 的用户状态订阅，自动获取并订阅 Agent 的在线状态。

#### 核心特性

| 特性 | 说明 |
|------|------|
| 自动订阅 | 获取 Agent 列表时自动调用 `SubscribeUsersStatus` |
| 一次调用 | `SubscribeUsersStatus` 返回值已包含状态列表，无需额外调用 |
| 语义化状态 | Go: `AgentStatus`（"online"/"offline"），Node.js: `AgentOnlineStatus` 枚举 |
| 优雅降级 | OpenIM API 不可用时不影响主流程，状态字段为空 |
| 实时推送 | 通过 `OnUserStatusChanged` 事件监听状态变更 |
| 架构规范 | 遵循 Router → Service 分层，权限通过 AuthChecker 控制 |

#### 架构设计

**调用链路**:
```
AgentManager.ListAgents()
  → AgentService.EnrichAgentStatus()
    → AgentRoutes.EnrichAgentStatus()
      → OpenIMRoutes.EnrichAgentStatus()
        → OpenIMRoutes.InitOpenIMClient()  // 权限检查
          → imClient.SubscribeUsersStatus()  // 一次调用完成
```

**状态值映射**:
- OpenIM 返回：`status: 0` = 离线，`status: 1` = 在线
- Go 版本：转换为 `AgentStatusOffline` / `AgentStatusOnline`
- Node.js 版本：转换为 `AgentOnlineStatus.Offline` / `AgentOnlineStatus.Online`

#### 参考实现

- 参考 eds-jvs-fe 项目中的 OpenIM 状态订阅实现
- 使用 `subscribeUsersStatus` 一次性完成订阅和状态获取
- 通过 `setUserListener` 监听 `onUserStatusChanged` 事件实现实时更新

#### 使用示例

```go
// Go 版本
agents := manager.ListAgents(ctx, &GetAgentListRequest{...})
for _, agent := range agents.Agents {
    fmt.Printf("Agent %s: %s\n", agent.Name, agent.Status)
    // 输出: Agent xxx: online 或 offline
}
```

```typescript
// Node.js 版本
const agents = await agentManager.listAgents({ pageNum: 1, pageSize: 10 });
agents.forEach(agent => {
    console.log(`Agent ${agent.name}: ${agent.onlineStatus}`);
    // 输出: Agent xxx: online 或 offline
});
```

详细文档：
- [Agent 数据模型](model/agent.md) - 新增 Status 和 OnlineStatus 字段
- [OpenIM User 模块](internal/integrate/openim/user.md) - 新增 SubscribeUsersStatus 方法
- [Agent Routes](internal/router/agent_routes.md) - 新增 EnrichAgentStatus 方法
- [OpenIM Routes](internal/router/openim_routes.md) - 新增 EnrichAgentStatus 方法

---

## 目录导航

### 1. 根目录

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `client.go` | [client.md](client.md) | SDK 主入口点，**全局单例**，Client 结构体和 NewClient 构造函数 |

### 2. 数据模型层 (model/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `agent.go` | [model/agent.md](model/agent.md) | Agent 实例数据模型 |
| `message.go` | [model/message.md](model/message.md) | 消息、事件、回调类型定义 |
| `session.go` | [model/session.md](model/session.md) | 会话和群组信息模型 |
| `credential.go` | [model/credential.md](model/credential.md) | 认证凭证接口和类型 |
| `errors.go` | [model/errors.md](model/errors.md) | SDK 错误类型体系 |
| `skill.go` | [model/skill.md](model/skill.md) | Skill 数据模型 |
| `credit.go` | [model/credit.md](model/credit.md) | Credit（积分）数据模型 |

### 3. 配置模块 (config/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `config.go` | [config/config.md](config/config.md) | 用户配置与内部配置合并逻辑 |

### 4. 内部模块 (internal/)

#### 4.1 追踪模块 (trace/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `trace.go` | [internal/trace/trace.md](internal/trace/trace.md) | 上下文追踪和 Trace ID 管理 |

#### 4.2 错误码定义 (errors/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `codes.go` | [internal/errors/codes.md](internal/errors/codes.md) | 错误码常量定义和消息映射 |

#### 4.3 认证模块 (auth/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `auth_code.go` | [internal/auth/auth_code.md](internal/auth/auth_code.md) | AuthCode 凭证实现，令牌自动刷新 |

#### 4.4 服务容器 (container/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `container.go` | [internal/container/container.md](internal/container/container.md) | 服务容器，**全局单例**，依赖管理和懒加载 |

#### 4.5 IM 管理器 (im/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `manager.go` | [internal/im/manager.md](internal/im/manager.md) | IM 初始化和令牌刷新管理器 |

#### 4.6 云服务 API 集成 (integrate/cloudapi/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `types.go` | [internal/integrate/cloudapi/types.md](internal/integrate/cloudapi/types.md) | 所有请求/响应类型定义 |
| `client.go` | [internal/integrate/cloudapi/client.md](internal/integrate/cloudapi/client.md) | POP RPC 客户端（AK/SK 签名） |
| `anonymous_client.go` | [internal/integrate/cloudapi/anonymous_client.md](internal/integrate/cloudapi/anonymous_client.md) | 匿名客户端（无需 AK/SK） |
| `pop_signer.go` | [internal/integrate/cloudapi/pop_signer.md](internal/integrate/cloudapi/pop_signer.md) | 阿里云 POP V1 签名算法 |
| `error_wrap.go` | [internal/integrate/cloudapi/error_wrap.md](internal/integrate/cloudapi/error_wrap.md) | 错误包装工具函数 |
| `auth_api.go` | [internal/integrate/cloudapi/auth_api.md](internal/integrate/cloudapi/auth_api.md) | 认证相关 API（GetAuthCode, GetStsToken 等） |
| `agent_api.go` | [internal/integrate/cloudapi/agent_api.md](internal/integrate/cloudapi/agent_api.md) | Agent 相关 API（CreateAgentIMGroup, ListAgentInstances） |
| `config_api.go` | [internal/integrate/cloudapi/config_api.md](internal/integrate/cloudapi/config_api.md) | 配置相关 API（DescribeWuyingSdkConfig） |
| `credit_api.go` | [internal/integrate/cloudapi/credit_api.md](internal/integrate/cloudapi/credit_api.md) | Credit 积分 API（ecd::2020-10-02） |

#### 4.7 OpenIM 集成 (integrate/openim/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `client.go` | [internal/integrate/openim/client.md](internal/integrate/openim/client.md) | IM 客户端封装，初始化/登录/重连 |
| `message.go` | [internal/integrate/openim/message.md](internal/integrate/openim/message.md) | 消息发送和历史记录 |
| `group.go` | [internal/integrate/openim/group.md](internal/integrate/openim/group.md) | 群组操作（加入、查询） |
| `user.go` | [internal/integrate/openim/user.md](internal/integrate/openim/user.md) | 用户信息查询 |
| `listener.go` | [internal/integrate/openim/listener.md](internal/integrate/openim/listener.md) | 连接/消息/会话监听器 |

#### 4.8 接口定义 (interfaces/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `interfaces.go` | [internal/interfaces/interfaces.md](internal/interfaces/interfaces.md) | 核心接口定义（Container, AgentRoutes/SessionRoutes/MessageRoutes/EventRoutes/OpenIMRoutes, SkillRouter, CreditRouter, ModelRouter, AgentService, SkillService, CreditService, ModelService） |

#### 4.9 服务层 (service/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `agent_service.go` | [internal/service/agent_service.md](internal/service/agent_service.md) | Agent 业务逻辑层，重试和事件订阅 |
| `stream_handler.go` | [internal/service/stream_handler.md](internal/service/stream_handler.md) | 流式消息聚合处理 |
| `retry.go` | [internal/service/retry.md](internal/service/retry.md) | 指数退避重试逻辑 |
| `error_handler.go` | [internal/service/error_handler.md](internal/service/error_handler.md) | 错误分类和转换 |
| `skill_service.go` | [internal/service/skill_service.md](internal/service/skill_service.md) | Skill 服务层，重试和错误处理 |
| `credit_service.go` | [internal/service/credit_service.md](internal/service/credit_service.md) | Credit 服务层，带重试的积分查询 |
| `task_poller.go` | [internal/service/task_poller.md](internal/service/task_poller.md) | 全局任务轮询器，统一处理异步操作任务状态查询 |

#### 4.10 路由层 (router/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `capability_router.go` | `internal/router/capability_router.md`（历史文件未入库） | 能力路由器（已拆分为 split routes） |
| `agent_routes.go` | [internal/router/agent_routes.md](internal/router/agent_routes.md) | Agent 相关路由（列表、状态） |
| `session_routes.go` | [internal/router/session_routes.md](internal/router/session_routes.md) | 会话路由（创建、列表） |
| `message_routes.go` | [internal/router/message_routes.md](internal/router/message_routes.md) | 消息路由（发送、历史） |
| `event_routes.go` | [internal/router/event_routes.md](internal/router/event_routes.md) | 事件订阅路由 |
| `auth_checker.go` | [internal/router/auth_checker.md](internal/router/auth_checker.md) | 权限检查器 |
| `openim_adapter.go` | `internal/router/openim_adapter.md`（历史文件未入库） | OpenIM 客户端适配器 |
| `skill_routes.go` | [internal/router/skill_routes.md](internal/router/skill_routes.md) | Skill 路由层 |
| `credit_routes.go` | [internal/router/credit_routes.md](internal/router/credit_routes.md) | Credit 路由层 |

### 5. 管理器层 (manager/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `types.go` | [manager/types.md](manager/types.md) | 请求/响应类型定义 |
| `call_options.go` | [manager/call_options.md](manager/call_options.md) | 调用选项（同步/异步模式） |
| `single_agent_manager.go` | [manager/single_agent_manager.md](manager/single_agent_manager.md) | 单 Agent 管理器，简化交互 API |
| `agent_manager.go` | [manager/agent_manager.md](manager/agent_manager.md) | 多 Agent 管理器，统一多会话管理 API |
| `skill_manager.go` | [manager/skill_manager.md](manager/skill_manager.md) | Skill 管理器，Manager 层 6 个对外 API（含技能授权/安装/卸载） |

### 6. 移动端接口 (mobile/)

| 文件 | 文档链接 | 说明 |
|------|----------|------|
| `wuying_sdk.go` | [mobile/wuying_sdk.md](mobile/wuying_sdk.md) | gomobile 绑定，SDK 初始化和配置 |
| `single_agent.go` | [mobile/single_agent.md](mobile/single_agent.md) | gomobile 兼容的单 Agent 管理器 |

---

## SDK 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                      移动端层 (mobile/)                      │
│               gomobile 兼容的 API 封装                        │
└──────────────────────┬──────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────────┐
│                    管理器层 (manager/)                        │
│           SingleAgentManager - 简化的 Agent 交互 API          │
└──────────────────────┬──────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────────┐
│                    服务层 (service/)                          │
│   AgentService - 业务逻辑、重试、流式处理、错误分类            │
└──────────────────────┬──────────────────────────────────────┘
                       │
┌──────────────────────▼──────────────────────────────────────┐
│                    路由层 (router/)                           │
│   AgentRoutes/SessionRoutes/MessageRoutes/EventRoutes/       │
│   OpenIMRoutes + SkillRouter/CreditRouter/ModelRouter         │
└──────────────┬───────────────────────────┬──────────────────┘
               │                           │
┌──────────────▼──────────────┐  ┌─────────▼──────────────────┐
│   云服务 API (cloudapi/)    │  │   OpenIM 集成 (openim/)    │
│  - POP RPC 签名             │  │  - IM SDK 封装              │
│  - 匿名 API 调用            │  │  - 消息/群组/用户操作       │
│  - 认证/Agent/配置 API      │  │  - 监听器和回调             │
└─────────────────────────────┘  └────────────────────────────┘
```

---

## 核心流程

### 1. 客户端初始化流程

```
用户调用 NewClient(ClientOptions{AuthCode: "xxx"})
  ↓
创建 AuthCodeCredential
  ↓
创建 ServiceContainer
  ↓
  ├─ 创建 AnonymousClient (云服务 API)
  ├─ 创建 IM Manager
  └─ 设置 AuthCodeCredential 的令牌刷新器
       ↓
  自动兑换 AuthCode → LoginToken
       ↓
  启动后台令牌刷新循环
```

### 2. 发送消息流程

```
SingleAgentManager.SendTextMessage(content)
  ↓
AgentService.SendTextMessage(sessionID, content)
  ↓
  └─ 重试包装 (Retryer.Do)
       ↓
MessageRoutes.SendTextMessage(sessionID, content)
  ↓
  ├─ 权限检查 (AuthChecker.Check)
  └─ 初始化 OpenIM 客户端 (如果需要)
       ↓
OpenIM Client.SendTextMessage("", groupID, content)
  ↓
  └─ 调用 OpenIM SDK 发送消息
```

### 3. 接收消息（流式）流程

```
OpenIM 推送新消息
  ↓
advancedMsgListener.OnRecvNewMessage(msgJSON)
  ↓
EventRoutes.SubscribeEvent 的回调
  ↓
  └─ 过滤会话 ID 和消息类型
       ↓
AgentService.SubscribeEvent 的回调
  ↓
  └─ streamHandler.ProcessMessage(msgJSON)
       ├─ 解析流式元数据 (ex 字段)
       ├─ 计算增量内容
       └─ 返回 (incremental, isStreaming, isFinal)
            ↓
  构造 Event 对象
       ↓
用户回调函数接收 Event
```

---

## 文档使用指南

### 对于 AI 翻译任务

1. **阅读顺序**: 建议从数据模型层开始（model/），然后是配置（config/），再到内部模块（internal/）
2. **类型映射**: 每个文档都有详细的类型定义和字段说明，可以直接映射到目标语言
3. **方法转换**: 伪代码示例展示了核心逻辑，可以照此实现
4. **注意事项**: 每个文档末尾都有重要的边界条件和设计决策说明

### 对于手动开发

1. **API 参考**: cloudapi/ 目录下的文档包含所有阿里云 API 的调用细节
2. **错误处理**: model/errors.md 和 internal/errors/codes.md 提供完整的错误码体系
3. **集成指南**: openim/ 目录详细说明如何与 OpenIM SDK 集成

---

## 关键设计模式

| 模式 | 应用位置 | 说明 |
|------|----------|------|
| 依赖注入 | ServiceContainer | 所有服务通过容器获取依赖 |
| 适配器模式 | tokenAPIAdapter, openIMClientAdapter | 避免循环依赖，统一接口 |
| 懒加载 | Split Routes, StreamState, ServiceContainer | sync.Once 实现线程安全的单例 |
| 重试模式 | Retryer | 指数退避 + 抖动 |
| 事件驱动 | SubscribeEvent | 回调机制处理异步消息 |
| 流式聚合 | streamHandler | 增量内容输出，维护流状态 |

---

## 错误码体系

| 范围 | 类别 | 示例 |
|------|------|------|
| 1000-1999 | SDK Core | 1000 内部错误, 1002 未初始化 |
| 2000-2999 | 认证 | 2000 认证失败, 2001 Token 过期 |
| 3000-3999 | 网络/传输 | 3000 网络错误, 3001 超时 |
| 4000-4999 | IM | 4000 IM 初始化失败, 4005 IM 未就绪 |
| 5000-5999 | Agent/业务 | 5000 Agent 不存在, 5002 群组不存在 |
| 6000-6999 | 配置 | 6000 配置无效, 6001 配置缺失 |
| 9000-9999 | 未知 | 9000 未知错误 |

---

## 更新日志

| 日期 | 变更说明 |
|------|----------|
| 2026-04-29 | **Credit/Model 模块新增**：新增 ModelManager 管理器；CreditService、ModelService 服务层；CreditRouter、ModelRouter 路由层；Credit/Model CloudAPI 集成。SkillManager 扩展 3 个新方法（ListAgentAuthedSkills、EntInstallSkills、EntUninstallSkills）。新增 model/credit.go、model/model_config.go 数据模型。积分相关方法已合并到 AgentManager |
| 2026-04-18 | **Agent 在线状态订阅**：在 `getAgentList` 中集成 OpenIM 状态订阅，自动获取 Agent 在线状态。新增 `SubscribeUsersStatus` API、`EnrichAgentStatus` 方法、用户状态监听器。优化架构：遵循 Router → Service 分层，权限通过 AuthChecker 控制。支持优雅降级（API 不可用时不影响主流程）。参考 eds-jvs-fe 实现 |
| 2026-04-17 | **全局单例优化**：Client 和 ServiceContainer 改为全局单例，避免内存增长。新增 `GetGlobalContainer()` 方法，`NewServiceContainer()` 标记为已弃用 |
| 2026-04-13 | 初始版本，生成全部 42 个文件的文档 |

---

## 许可证

本文档与无影 SDK 源码使用相同的许可证。
