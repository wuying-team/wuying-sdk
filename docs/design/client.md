# Client 模块文档

新增统一 AK/SK 入口、桌面 `create` / `wait` 及管理员→用户完整链路，以
[管理员 Client 与桌面创建](../../packages/js-sdk/docs/统一Client与桌面创建.md) 为当前合同。下文保留旧入口历史说明；
已退役 OpenIM 事件中心不由新资源等待逻辑恢复。

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/client.go`

`client.go` 是 Wuying SDK 的核心入口文件，定义了 `Client` 类型和 SDK 的初始化流程。作为 SDK 的主入口点，该文件负责：

- **全局单例管理**：Client 和 ServiceContainer 均为全局单例，避免重复创建和内存增长
- 凭证处理（支持 AuthCode 和自定义 Credential 两种方式）
- 配置合并（用户配置与内部默认配置）
- 单 Agent Manager 的构建
- Skill Manager 的构建
- Model Manager 的构建
- 资源释放

该模块是整个 SDK 的起点，所有其他功能都通过 `Client` 实例访问。**多次调用 `NewClient()` 返回同一个全局实例**。

---

## 类型定义

### 全局单例变量

```go
var (
    globalClient     *Client
    globalClientOnce sync.Once
    globalClientErr  error
)
```

**说明**: 使用 `sync.Once` 保证整个应用生命周期内只有一个 Client 实例。首次调用 `NewClient()` 时创建，后续调用直接返回该实例。

---

### Client

```go
type Client struct {
    sc            *ctr.ServiceContainer
    agentManager  *manager.AgentManager
    skillManager  *manager.SkillManager
    modelManager  *manager.ModelManager
    mu            sync.Mutex
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| sc | *ctr.ServiceContainer | 服务容器，持有所有内部服务依赖（不导出）。**全局单例** |
| agentManager | *manager.AgentManager | AgentManager 缓存单例（懒加载后缓存） |
| skillManager | *manager.SkillManager | SkillManager 缓存单例（懒加载后缓存） |
| modelManager | *manager.ModelManager | ModelManager 缓存单例（懒加载后缓存） |
| mu | sync.Mutex | 保护 manager 缓存的互斥锁 |

**说明**: SDK 的主要入口类型。通过服务容器按需加载各种服务（Agent 服务、IM 服务等）。**全局单例，多次调用 NewClient() 返回同一实例**。Manager 实例（AgentManager/SkillManager/ModelManager）采用单例缓存，首次构建后后续调用直接返回缓存实例。

---

### ClientOptions

```go
type ClientOptions struct {
    Credential interface{}
    AuthCode   string
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| Credential | interface{} | 二选一 | nil | 自定义凭证（`model.Credential` 接口）。如果设置，其他凭证字段被忽略 |
| AuthCode | string | 二选一 | "" | AuthCode 认证码。用于创建 `AuthCodeCredential` |

**说明**: 客户端初始化选项。支持两种认证方式，通过字段名区分：
- 使用 AuthCode: `wuying.ClientOptions{AuthCode: "your_code"}`
- 使用自定义凭证: `wuying.ClientOptions{Credential: credential}`

---

## 函数说明

### NewClient()

```go
func NewClient(opts ClientOptions, cfg *config.UserConfig, callOpts ...manager.CallOption) (*Client, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| opts | ClientOptions | 客户端选项（包含凭证信息） |
| cfg | *config.UserConfig | 用户配置；传 nil 时使用默认配置 |
| callOpts | ...manager.CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *Client | 初始化完成的 SDK 客户端；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建新的 Wuying SDK 客户端。这是 SDK 的主要入口函数。**返回全局单例实例**。

**全局单例行为**:
- 首次调用 `NewClient()` 时创建全局实例
- 后续调用返回同一实例，传入的参数被忽略
- 使用 `sync.Once` 保证线程安全

**凭证解析逻辑**:

1. 如果 `opts.Credential` 不为 nil：
   - 尝试将其类型断言为 `model.Credential`
   - 如果类型断言失败，返回错误
   - 如果成功，使用该凭证
2. 如果 `opts.Credential` 为 nil 且 `opts.AuthCode` 不为空：
   - 创建 `AuthCodeCredential`
3. 如果两者都为空/nil：
   - 返回错误 "no valid credential provided"

**关键流程（同步模式）**:

1. 解析凭证（见上述逻辑）
2. 合并配置：`config.MergeToInternal(cfg)`
3. 调用 `globalClientOnce.Do()` 初始化全局 Client：
   - 调用 `newClientWithCredential()` 创建客户端
   - 内部调用 `ctr.GetGlobalContainer()` 获取全局 ServiceContainer
   - 返回包含全局容器的 Client
4. 直接返回 `(globalClient, globalClientErr)`

**关键流程（异步模式）**:

1. 执行上述同步流程
2. 如果 `callOpts` 中包含 `WithAsync(callback)`：
   - 在后台 goroutine 中调用 `callback(globalClient, globalClientErr)`
   - 立即返回 `(nil, nil)`

---

### newClientWithCredential()

```go
func newClientWithCredential(credential model.Credential, cfg config.Config) (*Client, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| credential | model.Credential | 认证凭证 |
| cfg | config.Config | 已合并的内部配置 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *Client | 初始化完成的客户端 |
| error | 初始化失败时返回错误 |

**功能描述**: 内部函数，使用凭证创建客户端。**获取全局 ServiceContainer 单例**。

**关键流程**:

1. 校验 `credential` 不为 nil
2. 获取全局服务容器：`ctr.GetGlobalContainer(cfg, credential)`
   - 使用 `sync.Once` 保证只创建一次
   - 对于 `AuthCodeCredential`，容器创建过程中会自动执行认证流程
   - 如果创建失败，返回错误
3. 返回包含全局服务容器的 Client

---

## 方法说明

### BuildAgentManager()

```go
func (c *Client) BuildAgentManager(ctx context.Context, opts ...manager.CallOption) (*manager.AgentManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| opts | ...manager.CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *manager.AgentManager | 初始化完成的 Agent 管理器；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建并初始化 `AgentManager`，用于多 Agent 多会话管理。**该方法返回缓存的单例实例**，首次调用创建，后续调用直接返回缓存。积分相关方法（`DescribeCreditPackageAgents`、`DescribeCreditUsageInfo`）已包含在 AgentManager 中。

**关键流程**:
1. 加互斥锁检查 `agentManager` 缓存
2. 如已缓存，直接返回
3. 调用 `manager.BuildAgentManager(ctx, opts...)` 创建
4. 缓存到 `c.agentManager`，返回

---

### BuildSingleAgentManager()

```go
func (c *Client) BuildSingleAgentManager(ctx context.Context, opts ...manager.CallOption) (*manager.SingleAgentManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| opts | ...manager.CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *manager.SingleAgentManager | 初始化完成的单 Agent 管理器；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建并初始化 `SingleAgentManager`。内部先确保 AgentManager 已初始化（缓存单例），然后将 AgentManager 传入 `manager.BuildSingleAgentManager()` 构建委托模式的 SingleAgentManager。

**关键流程**:

1. 调用 `c.BuildAgentManager(ctx)` 确保 AgentManager 已初始化
2. 调用 `manager.BuildSingleAgentManager(ctx, agentMgr, opts...)`
3. SingleAgentManager 内部持有 AgentManager 引用，所有方法委托给 AgentManager

---

### BuildSkillManager()

```go
func (c *Client) BuildSkillManager(ctx context.Context, opts ...manager.CallOption) (*manager.SkillManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| opts | ...manager.CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *manager.SkillManager | 初始化完成的 Skill 管理器；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建并初始化 `SkillManager`。**该方法返回缓存的单例实例**，首次调用创建，后续调用直接返回缓存。

**关键流程**:

1. 调用 `manager.BuildSkillManager(ctx, opts...)`
2. 轻量级构建，无需 Agent 发现、IM 初始化、会话创建等重操作
3. 返回初始化完成的 SkillManager

---

### BuildModelManager()

```go
func (c *Client) BuildModelManager(ctx context.Context, opts ...manager.CallOption) (*manager.ModelManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| opts | ...manager.CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *manager.ModelManager | 初始化完成的 Model 管理器；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建并初始化 `ModelManager`，用于模型配置相关操作。**该方法返回缓存的单例实例**，首次调用创建，后续调用直接返回缓存。

> **注意**: Model Config API 需要在 UserConfig 中配置 AK/SK 凭证。

**关键流程**:

1. 加互斥锁检查 `modelManager` 缓存
2. 如已缓存，直接返回
3. 调用 `manager.BuildModelManager(ctx, opts...)` 创建
4. 缓存到 `c.modelManager`，返回

---

### Close()

```go
func (c *Client) Close() error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| (接收者) c | *Client | SDK 客户端 |

**返回值**:

| 类型 | 说明 |
|------|------|
| error | 关闭失败时返回错误 |

**功能描述**: 释放客户端持有的所有资源。清空 Manager 缓存，并委托给服务容器的 `Close()` 方法。

---

### SubscribeEvent()

```go
func (c *Client) SubscribeEvent(callback func(event *model.Event), opts ...model.SubscriptionOption) (*model.SubscriptionHandle, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| callback | func(event *model.Event) | 事件回调函数 |
| opts | ...model.SubscriptionOption | 订阅选项（事件类型过滤、SessionID 过滤等） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.SubscriptionHandle | 订阅句柄，调用 `Unsubscribe()` 取消订阅 |
| error | 订阅失败时返回错误 |

**功能描述**: 订阅 SDK 全局事件。**替代已移除的 `EventCenter()` 方法**，通过 Client 直接封装 EventCenter 的订阅能力。底层调用 `sc.EventCenter().SubscribeWithCallback()`。

**支持的事件类型**：消息、流式消息、连接状态、Token 过期、会话同步、Agent 状态变更等。

**使用示例**：
```go
handle, err := client.SubscribeEvent(func(event *model.Event) {
    fmt.Printf("收到事件: %s\n", event.Type)
}, model.WithEventTypes(model.EventTypeMessage))
defer handle.Unsubscribe()
```

---

### ListSubscriptions()

```go
func (c *Client) ListSubscriptions() []model.SubscriptionInfo
```

**返回值**:

| 类型 | 说明 |
|------|------|
| []model.SubscriptionInfo | 所有活跃订阅的信息列表 |

**功能描述**: 列出所有活跃的事件订阅。底层调用 `sc.EventCenter().ListSubscriptions()`。

---

### Logout()

```go
func (c *Client) Logout() error
```

**返回值**:

| 类型 | 说明 |
|------|------|
| error | 登出失败时返回错误 |

**功能描述**: 登出当前用户，清理所有运行时状态，但保留 Client 实例和配置。登出后 Client 实例仍可继续使用：
- 可通过 `SwitchUser()` 切换到新用户
- 可通过 `BuildXxxManager()` 重新构建 Manager

**与 Close() 的区别**：
- `Logout()`: 清理状态但保留实例，可重新使用
- `Close()`: 彻底销毁，不可重新使用

**关键流程**:
1. 清空 Manager 缓存（agentManager, skillManager, modelManager）
2. 重置 Container（停止 IM、EventCenter、Token 刷新等）

---

### SwitchUser()

```go
func (c *Client) SwitchUser(opts ClientOptions) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| opts | ClientOptions | 新用户的客户端选项（至少包含 AuthCode） |

**返回值**:

| 类型 | 说明 |
|------|------|
| error | 切换失败时返回错误 |

**功能描述**: 切换到新用户（授权热切换）。先 `Logout()` 清理当前用户状态，再用新的凭证重新初始化。切换后需要重新 `BuildXxxManager()` 获取新的 Manager 实例，EventCenter 的订阅也会丢失，需要重新订阅。

**关键流程**:
1. 调用 `Logout()` 清理当前状态
2. 解析新的凭证（Credential 或 AuthCode）
3. 调用 `sc.UpdateCredential(credential)` 更新 Container 凭证

**使用示例**：
```go
// 切换到新用户
err := client.SwitchUser(wuying.ClientOptions{AuthCode: "new_user_auth_code"})
// 重新构建 Manager
agentMgr, err := client.BuildAgentManager(ctx)
```

---

## 关键流程说明

### SDK 初始化完整流程

```
[调用方]                          [NewClient]                          [newClientWithCredential]                [ServiceContainer]
    |                                  |                                       |                                      |
    |   NewClient(opts, cfg)           |                                       |                                      |
    |--------------------------------->|                                       |                                      |
    |                                  |                                       |                                      |
    |                                  |-- 解析凭证                            |                                      |
    |                                  |   Credential? -> 类型断言             |                                      |
    |                                  |   AuthCode? -> AuthCodeCredential     |                                      |
    |                                  |   两者都无? -> 返回错误               |                                      |
    |                                  |                                       |                                      |
    |                                  |-- newClientWithCredential(cred, cfg) |                                      |
    |                                  |-------------------------------------->|                                      |
    |                                  |                                       |                                      |
    |                                  |                                       |-- MergeToInternal(cfg)               |
    |                                  |                                       |   合并用户配置 + 默认配置            |
    |                                  |                                       |                                      |
    |                                  |                                       |-- NewServiceContainer(cfg, cred)    |
    |                                  |                                       |------------------------------------->|
    |                                  |                                       |                                      |
    |                                  |                                       |                                      |-- 如果是 AuthCodeCredential
    |                                  |                                       |                                      |--   自动执行认证流程
    |                                  |                                       |                                      |--   获取 token, user info 等
    |                                  |                                       |                                      |
    |                                  |                                       |<-------------------------------------|
    |                                  |                                       |   返回 ServiceContainer              |
    |                                  |                                       |                                      |
    |                                  |<--------------------------------------|                                      |
    |                                  |   返回 Client{sc: container}          |                                      |
    |<---------------------------------|                                       |                                      |
    |   Client 已就绪                  |                                       |                                      |
```

### 凭证处理流程

```
ClientOptions
    |
    |-- Credential != nil?
    |       |-- 是: 类型断言 -> model.Credential
    |       |           |-- 成功: 使用此凭证
    |       |           |-- 失败: 返回错误 "must be model.Credential"
    |       |
    |       |-- 否: AuthCode != ""?
    |               |-- 是: 创建 AuthCodeCredential(AuthCode)
    |               |-- 否: 返回错误 "no valid credential provided"
```

### BuildSingleAgentManager 流程

```
[Client]                          [manager.BuildSingleAgentManager]
    |                                        |
    |-- BuildSingleAgentManager(ctx)         |
    |                                        |
    |                                    检查 asyncCallback
    |                                        |
    |                                    1. 查询 Agent 列表
    |                                    2. 选择第一个 Agent
    |                                    3. 验证 IMID
    |                                    4. 初始化 OpenIM
    |                                    5. 查找/创建会话
    |                                        |
    |<--- 返回 *SingleAgentManager ----------|
```

---

## 伪代码示例

### 基本初始化（AuthCode）

```
import "github.com/aliyun/wuying-sdk-go"
import "github.com/aliyun/wuying-sdk-go/config"

// 最简初始化
client, err := wuying.NewClient(
    wuying.ClientOptions{
        AuthCode: "your_auth_code_from_server",
    },
    nil,  // 使用默认配置
)

if err != nil {
    print("SDK 初始化失败:", err)
    return
}

print("SDK 客户端已就绪")
```

### 带自定义配置初始化

```
// 自定义配置
cfg := &config.UserConfig{
    IMDataDir:    "/path/to/data",
    IMPlatformID: 1,
    Timeout:      30 * time.Second,
    MaxRetries:   3,
}

client, err := wuying.NewClient(
    wuying.ClientOptions{
        AuthCode: "your_auth_code",
    },
    cfg,
)
```

### 使用自定义凭证

```
// 假设有一个自定义凭证
myCred := &MyCustomCredential{...}

client, err := wuying.NewClient(
    wuying.ClientOptions{
        Credential: myCred,
    },
    nil,
)
```

### 异步初始化

```
wuying.NewClient(
    wuying.ClientOptions{
        AuthCode: "your_auth_code",
    },
    nil,
    manager.WithAsync(func(result interface{}, err error) {
        if err != nil {
            print("异步初始化失败:", err)
            return
        }
        client := result.(*wuying.Client)
        print("异步初始化完成")
    }),
)

// 这里会立即执行，不需要等待
print("初始化请求已提交")
```

### 完整使用流程

```
// 1. 初始化 SDK
client, err := wuying.NewClient(
    wuying.ClientOptions{
        AuthCode: os.Getenv("WUYING_AUTH_CODE"),
    },
    nil,
)
if err != nil {
    log.Fatal("SDK 初始化失败:", err)
}

// 确保资源释放
defer client.Close()

// 2. 创建 SingleAgentManager
ctx := context.Background()
mgr, err := client.BuildSingleAgentManager(ctx)
if err != nil {
    log.Fatal("Manager 初始化失败:", err)
}

// 3. 订阅事件
handle, err := mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeMessage,
        model.EventTypeStreamMessage,
    },
}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage {
        print("[", event.Message.Role, "]", event.Message.Content)
    } else if event.Type == model.EventTypeStreamMessage {
        if event.Message.IsFinal {
            print("\n[完成]")
        } else {
            print(event.Message.Content)
        }
    }
})

// 4. 发送消息
msg, err := mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: "你好！",
})

// 5. 获取历史消息
history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 20,
})

// 5. 构建 SkillManager（轻量级，无 Agent/IM 依赖）
skillMgr, err := client.BuildSkillManager(ctx)
if err != nil {
    log.Fatal("SkillManager 初始化失败:", err)
}

// 6. 使用 SkillManager 查询技能
categories, err := skillMgr.ListCategories(ctx, nil)

// 7. 通过 AgentManager 查询积分信息（积分方法已合并到 AgentManager）
agents, err := agentMgr.DescribeCreditPackageAgents(ctx, nil)

// 8. 构建 ModelManager（模型配置）
modelMgr, err := client.BuildModelManager(ctx)
if err != nil {
    log.Fatal("ModelManager 初始化失败:", err)
}
modelCfg, err := modelMgr.GetAgentInstanceModelConfig(ctx, &manager.GetModelConfigRequest{
    AgentInstanceId: "inst-xxx",
})

// 9. 清理
handle.Unsubscribe()
```

### 错误处理

```
client, err := wuying.NewClient(
    wuying.ClientOptions{
        AuthCode: "",  // 错误：AuthCode 为空
    },
    nil,
)

// err = "wuying: no valid credential provided in ClientOptions"

client, err = wuying.NewClient(
    wuying.ClientOptions{
        Credential: "invalid_type",  // 错误：类型不是 model.Credential
    },
    nil,
)

// err = "wuying: ClientOptions.Credential must be model.Credential"
```

---

## 注意事项

1. **全局单例**：`NewClient()` 返回全局单例，只有首次调用的参数生效，后续调用的参数被忽略
2. **凭证优先级**: `Credential` 字段优先于 `AuthCode`。如果两者都设置，只使用 `Credential`
3. **类型断言**: `Credential` 字段必须实现 `model.Credential` 接口，否则初始化失败
4. **配置可选**: `cfg` 参数可以传 nil，此时使用内部默认配置
5. **认证自动化**: 使用 `AuthCodeCredential` 时，认证流程在服务容器创建时自动执行
6. **异步模式**: 异步初始化后方法立即返回 `(nil, nil)`，实际结果通过回调返回
7. **资源释放**: 使用完毕后必须调用 `Close()` 释放资源（IM 连接、数据库等）。**注意：释放的是全局资源**
8. **服务延迟加载**: 服务容器中的服务是延迟加载的，不会在初始化时创建所有服务
9. **线程安全**: Client 的方法可以在多个 goroutine 中并发调用，但 Close 后不应继续使用
10. **上下文传递**: `BuildSingleAgentManager` 需要传递 context，用于追踪和超时控制
11. **错误包装**: 所有错误都使用 `fmt.Errorf` 包装，带有 "wuying:" 前缀，便于识别错误来源
12. **SkillManager 独立性**: `BuildSkillManager` 创建的 SkillManager 与 SingleAgentManager 完全独立，不依赖 Agent/IM 组件，构建过程轻量级
13. **首次调用决定配置**：只有第一次 `NewClient()` 的配置和凭证生效，后续调用返回同一实例
14. **错误缓存**：如果首次初始化失败，错误会被缓存，后续调用返回相同错误
15. **Manager 单例缓存**：`BuildAgentManager()`、`BuildSkillManager()`、`BuildModelManager()` 返回缓存的单例实例，首次构建后缓存，后续调用直接返回。`Logout()` 和 `Close()` 会清空缓存。积分相关方法（`DescribeCreditPackageAgents`、`DescribeCreditUsageInfo`）已合并到 AgentManager 中，不再需要单独的 CreditManager
16. **OpenIM 按需懒加载**：OpenIM 客户端在首次需要时（如创建会话、订阅事件）才初始化，不会在 Client 创建时自动启动
17. **模型便捷方法注册**：Client 初始化成功后自动调用 `registerModelOperations()`，注册 Agent/Session/InstalledSkill 模型的便捷操作函数。如果 Client 未初始化，调用模型便捷方法会返回 `ErrClientNotInitialized` 错误
18. **SubscribeEvent 替代 EventCenter**：`EventCenter()` 不再直接对外暴露，统一通过 `Client.SubscribeEvent()` 和 `Client.ListSubscriptions()` 封装访问
