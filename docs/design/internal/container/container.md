# ServiceContainer 模块文档

> 对应源码：`internal/container/container.go`

---

## 文件概述

`container.go` 实现了 SDK 的核心服务容器 `ServiceContainer`。该容器是**依赖注入（DI）**模式的中心枢纽，负责：

1. **全局单例管理**：通过 `GetGlobalContainer()` 提供全局单例访问，避免重复创建和内存增长
2. **统一管理所有单例服务**：通过 `sync.Once` 实现延迟初始化的单例模式
3. **依赖编排**：在容器创建时完成服务间的依赖注入和配置
4. **AuthCode 凭证的热启动**：对于 AuthCode 类型的凭证，在容器初始化时立即完成令牌兑换
5. **资源生命周期管理**：通过 `Close()` 方法统一释放所有已初始化服务的资源

该容器实现了 `interfaces.Container` 接口，是 SDK 各组件获取共享服务的唯一入口。**整个应用生命周期内只有一个全局 ServiceContainer 实例**。

---

## 类型定义详解

### 1. 全局单例变量

```go
var (
    globalContainer     *ServiceContainer
    globalContainerOnce sync.Once
    globalContainerErr  error
)
```

**说明**: 使用 `sync.Once` 保证整个应用生命周期内只有一个 ServiceContainer 实例。首次调用 `GetGlobalContainer()` 时创建，后续调用直接返回该实例。

---

### 2. tokenAPIAdapter

```go
type tokenAPIAdapter struct {
    client *cloudapi.AnonymousClient
}
```

| 属性 | 说明 |
|------|------|
| 类型 | 结构体（适配器） |
| 用途 | 将 `cloudapi.AnonymousClient` 适配为 `internalauth.TokenAPI` 接口 |
| 存在原因 | 避免 auth 包直接导入 cloudapi 包，防止循环依赖 |

**字段说明：**

| 字段名 | 类型 | 说明 |
|--------|------|------|
| client | *cloudapi.AnonymousClient | 底层的 CloudAPI 匿名客户端 |

**实现的方法：**

| 方法签名 | 说明 |
|----------|------|
| `GetStsToken(ctx, authCode) (sessionId, endUserId, loginToken, err)` | 调用 `client.GetStsToken` 获取 STS 令牌，从 `resp.StsTokenModel` 中提取字段 |
| `RefreshLoginToken(ctx, clientId, sessionId, endUserId, loginToken) (string, error)` | 调用 `client.RefreshLoginToken` 刷新登录令牌，返回 `resp.LoginToken` |

---

### 2. ServiceContainer

```go
type ServiceContainer struct {
    cfg        config.Config
    credential model.Credential

    // Eagerly created (needed by auth setup).
    appstreamClient *cloudapi.AnonymousClient

    // Skill Management client for Skill APIs (eagerly created).
    skillMgmtClient *cloudapi.AnonymousClient

    // Skill Management client for Skill APIs (eagerly created).
    skillMgmtClient *cloudapi.AnonymousClient

    // Sales client for Credit/Sales APIs (eagerly created).
    salesClient *cloudapi.AnonymousClient

    // IM manager handles all IM operations.
    imManager *im.Manager

    // Routes (lazy) - OpenIMRoutes first as others depend on it
    openIMRoutesMu/openIMRoutes   sync.Mutex / *router.OpenIMRoutes
    agentRoutesMu/agentRoutes     sync.Mutex / *router.AgentRoutes
    sessionRoutesMu/sessionRoutes sync.Mutex / *router.SessionRoutes
    messageRoutesMu/messageRoutes sync.Mutex / *router.MessageRoutes
    eventRoutesMu/eventRoutes     sync.Mutex / *router.EventRoutes

    // Lazy singletons
    openimMu/openimClient/openimErr  sync.Mutex / *openim.Client / error

    _authChecker *router.AuthChecker
    logger       *slog.Logger

    svcMu/agentSvc               sync.Mutex / *service.AgentService
    skillRouterMu/skillRouter    sync.Mutex / *router.SkillRouter
    skillSvcMu/skillSvc          sync.Mutex / *service.SkillService
    creditRouterMu/creditRouter  sync.Mutex / *router.CreditRouter
    creditSvcMu/creditSvc        sync.Mutex / *service.CreditService
    modelRouterMu/modelRouter    sync.Mutex / *router.ModelRouter
    modelSvcMu/modelSvc          sync.Mutex / *service.ModelService
    cloudAPIClientMu/cloudAPIClient  sync.Mutex / *cloudapi.Client

    // StreamState for history message streaming aggregation
    streamStateMu/streamState  sync.Mutex / *model.StreamState

    // EventCenter for global event management (lazy)
    eventCenterMu/eventCenter  sync.Mutex / interfaces.EventCenter
}
```

**字段说明：**

| 字段名 | 类型 | 初始化方式 | 说明 |
|--------|------|------------|------|
| cfg | config.Config | 创建时 | SDK 配置对象 |
| credential | model.Credential | 创建时 | 认证凭据（AuthCodeCredential 或其他类型） |
| appstreamClient | *cloudapi.AnonymousClient | **急切初始化** | AppStream 匿名客户端，用于认证相关的 API 调用（令牌兑换） |
| skillMgmtClient | *cloudapi.AnonymousClient | **急切初始化** | Skill 管理匿名客户端，使用 ecd endpoint，用于所有 Skill API 调用 |
| salesClient | *cloudapi.AnonymousClient | **急切初始化** | Sales/Credit 匿名客户端，使用 Sales endpoint，用于 Credit API 调用 |
| imManager | *im.Manager | **急切初始化** | IM 管理器，处理所有即时通讯相关操作 |
| openIMRoutes | *router.OpenIMRoutes | **延迟初始化** | OpenIM 路由（初始化 IM 客户端、权限检查） |
| agentRoutes | *router.AgentRoutes | **延迟初始化** | Agent 路由（Agent 列表、状态） |
| sessionRoutes | *router.SessionRoutes | **延迟初始化** | Session 路由（创建、列表、查询） |
| messageRoutes | *router.MessageRoutes | **延迟初始化** | Message 路由（消息发送、历史、群组信息） |
| eventRoutes | *router.EventRoutes | **延迟初始化** | Event 路由（事件订阅） |
| openimClient | *openim.Client | **延迟初始化** | OpenIM 客户端实例 |
| _authChecker | *router.AuthChecker | 首次路由创建时 | 权限检查器，所有 split routes 共享 |
| logger | *slog.Logger | 首次路由创建时 | 路由层日志记录器（module=router），所有 split routes 共享 |
| agentSvc | *service.AgentService | **延迟初始化** | Agent 服务，封装高级业务逻辑 |
| skillRouter | *router.SkillRouter | **延迟初始化** | Skill 路由器，独立于 Agent 路由 |
| skillSvc | *service.SkillService | **延迟初始化** | Skill 服务，独立于 Agent 服务 |
| creditRouter | *router.CreditRouter | **延迟初始化** | Credit 路由器，处理积分相关操作 |
| creditSvc | *service.CreditService | **延迟初始化** | Credit 服务，封装积分业务逻辑 |
| modelRouter | *router.ModelRouter | **延迟初始化** | Model 路由器，处理模型配置相关操作 |
| modelSvc | *service.ModelService | **延迟初始化** | Model 服务，封装模型配置业务逻辑 |
| cloudAPIClient | *cloudapi.Client | **延迟初始化** | AK/SK 签名的 CloudAPI 客户端，未配置 AK/SK 时为 nil |
| streamState | *model.StreamState | **延迟初始化** | 流式消息聚合状态，定义在 model 包中 |
| eventCenter | interfaces.EventCenter | **延迟初始化** | 全局事件中心，管理发布-订阅事件 |

### 初始化策略对比

| 服务 | 初始化时机 | 原因 |
|------|------------|------|
| appstreamClient | 容器创建时 | AuthCode 凭证的令牌兑换依赖此客户端 |
| skillMgmtClient | 容器创建时 | Skill API 需要使用独立的 ecd endpoint |
| imManager | 容器创建时 | 需要尽早创建以支持 IM 相关操作 |
| openimClient | 首次访问时 | 仅 AuthCode 凭证需要，且初始化成本较高（涉及网络请求和 SDK 初始化） |
| openIMRoutes | 首次访问时 | 按需创建，注入 authChecker 和 routeLogger |
| agentRoutes | 首次访问时 | 按需创建，注入 authChecker 和 routeLogger |
| sessionRoutes | 首次访问时 | 按需创建，注入 authChecker 和 routeLogger |
| messageRoutes | 首次访问时 | 按需创建，注入 authChecker 和 routeLogger |
| eventRoutes | 首次访问时 | 按需创建，注入 authChecker 和 routeLogger |
| agentSvc | 首次访问时 | 按需创建 |
| skillRouter | 首次访问时 | 按需创建，独立于 Agent 路由 |
| skillSvc | 首次访问时 | 按需创建，独立于 Agent 服务 |
| salesClient | 容器创建时 | Sales/Credit API 需要使用独立的 ecd endpoint |
| creditRouter | 首次访问时 | 按需创建，处理积分相关路由 |
| creditSvc | 首次访问时 | 按需创建，封装积分业务逻辑 |
| modelRouter | 首次访问时 | 按需创建，处理模型配置相关路由 |
| modelSvc | 首次访问时 | 按需创建，封装模型配置业务逻辑 |
| cloudAPIClient | 首次访问时 | 按需创建，AK/SK 未配置时返回 nil |
| streamState | 首次访问时 | 按需创建，使用 model.NewStreamState() |
| eventCenter | 首次访问时 | 按需创建，管理全局事件 |

---

## 方法签名和说明

### GetGlobalContainer

```go
func GetGlobalContainer(cfg config.Config, credential model.Credential) (*ServiceContainer, error)
```

| 属性 | 说明 |
|------|------|
| 功能 | 获取全局单例 ServiceContainer。首次调用时创建，后续调用返回同一实例 |
| 输入 | cfg (config.Config) - SDK 配置, credential (model.Credential) - 认证凭据 |
| 返回 | (*ServiceContainer, error) - 全局容器实例或错误 |

**全局单例行为**:
- 使用 `globalContainerOnce.Do()` 保证只初始化一次
- 首次调用的参数生效，后续调用的参数被忽略
- 线程安全，支持并发调用

---

### NewServiceContainer (已弃用)

```go
func NewServiceContainer(cfg config.Config, credential model.Credential) (*ServiceContainer, error)
```

| 属性 | 说明 |
|------|------|
| 功能 | 创建服务容器实例。**已弃用**：请使用 `GetGlobalContainer()` 获取全局单例 |
| 输入 | cfg (config.Config) - SDK 配置, credential (model.Credential) - 认证凭据 |
| 返回 | (*ServiceContainer, error) - 容器实例或错误 |

**说明**: 该方法现在只是调用内部的 `newServiceContainer()`，不再推荐直接使用。仅在需要创建多个独立容器实例的特殊场景使用（如单元测试）。

**执行流程：**

```
1. 创建 ServiceContainer 实例
   cfg = 传入的配置
   credential = 传入的凭据
   appstreamClient = cloudapi.NewAnonymousClient(cfg.AppStreamEndpoint(), cfg.Timeout())
   skillMgmtClient = cloudapi.NewAnonymousClient(cfg.SkillMgmtEndpoint(), cfg.Timeout())

2. 配置日志记录器
   cloudapiLogger = cfg.Logger().With("module", "cloudapi")
   appstreamClient.SetLogger(cloudapiLogger)
   skillMgmtClient.SetLogger(cfg.Logger().With("module", "cloudapi-skill-mgmt"))

3. 创建 IM 管理器
   imManager = im.NewManager(cfg, credential, appstreamClient)

4. 检查是否为 AuthCodeCredential
   如果是:
       adapter = &tokenAPIAdapter{client: appstreamClient}
       err = internalauth.SetupAuthCodeCredential(authCodeCred, cfg, adapter)
       如果 err != nil:
           return nil, err  // 容器创建失败
   如果不是:
       跳过（其他凭证类型不需要此时进行令牌兑换）

5. return sc, nil
```

---

### Config

```go
func (sc *ServiceContainer) Config() config.Config
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 SDK 配置对象 |
| 返回 | config.Config |

---

### Credential

```go
func (sc *ServiceContainer) Credential() model.Credential
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回认证凭据 |
| 返回 | model.Credential |

---

### AppstreamClient

```go
func (sc *ServiceContainer) AppstreamClient() *cloudapi.AnonymousClient
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 AppStream 匿名客户端（急切创建） |
| 返回 | *cloudapi.AnonymousClient |

---

### SkillMgmtClient

```go
func (sc *ServiceContainer) SkillMgmtClient() *cloudapi.AnonymousClient
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Skill 管理匿名客户端（急切创建，使用 ecd endpoint） |
| 返回 | *cloudapi.AnonymousClient |

**说明**: 独立于 AppstreamClient，使用 `cfg.SkillMgmtEndpoint()` 作为端点（默认 `https://ecd.cn-shanghai.aliyuncs.com`）。所有 Skill 相关的 API 调用通过此客户端执行。

---

### IMManager

```go
func (sc *ServiceContainer) IMManager() *im.Manager
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 IM 管理器（急切创建） |
| 返回 | *im.Manager |

---

### IMClient

```go
func (sc *ServiceContainer) IMClient() (*openim.Client, error)
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回已初始化的 IM 客户端（延迟初始化，线程安全） |
| 返回 | (*openim.Client, error) - 对于非 AuthCode 凭证，返回 (nil, nil) |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际初始化委托给 `imManager.Client()`
- 如果初始化失败，错误会被缓存，后续调用返回相同错误

---

### GetIMUserID

```go
func (sc *ServiceContainer) GetIMUserID() string
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回从 ConsumerUserGetExtToken 获取的 IM 用户 ID |
| 返回 | string |

---

### RefreshIMToken

```go
func (sc *ServiceContainer) RefreshIMToken(ctx context.Context) error
```

| 属性 | 说明 |
|------|------|
| 功能 | 刷新 IM 令牌并在令牌过期时重新登录 |
| 输入 | ctx (context.Context) - 上下文 |
| 返回 | error |
| 说明 | 由连接监听器在触发 OnUserTokenExpired 时调用 |

---

### OpenIMRoutes

```go
func (sc *ServiceContainer) OpenIMRoutes() interfaces.OpenIMRoutes
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 OpenIM 路由（延迟初始化，线程安全） |
| 返回 | interfaces.OpenIMRoutes |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `router.NewOpenIMRoutes(sc, sc.imManager, sc.authChecker(), sc.routeLogger())`
- 注入共享的 authChecker 和 routeLogger

---

### AgentRoutes

```go
func (sc *ServiceContainer) AgentRoutes() interfaces.AgentRoutes
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Agent 路由（延迟初始化，线程安全） |
| 返回 | interfaces.AgentRoutes |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `router.NewAgentRoutes(sc, sc.authChecker(), sc.routeLogger())`

---

### SessionRoutes

```go
func (sc *ServiceContainer) SessionRoutes() interfaces.SessionRoutes
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Session 路由（延迟初始化，线程安全） |
| 返回 | interfaces.SessionRoutes |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `router.NewSessionRoutes(sc, sc.authChecker(), sc.routeLogger())`

---

### MessageRoutes

```go
func (sc *ServiceContainer) MessageRoutes() interfaces.MessageRoutes
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Message 路由（延迟初始化，线程安全） |
| 返回 | interfaces.MessageRoutes |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `router.NewMessageRoutes(sc, sc.authChecker(), sc.routeLogger())`

---

### EventRoutes

```go
func (sc *ServiceContainer) EventRoutes() interfaces.EventRoutes
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Event 路由（延迟初始化，线程安全） |
| 返回 | interfaces.EventRoutes |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `router.NewEventRoutes(sc, sc.authChecker(), sc.routeLogger())`

---

### authChecker (私有)

```go
func (sc *ServiceContainer) authChecker() *router.AuthChecker
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回权限检查器（首次调用时创建，所有 split routes 共享） |
| 返回 | *router.AuthChecker |

---

### routeLogger (私有)

```go
func (sc *ServiceContainer) routeLogger() *slog.Logger
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回路由层日志记录器（首次调用时创建，module=router，所有 split routes 共享） |
| 返回 | *slog.Logger |

---

### AgentService

```go
func (sc *ServiceContainer) AgentService() interfaces.AgentService
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Agent 服务（延迟初始化，线程安全） |
| 返回 | interfaces.AgentService |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `service.NewAgentService(sc)`

---

### SkillRouter

```go
func (sc *ServiceContainer) SkillRouter() interfaces.SkillRouter
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Skill 路由器（延迟初始化，线程安全） |
| 返回 | interfaces.SkillRouter |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `router.NewSkillRouter(sc)`
- 与 Agent 路由组（AgentRoutes/SessionRoutes/MessageRoutes/EventRoutes/OpenIMRoutes）完全独立

---

### SkillService

```go
func (sc *ServiceContainer) SkillService() interfaces.SkillService
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Skill 服务（延迟初始化，线程安全） |
| 返回 | interfaces.SkillService |

---

### SalesClient

```go
func (sc *ServiceContainer) SalesClient() *cloudapi.AnonymousClient
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Sales/Credit 匿名客户端（急切创建，使用 Sales endpoint） |
| 返回 | *cloudapi.AnonymousClient |

---

### CreditRouter

```go
func (sc *ServiceContainer) CreditRouter() interfaces.CreditRouter
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Credit 路由器（延迟初始化，线程安全） |
| 返回 | interfaces.CreditRouter |

---

### CreditService

```go
func (sc *ServiceContainer) CreditService() interfaces.CreditService
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Credit 服务（延迟初始化，线程安全） |
| 返回 | interfaces.CreditService |

---

### CloudAPIClient

```go
func (sc *ServiceContainer) CloudAPIClient() *cloudapi.Client
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 AK/SK 签名的 CloudAPI 客户端（延迟初始化，未配置 AK/SK 时返回 nil） |
| 返回 | *cloudapi.Client |

---

### ModelRouter

```go
func (sc *ServiceContainer) ModelRouter() interfaces.ModelRouter
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Model 路由器（延迟初始化，线程安全） |
| 返回 | interfaces.ModelRouter |

---

### ModelService

```go
func (sc *ServiceContainer) ModelService() interfaces.ModelService
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 Model 服务（延迟初始化，线程安全） |
| 返回 | interfaces.ModelService |

---

### EventCenter

```go
func (sc *ServiceContainer) EventCenter() interfaces.EventCenter
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回全局事件中心（延迟初始化，线程安全） |
| 返回 | interfaces.EventCenter |

---

### StreamState

```go
func (sc *ServiceContainer) StreamState() *model.StreamState
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回流式消息聚合状态（延迟初始化，线程安全） |
| 返回 | *model.StreamState |

**实现细节：**
- 使用 `sync.Once` 保证只初始化一次
- 实际创建 `model.NewStreamState()`
- StreamState 定义在 `model` 包中（从 service 包迁移而来）

---

### Close

```go
func (sc *ServiceContainer) Close() error
```

| 属性 | 说明 |
|------|------|
| 功能 | 释放所有已初始化服务的资源 |
| 返回 | error |

**释放逻辑：**

```
1. 检查 skillSvc 是否已初始化（不为 nil）
   如果是:
       skillSvc.Close()  // 关闭 SkillService，停止 TaskPoller

2. 检查 credential 是否为 AuthCodeCredential
   如果是:
       authCodeCred.StopAutoRefresh()  // 停止令牌自动刷新

3. 检查 openimClient 是否已初始化（不为 nil）
   如果是:
       openimClient.Close(context.Background())  // 关闭 IM 客户端

4. return nil
```

---

## 依赖注入流程

### 容器创建时的依赖注入

```
                     ┌─────────────────┐
                     │   config.Config │
                     │  (SDK 配置)      │
                     └────────┬────────┘
                              │
                     ┌────────▼────────┐
                     │   Credential    │
                     │ (认证凭据)       │
                     └────────┬────────┘
                              │
              ┌───────────────┼───────────────┐
              │               │               │
    ┌─────────▼──────┐ ┌──────▼──────┐ ┌──────▼──────┐
    │AnonymousClient │ │ IM Manager  │ │AuthCodeSetup│
    │ (急切创建)      │ │ (急切创建)   │ │ (条件创建)   │
    └────────┬───────┘ └──────┬──────┘ └──────┬──────┘
             │                │               │
             │         ┌──────▼──────┐        │
             │         │OpenIM Client│        │
             │         │ (延迟创建)   │        │
             │         └─────────────┘        │
             │                                │
     ┌───────┼────────┐              ┌────────▼──────┐
     │       │        │              │ TokenAPI      │
     │       │        │              │ (适配器)       │
     ▼       ▼        ▼              └───────────────┘
 ┌────────┐┌──────┐┌────────┐
 │Split   ││Skill ││ Skill  │
 │Routes  ││Router││Service │
 │(延迟)   ││(延迟) ││ (延迟)  │
 └───┬────┘└──────┘└────────┘
     │
     │  AgentRoutes / SessionRoutes /
     │  MessageRoutes / EventRoutes /
     │  OpenIMRoutes
     │  (共享 authChecker + routeLogger)
     │
 ┌───▼────────┐  ┌────────────┐
 │Agent Service│  │StreamState │
 │ (延迟创建)   │  │(model 包)  │
 └─────────────┘  └────────────┘
```

### tokenAPIAdapter 的作用

```
cloudapi.AnonymousClient          internalauth.TokenAPI
┌─────────────────────┐          ┌──────────────────────┐
│ GetStsToken(req)    │          │ GetStsToken(authCode)│
│   -> *Response      │          │   -> (sid,uid,tk,err)│
│ RefreshLoginToken() │          │ RefreshLoginToken()  │
│   -> *Response      │          │   -> (token, err)    │
└─────────────────────┘          └──────────────────────┘
            ▲                              ▲
            │         适配                 │
            └─────────┬───────────────────┘
                      │
          ┌───────────▼───────────┐
          │   tokenAPIAdapter     │
          │                       │
          │ GetStsToken(authCode) │───调用──> client.GetStsToken(req)
          │   提取响应字段         │           从 StsTokenModel 提取
          │                       │
          │ RefreshLoginToken()   │───调用──> client.RefreshLoginToken(req)
          │   提取响应字段         │           返回 resp.LoginToken
          └───────────────────────┘
```

---

## 生命周期管理

### 创建阶段

```go
container, err := container.NewServiceContainer(cfg, credential)
// 内部完成:
//   1. 创建 AnonymousClient (appstreamClient)
//   2. 创建 IM Manager
//   3. 如果是 AuthCodeCredential:
//      - 创建 tokenAPIAdapter
//      - 调用 SetupAuthCodeCredential 完成令牌兑换和自动刷新启动
```

### 使用阶段

```
用户代码
  │
  ├── container.Config()          --> 获取配置
  ├── container.Credential()      --> 获取凭据
  ├── container.AppstreamClient() --> 获取 CloudAPI 客户端（已存在）
  ├── container.IMManager()       --> 获取 IM 管理器（已存在）
  ├── container.IMClient()        --> 获取/创建 IM 客户端（延迟）
  ├── container.GetIMUserID()     --> 获取 IM 用户 ID
  ├── container.RefreshIMToken()  --> 刷新 IM 令牌
  ├── container.AgentRoutes()     --> 获取/创建 Agent 路由（延迟）
  ├── container.SessionRoutes()   --> 获取/创建 Session 路由（延迟）
  ├── container.MessageRoutes()   --> 获取/创建 Message 路由（延迟）
  ├── container.EventRoutes()     --> 获取/创建 Event 路由（延迟）
  ├── container.OpenIMRoutes()    --> 获取/创建 OpenIM 路由（延迟）
  ├── container.AgentService()    --> 获取/创建 Agent 服务（延迟）
  ├── container.SkillRouter()     --> 获取/创建 Skill 路由（延迟）
  ├── container.SkillService()    --> 获取/创建 Skill 服务（延迟）
  ├── container.SalesClient()     --> 获取 Sales 客户端（已存在）
  ├── container.CreditRouter()    --> 获取/创建 Credit 路由（延迟）
  ├── container.CreditService()   --> 获取/创建 Credit 服务（延迟）
  ├── container.ModelRouter()     --> 获取/创建 Model 路由（延迟）
  ├── container.ModelService()    --> 获取/创建 Model 服务（延迟）
  ├── container.CloudAPIClient()  --> 获取/创建 AK/SK 客户端（延迟）
  ├── container.EventCenter()     --> 获取/创建事件中心（延迟）
  └── container.StreamState()     --> 获取/创建 StreamState（延迟）
```

### 销毁阶段

```go
container.Close()
// 内部完成:
//   1. 如果 SkillService 已初始化: 关闭 SkillService（停止 TaskPoller）
//   2. 如果是 AuthCodeCredential: 停止令牌自动刷新
//   3. 如果 OpenIM Client 已初始化: 关闭 IM 客户端
```

---

## 伪代码示例

### 完整生命周期

```
// ========== 创建阶段 ==========
cfg = LoadConfig()                          // 加载配置
credential = NewAuthCodeCredential(code)    // 创建凭据

container = NewServiceContainer(cfg, credential)
    |
    +-- sc.cfg = cfg
    +-- sc.credential = credential
    +-- sc.appstreamClient = NewAnonymousClient(
    |       cfg.AppStreamEndpoint(), cfg.Timeout())
    |
    +-- cloudapiLogger = cfg.Logger().With("module", "cloudapi")
    +-- sc.appstreamClient.SetLogger(cloudapiLogger)
    |
    +-- sc.imManager = im.NewManager(cfg, credential, sc.appstreamClient)
    |
    +-- if credential is AuthCodeCredential:
    |       adapter = &tokenAPIAdapter{client: sc.appstreamClient}
    |       err = SetupAuthCodeCredential(credential, cfg, adapter)
    |           |
    |           +-- 注入 logger, 配置刷新间隔
    |           +-- 配置 tokenRefresher 回调
    |           +-- 配置 refreshFunc 回调
    |           +-- StartAutoRefresh() --> 启动后台刷新
    |
    +-- return sc, nil

// ========== 使用阶段 ==========

// 获取配置
config = container.Config()

// 获取 IM 客户端（首次调用触发初始化）
imClient, err = container.IMClient()
    |
    +-- openimOnce.Do(
    |       openimClient, openimErr = imManager.Client()
    |           |
    |           +-- 检查是否为 AuthCodeCredential
    |           +-- 检查凭证是否就绪 (sessionId != "" && !isExpired)
    |           +-- 获取 SessionId 和 LoginToken
    |           +-- initialize(sessionId, loginToken)
    |               |
    |               +-- apiClient.ConsumerUserGetExtToken()
    |               |       --> 获取 IM Token, API Endpoint, WS Endpoint
    |               |
    |               +-- 归一化端点 (添加 https:// / wss:// 前缀)
    |               +-- os.MkdirAll(cfg.IMDataDir()) --> 创建数据目录
    |               +-- openim.NewClient(cfg, apiEndpoint, wsEndpoint)
    |               +-- oiClient.Init() --> 初始化 IM SDK
    |               +-- oiClient.Login(userId, token) --> 登录 IM
    |
    +-- return openimClient, openimErr
    )

// 获取 Agent 服务（首次调用触发初始化）
agentService = container.AgentService()
    |
    +-- svcOnce.Do(
    |       agentSvc = service.NewAgentService(sc)
    |   )
    +-- return agentSvc

// 获取 Agent 路由（首次调用触发初始化，其他 split routes 类似）
agentRoutes = container.AgentRoutes()
    |
    +-- agentRoutesOnce.Do(
    |       agentRoutes = router.NewAgentRoutes(sc, sc.authChecker(), sc.routeLogger())
    |   )
    +-- return agentRoutes

// 获取 StreamState（首次调用触发初始化）
streamState = container.StreamState()
    |
    +-- streamStateOnce.Do(
    |       streamState = model.NewStreamState()
    |   )
    +-- return streamState

// 刷新 IM 令牌（当收到 TokenExpired 事件时）
container.RefreshIMToken(ctx)
    |
    +-- imManager.RefreshToken(ctx)
        |
        +-- 从 AuthCodeCredential 获取 sessionId 和 loginToken
        +-- apiClient.ConsumerUserGetExtToken() --> 获取新 IM Token
        +-- 更新 imUserID
        +-- imClient.ReLogin(newUserId, newToken) --> 重新登录

// ========== 销毁阶段 ==========
container.Close()
    |
    +-- if skillSvc != nil:
    |       skillSvc.Close()
    |           |
    |           +-- taskPoller.Stop() --> 停止轮询 goroutine
    |
    +-- if credential is AuthCodeCredential:
    |       credential.StopAutoRefresh()
    |           |
    |           +-- close(stopCh) --> 退出自动刷新循环
    |
    +-- if openimClient != nil:
    |       openimClient.Close(ctx)
    |
    +-- return nil
```

### sync.Once 延迟初始化模式

```
// 线程安全的延迟初始化
func (sc *ServiceContainer) SomeLazyService() *SomeType {
    sc.someOnce.Do(func() {
        // 这个函数只会被执行一次，即使多个 goroutine 同时调用
        sc.someService = createSomeService(sc)
    })
    return sc.someService
}

// 并发场景示例:
// Goroutine A ---+
//                +--> SomeLazyService() --> someOnce.Do(...) --> 创建服务（仅一次）
// Goroutine B ---+                        --> 返回已创建的服务
// Goroutine C ---+
```

---

## 线程安全说明

`ServiceContainer` 是**线程安全**的，具体表现如下：

| 操作 | 线程安全机制 | 说明 |
|------|-------------|------|
| Config() | 无锁 | 只读访问，配置在创建后不变 |
| Credential() | 无锁 | 只读访问，凭据在创建后不变 |
| AppstreamClient() | 无锁 | 急切初始化，创建后不会变更 |
| IMManager() | 无锁 | 急切初始化，创建后不会变更 |
| IMClient() | `sync.Once` | 保证只初始化一次，并发安全 |
| AgentRoutes() | `sync.Once` | 保证只初始化一次，并发安全 |
| SessionRoutes() | `sync.Once` | 保证只初始化一次，并发安全 |
| MessageRoutes() | `sync.Once` | 保证只初始化一次，并发安全 |
| EventRoutes() | `sync.Once` | 保证只初始化一次，并发安全 |
| OpenIMRoutes() | `sync.Once` | 保证只初始化一次，并发安全 |
| AgentService() | `sync.Once` | 保证只初始化一次，并发安全 |
| SkillRouter() | `sync.Once` | 保证只初始化一次，并发安全 |
| SkillService() | `sync.Once` | 保证只初始化一次，并发安全 |
| StreamState() | `sync.Once` | 保证只初始化一次，并发安全 |
| Close() | 无显式锁 | 检查字段是否为 nil，关闭非空资源（按 SkillService → Auth → IM 顺序） |

**sync.Once 保证：**
- 即使在多个 goroutine 同时调用 `IMClient()` 的情况下，内部的初始化函数也只会执行一次
- 所有 goroutine 都会看到相同的初始化结果（或相同的错误）
- `sync.Once` 内部使用原子操作和互斥锁，不需要外部同步

---

## 注意事项

1. **AuthCode 凭证的急切初始化**：AuthCodeCredential 在容器创建时就会完成令牌兑换。如果兑换失败（如 AuthCode 无效或过期），`NewServiceContainer` 将返回错误，容器不会被创建

2. **非 AuthCode 凭证的 IM 客户端**：对于非 AuthCode 类型的凭据，`IMClient()` 返回 `(nil, nil)`，调用方需要处理 nil 返回值

3. **sync.Once 的错误缓存**：`IMClient()` 如果初始化失败，错误会被缓存在 `openimErr` 中，后续调用将返回相同的错误而不会重试。这意味着初始化失败是永久性的，需要重新创建容器

4. **Close 幂等性**：`Close()` 方法检查字段是否为 nil 后才调用关闭，多次调用是安全的。关闭顺序为：SkillService → AuthCodeCredential → OpenIM Client。但 `StopAutoRefresh()` 关闭已关闭的 channel 会导致 panic，所以确保 AuthCodeCredential 的 `StopAutoRefresh()` 只被调用一次

5. **容器不可复用**：一旦调用 `Close()`，容器中的资源将被释放，不应继续使用。需要创建新的容器实例

6. **依赖顺序**：
   - `appstreamClient` 必须在 `imManager` 之前创建
   - AuthCode 凭证的 setup 必须在 `appstreamClient` 创建之后
   - 延迟初始化的服务可以在任何时候按需创建

7. **adapter 模式避免循环依赖**：
   ```
   auth 包 需要 TokenAPI 接口
   container 包 实现 tokenAPIAdapter 适配器
   cloudapi 包 被 container 导入
   
   auth <--(接口)--> container <--(实现)--> cloudapi
   
   这样避免了 auth --> cloudapi 的直接依赖
   ```

8. **日志模块标签**：appstreamClient 的日志记录器被添加了 `"module", "cloudapi"` 标签，便于在日志中区分不同模块的输出
