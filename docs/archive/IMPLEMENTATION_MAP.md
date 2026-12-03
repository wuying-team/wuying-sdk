# 无影统一 SDK 实现地图 (Go 语言版)

> 历史说明：本文记录当时版本。2026-11-19 已移除 updateAgentInstance 及其请求类型，当前客户接口以同版本声明为准。

## 一、项目概述

### 1.1 设计目标
- 简化无影对外能力接入，降低客户使用成本
- 采用现代 SDK 设计范式，隐藏底层复杂度
- 第一版聚焦 Agent 接入和 IM 使用
- 架构预留后续其他能力封装扩展
- **首版实现 Go 语言 SDK，后续扩展其他语言**

### 1.2 核心能力
| 能力模块 | 说明 | 状态 |
|---------|------|------|
| Agent 管理 | Agent 发现、状态查询 | 已实现 |
| SingleAgent | 单 Agent 简化模式（自动建群/问候） | 已实现 |
| IM 消息 | 会话创建、消息收发、流式消息聚合 | 已实现 |
| 事件订阅 | 按 Session 订阅消息推送（流式/普通双模式） | 已实现 |
| 历史消息 | 分页拉取会话历史、过滤流式中间态 | 已实现 |
| 鉴权流程 | AuthCode → STS → LoginToken 自动刷新 | 已实现 |
| 连接管理 | Token 过期自动刷新重连、连接状态监听 | 已实现 |
| 离线消息 | 支持在线消息和离线消息双订阅 | 已实现 |
| Skill 管理 | Skill 发现、分类、启用/禁用、操作任务查询 | 已实现 |
| TaskPoller | 全局任务轮询器，统一处理异步操作任务状态查询 | 已实现 |
| Credit 管理 | 查询额度包、使用情况统计 | 已实现 |
| Model 配置 | 模型配置查询、群组模型设置 | 已实现 |

---

## 二、四层架构

```
┌─────────────────────────────────────────────────┐
│         Client / Manager 层 (对外 API)          │  <-- 用户直接操作
│  - Client: 入口, 凭证管理, 生命周期             │
│  - SingleAgentManager: 单 Agent 完整流程         │
│  - CallOption: 异步执行支持 (WithAsync)          │
└─────────────────────────────────────────────────┘
                    |
┌─────────────────────────────────────────────────┐
│           Service 层 (业务原子能力)              │  <-- 重试/错误分类/流式处理
│  - AgentService: 统一业务入口, 指数退避重试       │
│  - ModelService: Model 配置服务                  │
│  - StreamHandler: 流式消息聚合器                 │
│  - ErrorHandler: 错误分类 (可重试/致命)           │
│  - Retryer: 指数退避, 可配置策略                 │
└─────────────────────────────────────────────────┘
                    |
┌─────────────────────────────────────────────────┐
│           Router 层 (路由分发)                   │  <-- 鉴权+路由/连接管理
│  - AgentRoutes/SessionRoutes/MessageRoutes/      │
│    EventRoutes/OpenIMRoutes: 按职责拆分路由        │
│  - SkillRouter: Skill 独立路由                    │
│  - CreditRoutes: Credit 路由 (直接调 CloudAPI)    │
│  - ModelRoutes: Model 配置路由                    │
│  - AuthChecker: 能力-权限矩阵                    │
│  - OpenIMAdapter: 将 openim.Client 适配为接口    │
│  - ConnectionListener: Token 刷新/重连管理        │
└─────────────────────────────────────────────────┘
                    |
┌─────────────────────────────────────────────────┐
│         Integrate 层 (远程接口集成)              │  <-- HTTP/SDK 调用
│  - cloudapi: 阿里云 POP RPC (V1 签名)           │
│  - openim: OpenIM SDK 封装 (回调转同步)          │
└─────────────────────────────────────────────────┘
```

### 层级职责

| 层级 | 职责 | 可见性 |
|------|------|--------|
| **Client/Manager** | 入口暴露、参数校验、业务抽象 | 公开 (用户直接调用) |
| **Service** | 业务原子能力、异常处理、重试机制、流式聚合 | 内部 (internal/) |
| **Router** | 鉴权检查、按凭证类型路由分发、连接管理 | 内部 (internal/) |
| **Integrate** | HTTP 调用、协议转换、IM SDK 封装 | 内部 (internal/) |

---

## 三、项目目录结构

```
wuying-sdk-go/                                    # Go SDK (module: github.com/aliyun/wuying-sdk-go)
├── go.mod / go.sum                               # Go 1.23, 依赖 openim-sdk-core/v3
│
├── client.go                                     # SDK 入口: NewClient, ClientOptions, BuildSkillManager, BuildCreditManager, BuildModelManager, Close
├── options.go                                    # With* 功能选项 (WithRegion, WithIMDataDir 等)
├── errors.go                                     # 公共错误判断辅助函数
├── doc.go                                        # 包文档
│
├── config/
│   └── config.go                                 # UserConfig + Config 接口, 默认值, Validate()
│
├── model/                                        # 领域模型和接口定义 (各层共享)
│   ├── credential.go                             # Credential 接口 + AuthType/PermissionLevel 枚举
│   ├── agent.go                                  # Agent 模型 (IMID 字段, AgentStatus 枚举)
│   ├── session.go                                # Session, GroupInfo, SessionStatus
│   ├── message.go                                 # Message, Event, EventHandle, EventCallback,
│   │                                             #   EventTypeMessage, EventTypeStreamMessage,
│   │                                             #   StreamState (跨分页流式聚合状态)
│   ├── skill.go                                   # Skill 数据模型 (SkillInfo, SkillTag, SkillItem,
│   │                                             #   InstalledSkill, SkillCategory, OperationTask)
│   ├── credit.go                                  # Credit 数据模型 (CreditPackageAgent, CreditUsageInfo,
│   │                                             #   CreditUsageInfoItem, CreditUsageData)
│   ├── model_config.go                            # Model 配置模型 (ModelConfig, ModelProvider,
│   │                                             #   LlmInfo, SetChannelGroupModelResult)
│   └── errors.go                                 # SDK 错误层次 (NetworkError, AuthError 等)
│
├── manager/                                      # Manager 层 (对外高级 API)
│   ├── single_agent_manager.go                   # SingleAgentManager: 自动建群/匹配/问候
│   ├── call_options.go                           # CallOption: WithAsync 异步执行
│   ├── skill_manager.go                          # 独立 SkillManager + BuildSkillManager: ListCategories, listSkills (暂时未导出), ListInstalledSkills, SetSkillEnabled
│   ├── credit_manager.go                         # CreditManager: DescribeCreditPackageAgents, DescribeCreditUsageInfo
│   ├── model_manager.go                          # ModelManager: GetAgentInstanceModelConfig, SetChannelGroupModel
│   └── types.go                                  # Request/Response 类型 (含 Skill/Credit/Model 请求类型)
│
├── internal/
│   ├── interfaces/                               # 接口定义 (依赖倒置)
│   │   └── interfaces.go                         # Container, AgentRoutes, SessionRoutes, MessageRoutes, EventRoutes, OpenIMRoutes, AgentService, SkillRouter, SkillService, CreditRouter, CreditService, ModelRouter, ModelService 接口; StreamState 通过 Container.StreamState() 访问
│   │
│   ├── auth/                                     # 鉴权实现 (内部使用)
│   │   └── auth_code.go                          # AuthCodeCredential + SetupAuthCodeCredential
│   │
│   ├── container/                                # IoC 容器实现
│   │   └── container.go                          # ServiceContainer (sync.Once 懒加载, 含 split Routes/SkillRouter/SkillService/CreditRouter/CreditService/ModelRouter/ModelService/StreamState)
│   │
│   ├── im/                                       # IM 管理器 (独立包)
│   │   ├── manager.go                            # Manager: Client(), RefreshToken(), UserID()
│   │   └── manager_test.go                       # IM Token 刷新测试
│   │
│   ├── service/                                  # Service 层
│   │   ├── agent_service.go                      # AgentService: Agent 业务服务 + 流式消息处理
│   │   ├── skill_service.go                      # 独立 SkillService 结构体 (重试+错误处理+异步轮询)
│   │   ├── credit_service.go                     # CreditService: Credit 业务服务 (委托 CreditRouter)
│   │   ├── model_service.go                      # ModelService: Model 配置业务服务 (委托 ModelRouter)
│   │   ├── stream_handler.go                     # StreamHandler: 流式消息聚合器
│   │   ├── error_handler.go                      # ErrorHandler: 错误分类与可重试判断
│   │   ├── retry.go                              # Retryer: 指数退避重试器
│   │   └── task_poller.go                        # TaskPoller: 全局任务轮询器，统一处理 SetSkillEnabled 异步任务状态查询
│   │
│   ├── router/                                   # Router 层
│   │   ├── auth_checker.go                       # AuthChecker: 能力-权限矩阵
│   │   ├── agent_routes.go                       # AgentRoutes: GetAgentList, GetAgentStatus
│   │   ├── session_routes.go                     # SessionRoutes: CreateSession, ListSessions, QuerySession
│   │   ├── message_routes.go                     # MessageRoutes: SendTextMessage, GetHistory, GetGroupInfo
│   │   ├── event_routes.go                       # EventRoutes: SubscribeEvent (在线+离线消息)
│   │   ├── openim_routes.go                      # OpenIMRoutes: OpenIM客户端初始化+权限检查+健康检查
│   │   ├── skill_routes.go                       # 独立 SkillRouter 结构体: 7 个方法 + 6 个类型转换函数
│   │   ├── credit_routes.go                      # CreditRouter: DescribeCreditPackageAgents, DescribeCreditUsageInfo (直接调 SalesClient CloudAPI)
│   │   ├── model_routes.go                       # ModelRouter: GetAgentInstanceModelConfig, SetChannelGroupModel
│   │   └── openim_adapter.go                     # openIMClientAdapter + 连接监听管理
│   │
│   ├── integrate/                                # Integrate 层
│   │   ├── cloudapi/                             # 阿里云 POP RPC 客户端
│   │   │   ├── client.go                         # Client (AK/SK 签名, X-Trace-Id)
│   │   │   ├── anonymous_client.go               # AnonymousClient (无签名, X-Trace-Id)
│   │   │   ├── pop_signer.go                     # POP 签名工具 (SignRPC, PopCommonParams, UUIDv4, etc.)
│   │   │   ├── auth_api.go                       # GetAuthCode, GetStsToken, RefreshLoginToken
│   │   │   ├── agent_api.go                      # ListAgentInstances, CreateAgentIMGroup, ConsumerUserGetExtToken
│   │   │   ├── skill_api.go                      # Skill API: GetSkill, ListSkills, ListInstalledSkills,
│   │   │   │                                     #   ListCategories, SetSkillEnabled, GetOperationTask,
│   │   │   │                                     #   BatchGetOperationTask
│   │   │   ├── credit_api.go                     # Credit API: AnonymousDescribeCreditPackageAgents,
│   │   │   │                                     #   AnonymousDescribeCreditUsageInfo (ecd 2020-10-02)
│   │   │   ├── model_api.go                      # Model API: GetAgentInstanceModelConfig,
│   │   │   │                                     #   SetChannelGroupModel (appstream-center 2021-09-03)
│   │   │   └── types.go                          # API 请求/响应结构体 (含 Skill/Credit/Model 类型)
│   │   │
│   │   └── openim/                               # IM SDK 封装
│   │       ├── client.go                         # Client: Init, Login, Logout, Close, ReLogin,
│   │       │                                     #   SetOnRecvNewMessage, SetOnRecvOfflineNewMessage,
│   │       │                                     #   SetOnUserTokenExpired, SetOnKickedOffline, SetOnConnectFailed
│   │       ├── message.go                        # SendTextMessage, GetAdvancedHistoryMessageList
│   │       ├── group.go                          # GetJoinedGroupList, JoinGroup, GetSpecifiedGroupsInfo
│   │       ├── user.go                           # GetConversationList, GetSelfUserInfo
│   │       └── listener.go                       # connListener (连接状态), advancedMsgListener,
│   │                                             #   msgConversationListener, baseCallback
│   │
│   └── trace/                                    # Trace 基础设施
│       └── trace.go                              # ID(), FromContext(), WithID(), OperationID()
│
├── mobile/                                       # gomobile 移动端绑定
│   ├── wuying_sdk.go                             # SDK 初始化, 生命周期, Config 转换
│   └── single_agent.go                           # SingleAgentManager gomobile 封装
│
└── examples/                                     # 示例代码 (12 个可运行示例)
    ├── 02_sdk_basics/main.go                     # SDK 客户端基本用法
    ├── 03_chat_basics/main.go                    # 聊天基础操作
    ├── 04_rich_messages/main.go                  # 富文本消息
    ├── 05_streaming/main.go                      # 流式消息演示
    ├── 06_full_workflow/main.go                  # 完整工作流: SingleAgentManager + 流式消息
    ├── 06_interactive_chat/main.go               # 交互式聊天
    ├── 07_skill_management/main.go               # Skill 管理
    ├── 08_agent_manager/                         # Agent 管理器示例
    ├── 08_skill_demo/                            # Skill 演示: 分类查询、已安装技能查询、启用/禁用
    ├── 09_sync_message/                          # 同步消息
    ├── 10_event_test/main.go                     # 事件测试
    ├── 11_credit_management/                     # Credit 管理: 额度包查询、使用情况统计
    └── 12_model_config/                          # Model 配置: 模型配置查询、群组模型设置
```

---

## 四、核心接口与类型

### 4.1 Client 层 (公开 API)

```go
// client.go
type ClientOptions struct {
    Credential interface{}  // 自定义 auth.Credential
    AuthCode   string       // AuthCode 鉴权
}

func NewClient(opts ClientOptions, cfg *config.UserConfig, callOpts ...manager.CallOption) (*Client, error)

func (c *Client) BuildSingleAgentManager(ctx context.Context, opts ...manager.CallOption) (*SingleAgentManager, error)
func (c *Client) BuildSkillManager(ctx context.Context, opts ...manager.CallOption) (*manager.SkillManager, error)
func (c *Client) BuildCreditManager(ctx context.Context, opts ...manager.CallOption) (*manager.CreditManager, error)
func (c *Client) BuildModelManager(ctx context.Context, opts ...manager.CallOption) (*manager.ModelManager, error)
func (c *Client) Close() error
```

### 4.2 配置 (UserConfig + Config 接口)

**UserConfig** (用户传入配置，10 个字段):

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| Timeout | time.Duration | 30s | HTTP 超时 |
| MaxRetries | int | 3 | 最大重试次数 |
| Logger | *slog.Logger | slog.Default() | 结构化日志 |
| ClientID | string | "sdk-client" | 客户端标识 |
| IMDataDir | string | "/tmp/wuying-im-data" | OpenIM 本地数据目录 |
| IMPlatformID | int32 | 1 (Linux) | 平台标识 (5=Android, 6=iOS) |
| SkillMgmtEndpoint | string | "https://ecd.cn-shanghai.aliyuncs.com" | Skill 管理 API 端点 |
| SalesEndpoint | string | "https://ecd.cn-shanghai.aliyuncs.com" | 售卖/Credit API 端点 |
| AccessKeyID | string | "" | AK/SK 签名用 (Model Config API 需要) |
| AccessKeySecret | string | "" | AK/SK 签名用 (Model Config API 需要) |

**Config 接口** (内部使用，17 个 getter 方法):

```go
type Config interface {
    Timeout() time.Duration
    MaxRetries() int
    RetryBaseDelay() time.Duration
    RetryMaxDelay() time.Duration
    Logger() *slog.Logger
    ClientID() string
    AuthCodeRefreshInterval() time.Duration
    LoginTokenDefaultExpiry() time.Duration
    AppStreamEndpoint() string
    SkillMgmtEndpoint() string
    SalesEndpoint() string
    IMDataDir() string
    IMPlatformID() int32
    IMLogLevel() uint32
    IMLogFilePath() string
    AccessKeyID() string
    AccessKeySecret() string
}

func MergeToInternal(user *UserConfig) (Config, error)
```

**内部默认值** (cn-shanghai 区域):
- AppStreamEndpoint: `https://appstream-center.cn-shanghai.aliyuncs.com`
- SkillMgmtEndpoint: `https://ecd.cn-shanghai.aliyuncs.com`
- SalesEndpoint: `https://ecd.cn-shanghai.aliyuncs.com`
- 其他字段使用 UserConfig 值或内置默认值

### 4.3 鉴权体系

```go
// model/credential.go
type AuthType int
const (
    AuthTypeAuthCode         AuthType = 1  // AuthCode 鉴权 (唯一支持的方式)
)

type PermissionLevel int
const (
    PermissionUser           PermissionLevel = 2  // 用户级权限
)

type Credential interface {
    Type() AuthType
    PermissionLevel() PermissionLevel
    SignRequest(req *http.Request) error
    IsExpired() bool
    Refresh(ctx context.Context) error
}
```

**AuthCodeCredential 核心方法** (重构后 Go 命名规范):
```go
func (c *AuthCodeCredential) TokenInfo() (sessionId, endUserId, loginTokenPrefix string, expiresAt time.Time, isExpired bool)
func (c *AuthCodeCredential) LoginToken() string   // 完整 LoginToken
func (c *AuthCodeCredential) SessionID() string     // 完整 SessionID
func (c *AuthCodeCredential) StartAutoRefresh(ctx context.Context) error
func (c *AuthCodeCredential) StopAutoRefresh()
```

### 4.4 领域模型

```go
// model/agent.go
type Agent struct {
    ID, Name, Type    string
    Status            AgentStatus     // ready | building | error | unknown
    IMID              string          // IM 用户标识 (json: "im_id")
    AvatarUrl, Description string
    RuntimeID, RuntimeType, RegionID, OsType string
    // ...
}

// model/session.go
type Session struct {
    ID, AgentID, UserID, GroupID, ConversationID string
    Status SessionStatus                         // active | closed | expired
}

type GroupInfo struct {
    GroupID, GroupName, Ex string                 // Ex: 扩展 JSON
}

// model/message.go
type Message struct {
    ID, SessionID string
    Role          MessageRole      // user | assistant | system
    Content       string
    Type          MessageType      // text | image | file
    Sender        string
    IsFinal       bool             // true if final chunk or non-streaming
    Timestamp     time.Time
}

type EventType string
const (
    EventTypeMessage       EventType = "message"        // 最终消息
    EventTypeStreamMessage EventType = "stream_message" // 增量流式
    EventTypeStatus        EventType = "status"
    EventTypeError         EventType = "error"
    EventTypeDisconnect    EventType = "disconnect"
)

type Event struct {
    Type    EventType
    Message *Message  // 解析后的消息，非消息事件为 nil
}
```

### 4.5 容器接口

```go
// internal/interfaces/interfaces.go

type Container interface {
    Config() config.Config                // 返回 Config 接口
    Credential() auth.Credential
    AppstreamClient() *cloudapi.AnonymousClient
    SkillMgmtClient() *cloudapi.AnonymousClient  // Skill 管理专用客户端 (急切创建)
    IMManager() *im.Manager               // IM 管理器
    IMClient() (*openim.Client, error)    // IM 客户端 (懒加载)
    GetIMUserID() string                  // IM 用户 ID
    RefreshIMToken(ctx) error             // 刷新 IM Token
    AgentRoutes() AgentRoutes             // Agent 路由 (拆分后)
    SessionRoutes() SessionRoutes         // Session 路由 (拆分后)
    MessageRoutes() MessageRoutes         // Message 路由 (拆分后)
    EventRoutes() EventRoutes             // Event 路由 (拆分后)
    OpenIMRoutes() OpenIMRoutes           // OpenIM 路由 (拆分后)
    AgentService() AgentService
    SkillRouter() SkillRouter             // Skill 路由器 (独立)
    SkillService() SkillService           // Skill 服务 (独立)
    CreditRouter() CreditRouter           // Credit 路由器
    CreditService() CreditService         // Credit 服务
    ModelRouter() ModelRouter             // Model 路由器
    ModelService() ModelService           // Model 服务
    CloudAPIClient() *cloudapi.Client     // AK/SK 签名客户端 (懒加载)
    StreamState() *model.StreamState      // 流式消息聚合状态 (懒加载, 定义在 model 包)
    EventCenter() EventCenter             // 全局事件中心 (懒加载)
}

type AgentRoutes interface {
    GetAgentList(ctx, pageNum, pageSize) ([]*Agent, int, error)
    GetAgentStatus(ctx, agentID) (*Agent, error)
}

type SessionRoutes interface {
    CreateSession(ctx, agent) (*Session, error)
    ListSessions(ctx) ([]*Session, error)
    QuerySession(ctx, sessionID) (*Session, error)
}

type MessageRoutes interface {
    GetGroupInfo(ctx, groupIDs) ([]*GroupInfo, error)
    SendTextMessage(ctx, sessionID, content) (*Message, error)
    SendImageMessage(ctx, sessionID, imagePath) (*Message, error)
    SendFileMessage(ctx, sessionID, filePath) (*Message, error)
    SendMergerMessage(ctx, sessionID, messageIDs, title, summaries) (*Message, error)
    SendCompositeMessage(ctx, sessionID, req) (*Message, error)
    GetSessionHistoryMessageList(ctx, sessionID, lastMessageID, pageSize) ([]*Message, int, string, bool, error)
}

type EventRoutes interface {
    SubscribeEvent(sessionID, eventTypes, cb) func()
}

type OpenIMRoutes interface {
    InitOpenIMClient() (*openim.Client, error)
}

type SkillRouter interface {
    GetSkill(ctx, skillID, skillChannel) (*SkillInfo, error)
    ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber) ([]*SkillItem, error)
    ListInstalledSkills(ctx, desktopID, categoryID, skillName) ([]*InstalledSkill, error)
    ListCategories(ctx) ([]*SkillCategory, error)
    SetSkillEnabled(ctx, desktopID, skillNames, enabled) ([]string, error)
    GetOperationTask(ctx, taskID) (*OperationTask, error)
    BatchGetOperationTask(ctx, taskIDs) ([]*OperationTask, error)
}

type AgentService interface {
    GetAgentList(ctx, pageNum, pageSize) ([]*Agent, int, error)
    GetAgentStatus(ctx, agentID) (*Agent, error)
    CreateSession(ctx, agent) (*Session, error)
    ListSessions(ctx) ([]*Session, error)
    GetGroupInfo(ctx, groupIDs) ([]*GroupInfo, error)
    SendTextMessage(ctx, sessionID, content) (*Message, error)
    SendImageMessage(ctx, sessionID, imagePath) (*Message, error)
    SendFileMessage(ctx, sessionID, filePath) (*Message, error)
    SendMergerMessage(ctx, sessionID, messageIDs, title, summaries) (*Message, error)
    SendCompositeMessage(ctx, sessionID, req) (*Message, error)
    GetSessionHistoryMessageList(ctx, sessionID, lastMessageID, pageSize) ([]*Message, int, string, bool, error)
    SubscribeEvent(sessionID, eventTypes, callback func(event *Event)) func()
}

type SkillService interface {
    GetSkill(ctx, skillID, skillChannel) (*SkillInfo, error)
    ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber) ([]*SkillItem, error)
    ListInstalledSkills(ctx, desktopID, categoryID, skillName) ([]*InstalledSkill, error)
    ListCategories(ctx) ([]*SkillCategory, error)
    SetSkillEnabled(ctx, desktopID, skillNames, enabled) ([]string, error)
    SetSkillEnabledAndWait(ctx, desktopID, skillNames, enabled) ([]*OperationTask, error)
    GetOperationTask(ctx, taskID) (*OperationTask, error)
    BatchGetOperationTask(ctx, taskIDs) ([]*OperationTask, error)
    ListAgentAuthedSkills(ctx, identityId, pageSize, pageNumber) (*ListAgentAuthedSkillsResult, error)
    EntInstallSkills(ctx, identityId, skillIDs) (*EntInstallSkillsResult, error)
    EntInstallSkillsAndWait(ctx, identityId, skillIDs) ([]*OperationTask, error)
    EntUninstallSkills(ctx, identityId, skillInfos) (*EntUninstallSkillsResult, error)
    EntUninstallSkillsAndWait(ctx, identityId, skillInfos) ([]*OperationTask, error)
    Close() error
}

type CreditRouter interface {
    DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent) ([]*CreditPackageAgent, error)
    DescribeCreditUsageInfo(ctx, req) (*CreditUsageInfo, error)
}

type CreditService interface {
    DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent) ([]*CreditPackageAgent, error)
    DescribeCreditUsageInfo(ctx, req) (*CreditUsageInfo, error)
}

type ModelRouter interface {
    GetAgentInstanceModelConfig(ctx, agentInstanceID, agentProvider, agentPlatform, channelSessionId) (*ModelConfig, error)
    SetChannelGroupModel(ctx, agentInstanceId, groupId, providerName, llmCode) (*SetChannelGroupModelResult, error)
}

type ModelService interface {
    GetAgentInstanceModelConfig(ctx, agentInstanceID, agentProvider, agentPlatform, channelSessionId) (*ModelConfig, error)
    SetChannelGroupModel(ctx, agentInstanceId, groupId, providerName, llmCode) (*SetChannelGroupModelResult, error)
}
```

---

## 五、核心流程

### 5.1 AuthCode 鉴权链路

```
外部系统 (AK/SK)                     SDK 内部
       |                                |
GetAuthCode(AK/SK) ───────> authCode
                                        |
                              NewClient(AuthCode: authCode)
                                        |
                              setupAuthCodeRefreshers()
                                        |  credential_setup.go
                              GetStsToken(authCode)
                                ├─> sessionId, loginToken
                                └─> 启动后台自动刷新 (30min 间隔)
                                        |
                              RefreshLoginToken(sessionId, loginToken)
                                └─> 新 loginToken (循环)
```

### 5.2 SingleAgentManager 初始化流程

```
Client.BuildSingleAgentManager(ctx)
    |
    v
1. AgentService.GetAgentList(ctx)      ─── 重试3次 ─── Router ─── CloudAPI.ListAgentInstances
    |  选取第一个 Agent, 要求 IMID 非空
    v
2. Router.InitOpenIMClient()           ─── 单例 ─── Container.IMClient()
    |  ConsumerUserGetExtToken → 获取 IM Token + 端点
    |  openim.Init(ctx) → openim.Login(ctx)
    |     ├─ Init() 中设置 OnSyncServerFinish/Failed 回调
    |     └─ Login() 中 waitForSyncComplete() ← 事件驱动等待同步完成
    |         ├─ 等待 syncDone channel (OnSyncServerFinish 触发)
    |         └─ 超时 30s 后 fallback 到轮询验证
    |  设置连接监听器 (Token 过期自动刷新)
    v
3. findMatchingSession(ctx)
    |  ListSessions → GetGroupInfo → 匹配 Ex.wuyingServerId == agent.IMID && singleChat
    v
4a. [匹配成功] 返回 Manager (groupID, conversationID)
4b. [无匹配] CreateSession → CreateAgentIMGroup → SendTextMessage(DefaultGreeting)
```

### 5.3 消息收发流程

```
Manager.SendTextMessage(ctx, req)
    |
    v
AgentService.SendTextMessage(ctx, sessionID, content)
    |  重试 + 错误分类
    v
CapabilityRouter.SendTextMessage(ctx, sessionID, content)
    |  鉴权检查 (AuthChecker.Check)
    |  InitOpenIMClient() → 单例
    v
OpenIMClient.SendTextMessage(ctx, "", sessionID, content)
    |
    v
openim.Client.SendTextMessage(ctx, ...)
    |  trace.OperationID(ctx, "send_message")  ← 动态 operationID
    |  open_im_sdk.CreateTextMessage(opID, text)
    |  open_im_sdk.SendMessage(callback, opID, ...)
    v
IM 服务端
```

### 5.4 事件订阅流程 (流式消息处理)

```
Manager.SubscribeEvent(ctx, req, callback)
    |
    v
AgentService.SubscribeEvent(sessionID, eventTypes, callback)
    |  创建 StreamHandler (流式聚合器)
    |  订阅 Router 层原始事件
    |    ↓
    |  流式消息处理逻辑:
    |  1. 解析原始 JSON 消息
    |  2. 提取发送者、消息 ID、时间戳、群组 ID
    |  3. 调用 StreamHandler.ProcessMessage() 处理流式聚合
    |  4. 根据订阅类型分发:
    |     - EventTypeStreamMessage: 增量流式块
    |     - EventTypeMessage: 最终消息 (过滤流式中间态)
    |
    v
CapabilityRouter.SubscribeEvent(sessionID, eventTypes, callback)
    |  InitOpenIMClient()
    |  oiClient.SetOnRecvNewMessage(handler)      ← 在线消息
    |  oiClient.SetOnRecvOfflineNewMessage(handler) ← 离线消息
    |    handler: 解析消息 → 过滤 sessionID → 触发 callback
    v
返回 unsubscribe func()
```

### 5.5 连接管理与 Token 刷新流程

```
OpenIM ConnectListener 回调
    |
    v
OnUserTokenExpired()
    |  log: "[OpenIM] User token expired, need to re-login"
    |
    v
IMManager.RefreshToken(ctx)
    |  1. ConsumerUserGetExtToken (SessionId, LoginToken, ClientId, PlatformId)
    |  2. 更新 IM User ID
    |  3. 调用 openim.Client.ReLogin(ctx, userID, newToken)
    |
    v
openim.Client.ReLogin()
    |  1. Logout() (登出旧会话)
    |  2. 重置 syncDone channel
    |  3. Login(ctx, userID, newToken) (使用新 Token 登录)
    |  4. waitForSyncComplete() (事件驱动等待同步完成)
    |
    v
成功: log "[OpenIM] Re-login successful"
失败: log "[OpenIM] Failed to refresh token"
```

### 5.6 IM 端点获取流程 (重构后)

```
IMManager.initialize(sessionId, loginToken)
    |
    v
ConsumerUserGetExtToken(SessionId, LoginToken, ClientId, PlatformId)
    |
    v
TokenInfo {
    Token,              ← IM 登录 Token
    ImUserId,           ← IM 用户 ID
    ImApiEndpoint,      ← IM HTTP API 端点
    ImWssEndpoint,      ← IM WebSocket 端点
    ExpireSeconds
}
    |
    v
端点协议前缀处理:
    - ImApiEndpoint: 自动添加 https:// (如果缺失)
    - ImWssEndpoint: 自动添加 wss:// (如果缺失)
    |
    v
openim.NewClient(cfg, apiEndpoint, wsEndpoint)
    |
    v
oiClient.Init(ctx) + oiClient.Login(ctx, userID, token)
```

---

## 六、Trace 与可观测性

### 6.1 Trace ID 机制

```go
// internal/trace/trace.go
func ID() string                                        // 生成 8 位 hex 随机 ID
func FromContext(ctx context.Context) string             // 从 ctx 提取 trace ID
func WithID(ctx context.Context, id string) context.Context  // 注入 trace ID
func OperationID(ctx context.Context, method string) string  // "{method}_{traceID}"
```

### 6.2 应用位置

| 组件 | 使用方式 |
|------|---------|
| **openim 所有方法** | `trace.OperationID(ctx, "method")` 生成动态 operationID (12 处) |
| **cloudapi.Client.doRPC** | 从 ctx 提取 trace ID → `X-Trace-Id` HTTP 请求头 |
| **cloudapi.AnonymousClient.doAnonymousRPC** | 同上 |

### 6.3 日志模块标签

| 组件 | module 标签 |
|------|------------|
| AgentService | `module=service` |
| SkillRouter | `module=skill-router` |
| SkillService | `module=skill-service` |
| SalesClient | `module=cloudapi-sales` |
| TaskPoller | `module=skill-service` (复用 SkillService logger) |
| AgentRoutes/SessionRoutes/etc. | `module=router` |
| CloudAPI Client | `module=cloudapi` |
| SkillMgmtClient | `module=cloudapi-skill-mgmt` |

### 6.4 连接状态日志

| 事件 | 日志内容 |
|------|---------|
| OnConnecting | `[OpenIM] Connecting to server...` |
| OnConnectSuccess | `[OpenIM] Connected to server successfully` |
| OnConnectFailed | `[OpenIM] Connection failed: code=%d, msg=%s` |
| OnKickedOffline | `[OpenIM] Account kicked offline (logged in elsewhere)` |
| OnUserTokenExpired | `[OpenIM] User token expired, need to re-login` |
| OnUserTokenInvalid | `[OpenIM] User token invalid: %s` |
| Token 刷新成功 | `[OpenIM] Token refreshed and re-login successful` |
| Token 刷新失败 | `[OpenIM] Failed to refresh token and re-login` |

---

## 七、Cloud API 接口清单

### 7.1 认证签名 Client (AK/SK)

| API | 方法 | 版本 | 说明 |
|-----|------|------|------|
| GetAuthCode | cloudapi.Client | appstream-center 2021-09-03 | 生成临时授权码 |

### 7.2 匿名 Client (无 AK/SK)

| API | 方法 | 版本 | 说明 |
|-----|------|------|------|
| GetStsToken | AnonymousClient | appstream-center 2021-09-03 | AuthCode 换 STS/LoginToken |
| RefreshLoginToken | AnonymousClient | appstream-center 2021-09-03 | 刷新 LoginToken |
| ConsumerUserGetExtToken | AnonymousClient | appstream-center 2021-09-03 | 获取 IM Token + 端点 |
| ListAgentInstances | AnonymousClient | appstream-center 2021-09-03 | 列出 Agent 实例 |
| CreateAgentIMGroup | AnonymousClient | appstream-center 2021-09-03 | 创建 IM 群组 |
| GetSkill | AnonymousClient | ecd 2025-07-30 | 获取 Skill 详情 |
| ListSkills | AnonymousClient | ecd 2025-07-30 | 列出 Skill 列表 |
| ListInstalledSkills | AnonymousClient | ecd 2025-07-30 | 列出已安装 Skill |
| ListCategories | AnonymousClient | ecd 2025-07-30 | 列出 Skill 分类 |
| SetSkillEnabled | AnonymousClient | ecd 2025-07-30 | 启用/禁用 Skill |
| GetOperationTask | AnonymousClient | ecd 2025-07-30 | 查询操作任务状态 |
| BatchGetOperationTask | AnonymousClient | ecd 2025-07-30 | 批量查询操作任务状态 |

### 7.3 售卖 Client (SalesClient, 无 AK/SK)

| API | 方法 | 版本 | 说明 |
|-----|------|------|------|
| AnonymousDescribeCreditPackageAgents | AnonymousClient (SalesClient) | ecd 2020-10-02 | 查询额度包绑定的 Agent 列表 |
| AnonymousDescribeCreditUsageInfo | AnonymousClient (SalesClient) | ecd 2020-10-02 | 查询 Credit 使用情况 |

### 7.4 Model 配置 API (AppstreamClient, 无 AK/SK)

| API | 方法 | 版本 | 说明 |
|-----|------|------|------|
| GetAgentInstanceModelConfig | AnonymousClient (AppstreamClient) | appstream-center 2021-09-03 | 获取 Agent 实例模型配置 |
| SetChannelGroupModel | AnonymousClient (AppstreamClient) | appstream-center 2021-09-03 | 设置频道群组模型 |

### 7.5 Desktop / FOTA API (AppstreamClient, 无 AK/SK)

| API | 方法 | 版本 | 说明 |
|-----|------|------|------|
| ApproveFotaUpdate | AnonymousClient (AppstreamClient) | appstream-center 2021-09-03 | 批准 Agent 桌面的 FOTA 固件更新 |
| UpdateAgentInstance | AnonymousClient (AppstreamClient) | appstream-center 2021-09-03 | 更新 Agent 实例属性（重命名等） |
| DismissAgentIMGroup | AnonymousClient (AppstreamClient) | appstream-center 2021-09-03 | 解散会话/IM 群组 |

---

## 七 · 附 0.4-0.6 模块架构映射

下表展示新增模块在 `model → service → router → cloudapi → manager` 各层的实现位置，便于快速定位代码与排查问题。

### 7-A Credit 模块（0.4 新增）

| 层级 | 文件 / 类型 | 关键定义 |
|------|-------------|---------|
| **model** | `model/credit.go` | `CreditPackageAgent`、`CreditUsageInfo`、`CreditUsageInfoItem`、`CreditUsageData` |
| **integrate (cloudapi)** | `internal/integrate/cloudapi/credit_api.go` | `AnonymousDescribeCreditPackageAgents`、`AnonymousDescribeCreditUsageInfo`（ecd 2020-10-02，调用 SalesClient） |
| **router** | `internal/router/credit_routes.go` | `CreditRouter.DescribeCreditPackageAgents`、`DescribeCreditUsageInfo`（直接调 SalesClient CloudAPI） |
| **service** | `internal/service/credit_service.go` | `CreditService` 委托 `CreditRouter`，统一加重试与错误分类 |
| **manager** | `manager/credit_manager.go`（或 `agent_manager.go` 扩展） | `CreditManager.DescribeCreditPackageAgents`、`DescribeCreditUsageInfo`，对外通过 `Client.BuildCreditManager(ctx)` 入口 |

调用链：`AgentManager.describeCreditPackageAgents` → `CreditService` → `CreditRouter` → `cloudapi.SalesClient.AnonymousDescribeCreditPackageAgents` → POP `ecd 2020-10-02`。

### 7-B Model 模块（0.5 新增）

| 层级 | 文件 / 类型 | 关键定义 |
|------|-------------|---------|
| **model** | `model/model_config.go` | `ModelConfig`、`ModelProvider`、`LlmInfo`、`SetChannelGroupModelResult` |
| **integrate (cloudapi)** | `internal/integrate/cloudapi/model_api.go` | `GetAgentInstanceModelConfig`、`SetChannelGroupModel`（appstream-center 2021-09-03，AnonymousClient） |
| **router** | `internal/router/model_routes.go` | `ModelRouter.GetAgentInstanceModelConfig`、`SetChannelGroupModel` |
| **service** | `internal/service/model_service.go` | `ModelService` 委托 `ModelRouter`，附带重试 |
| **manager** | `manager/model_manager.go` | `ModelManager.GetAgentInstanceModelConfig`、`SetChannelGroupModel`，对外通过 `Client.BuildModelManager(ctx)` 入口 |

调用链：`ModelManager.getAgentInstanceModelConfig` → `ModelService` → `ModelRouter` → `cloudapi.AppstreamClient.GetAgentInstanceModelConfig` → POP `appstream-center 2021-09-03`。

### 7-C Desktop / FOTA 模块（0.6 新增）

| 层级 | 文件 / 类型 | 关键定义 |
|------|-------------|---------|
| **model** | `model/agent.go`、`model/desktop.go` | Agent 新增字段 `agentPlatform`、`runtimeResourceInfo`、`fotaUpdate`；新增 `FotaUpdate{currentFotaVersion, newFotaVersion}`、`RuntimeResourceInfo`（已移除 `fotaVersion` 字段） |
| **integrate (cloudapi)** | `internal/integrate/cloudapi/agent_api.go`（扩展） | `ApproveFotaUpdate`、`UpdateAgentInstance`、`DismissAgentIMGroup`（appstream-center 2021-09-03） |
| **router** | `internal/router/agent_routes.go`、`internal/router/session_routes.go` | `AgentRoutes.ApproveFotaUpdate`、`AgentRoutes.UpdateAgentInstance`、`SessionRoutes.DismissSession` |
| **service** | `internal/service/agent_service.go` | 在 AgentService 中包裹 `ApproveFotaUpdate`、`UpdateAgentInstance`、`DismissSession` 的重试逻辑 |
| **manager** | `manager/agent_manager.go` | `AgentManager.ApproveFotaUpdate`、`UpdateAgentInstance`、`DismissSession` |

调用链：`AgentManager.approveFotaUpdate` → `AgentService` → `AgentRoutes.ApproveFotaUpdate` → `cloudapi.AppstreamClient.ApproveFotaUpdate` → POP `appstream-center 2021-09-03`。

> ⚠️ **Breaking Changes（0.6）**
> - `RuntimeResourceInfo.fotaVersion` 字段已移除，请统一从 `agent.fotaUpdate.currentFotaVersion` 读取当前 FOTA 版本。
> - `createSession` 不再接受 `welcomeMessage` 入参，底层保持 `SendWelcomeMessage=true` 默认发送欢迎语。

---

## 八、IM 封装 (openim 包)

公共 API 中不暴露 "OpenIM" 名称，通过 `IMClient()` / `IM*` 前缀隐藏底层实现。

### 8.1 方法清单 (全部接受 ctx)

| 方法 | 说明 | operationID |
|------|------|-------------|
| `Init(ctx)` | 初始化 SDK，设置同步回调 | init_{traceID} |
| `Login(ctx, userID, token)` | 登录，事件驱动等待同步完成 | login_{traceID} |
| `ReLogin(ctx, userID, token)` | Token 过期后重新登录，事件驱动等待同步 | relogin_{traceID} |
| `Logout(ctx)` | 登出 | logout_{traceID} |
| `GetLoginStatus(ctx)` | 获取登录状态 | get_login_status_{traceID} |
| `Close(ctx)` | 释放资源 (委托 Logout) | logout_{traceID} |
| `SendTextMessage(ctx, recvID, groupID, text)` | 发送文本消息 | create_text_message / send_message |
| `GetAdvancedHistoryMessageList(ctx, ...)` | 拉取历史消息 | get_history_message_list_{traceID} |
| `GetJoinedGroupList(ctx)` | 获取已加入群列表 | get_joined_groups_{traceID} |
| `JoinGroup(ctx, groupID, reqMsg)` | 加入群组 | join_group_{traceID} |
| `GetSpecifiedGroupsInfo(ctx, groupIDs)` | 查询指定群信息 | get_specified_groups_{traceID} |
| `GetConversationList(ctx, offset, count)` | 获取会话列表 | get_conversation_list_{traceID} |
| `GetSelfUserInfo(ctx)` | 获取当前用户信息 | get_self_user_info_{traceID} |
| `SetOnRecvNewMessage(handler)` | 设置在线消息接收回调 | - |
| `SetOnRecvOfflineNewMessage(handler)` | 设置离线消息接收回调 | - |
| `SetOnUserTokenExpired(handler)` | 设置 Token 过期回调 | - |
| `SetOnKickedOffline(handler)` | 设置被踢下线回调 | - |
| `SetOnConnectFailed(handler)` | 设置连接失败回调 | - |

### 8.2 文件拆分

| 文件 | 职责 |
|------|------|
| `client.go` | 生命周期: Init, Login, ReLogin, Logout, Close, GetLoginStatus, waitForSyncComplete |
| `message.go` | 消息: SendTextMessage, GetAdvancedHistoryMessageList + callbacks |
| `group.go` | 群组: GetJoinedGroupList, JoinGroup, GetSpecifiedGroupsInfo + callback |
| `user.go` | 用户: GetConversationList, GetSelfUserInfo + callback |
| `listener.go` | connListener (连接状态), advancedMsgListener, msgConversationListener (同步回调) |

---

## 九、鉴权路由策略

### 9.1 能力-权限矩阵

| 能力 | AuthCode |
|------|----------|
| GetAgentList | 可 |
| GetAgentStatus | 可 |
| CreateSession | 可 |
| SendMessage | 可 |
| GetHistory | 可 |
| SubscribeEvent | 可 |
| GetSkill | 可 |
| ListSkills | 可 |
| ListInstalledSkills | 可 |
| ListCategories | 可 |
| SetSkillEnabled | 可 |
| GetOperationTask | 可 |
| BatchGetOperationTask | 可 |
| DescribeCreditPackageAgents | 可 |
| DescribeCreditUsageInfo | 可 |
| GetAgentInstanceModelConfig | 可 |
| SetChannelGroupModel | 可 |

### 9.2 路由目标

```
AuthCode  ──> IM SDK (openim) + CloudAPI (匿名)
```

---

## 十、错误处理

### 10.1 错误层次

```
SDKError (基础)
├── NetworkError      ← 可重试
├── TimeoutError      ← 可重试
├── AuthError         ← 不可重试
├── PermissionError   ← 不可重试
├── BusinessError     ← 按错误码判断
├── RateLimitError    ← 可重试
├── ServerError       ← 可重试
└── APIError          ← 远程 API 错误 (含 HTTP 状态码, RawBody)
```

### 10.2 重试策略

- **Retryer**: 最多 MaxRetries 次 (默认 3), 指数退避 (200ms ~ 5s)
- **可重试判断**: ErrorHandler.IsRetryable() — NetworkError, TimeoutError, RateLimitError, ServerError
- **Service 层统一重试**: 所有 AgentService/SkillService 方法包裹 Retryer.Do()

---

## 十一、流式消息处理

### 11.1 两种订阅模式

| 模式 | 事件类型 | 行为 |
|------|---------|------|
| **最终消息模式** | `EventTypeMessage` | 忽略流式中间态，只接收最终完整消息 |
| **流式增量模式** | `EventTypeStreamMessage` | 实时接收增量流式块，最后块 `IsFinal=true` |

### 11.2 StreamHandler 工作原理

```
StreamHandler.ProcessMessage(msgJSON)
    |
    v
1. 解析消息，提取 sender (跳过用户自己的消息)
2. 检查 ex 字段中的流式元数据 (stream_group_id, is_streaming, is_run_final)
3. 如果是流式消息:
   a. 维护每个 streamID 的状态 (LongestContent, ShownUpToLength)
   b. 计算增量内容: content[ShownUpToLength:]
   c. 更新 ShownUpToLength
   d. 如果是最终块，清理状态
4. 返回: (incremental, isStreaming, isFinal, err)
```

### 11.3 使用示例

```go
// 最终消息模式 (简洁)
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeMessage},
}, func(event *model.Event) {
    if event.Message != nil {
        fmt.Printf("[%s]: %s\n", event.Message.Role, event.Message.Content)
    }
})

// 流式增量模式 (打印机效果)
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Message != nil {
        if event.Message.IsFinal {
            fmt.Println()  // 流式完成
        } else {
            fmt.Print(event.Message.Content)  // 增量打印
        }
    }
})

// 混合模式 (同时接收两种事件)
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeMessage,       // 非流式消息
        model.EventTypeStreamMessage, // 流式增量
    },
}, func(event *model.Event) {
    switch event.Type {
    case model.EventTypeStreamMessage:
        // 处理流式增量
    case model.EventTypeMessage:
        // 处理最终消息
    }
})
```

---

## 十二、使用示例

### 12.1 快速开始 (SingleAgentManager)

```go
package main

import (
    "context"
    "fmt"

    wuying "github.com/aliyun/wuying-sdk-go"
    "github.com/aliyun/wuying-sdk-go/config"
    "github.com/aliyun/wuying-sdk-go/manager"
)

func main() {
    ctx := context.Background()

    // 1. 创建客户端 (authCode 由外部 AK/SK 系统提前获取)
    client, _ := wuying.NewClient(
        wuying.ClientOptions{AuthCode: "your-auth-code"},
        &config.UserConfig{
            IMDataDir: "/path/to/im-data",  // 移动端必填
            IMPlatformID: 5,               // 5=Android, 6=iOS
        },
    )
    defer client.Close()

    // 2. 构建单 Agent (自动发现 Agent → 建群 → 问候)
    mgr, _ := client.BuildSingleAgentManager(ctx)

    fmt.Printf("Agent: %s, GroupID: %s\n", mgr.Agent().Name, mgr.GroupID())

    // 3. 发送消息
    msg, _ := mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
        Content: "你好，请帮我查一下云桌面",
    })
    fmt.Printf("Sent: %s\n", msg.Content)

    // 4. 订阅事件 (流式消息)
    handle, _ := mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
        EventTypes: []model.EventType{
            model.EventTypeMessage,
            model.EventTypeStreamMessage,
        },
    }, func(event *model.Event) {
        if event.Message == nil {
            return
        }
        switch event.Type {
        case model.EventTypeStreamMessage:
            if event.Message.IsFinal {
                fmt.Println()
            } else {
                fmt.Print(event.Message.Content)
            }
        case model.EventTypeMessage:
            fmt.Printf("[%s]: %s\n", event.Message.Role, event.Message.Content)
        }
    })
    defer handle.Unsubscribe()

    // 5. 拉取历史消息
    history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize: 20,
    })
    for _, m := range history.Messages {
        fmt.Printf("[%s] %s: %s\n", m.Role, m.Sender, m.Content)
    }
}
```

### 12.2 低级 IM 访问

```go
ctx := context.Background()

// 直接使用 IM Client
oiClient := wuyingClient.IMClient()
fmt.Printf("Login Status: %d\n", oiClient.GetLoginStatus(ctx))

// 发送单聊消息
oiClient.SendTextMessage(ctx, "recvUserID", "", "Hello")

// 查询群信息
groups, _ := oiClient.GetSpecifiedGroupsInfo(ctx, []string{"groupID"})

// 拉取会话列表
convJSON, _ := oiClient.GetConversationList(ctx, 0, 20)
```

---

## 十三、IoC 容器与依赖管理

### 13.1 ServiceContainer

所有服务通过 `sync.Once` 懒加载单例:

```
ServiceContainer
├── cfg             config.Config              (构造时注入，接口类型)
├── credential      auth.Credential            (构造时注入)
├── appstreamClient *cloudapi.AnonymousClient  (构造时立即创建 — 鉴权需要)
├── skillMgmtClient *cloudapi.AnonymousClient  (构造时立即创建 — Skill API 专用, ecd endpoint)
├── salesClient     *cloudapi.AnonymousClient  (构造时立即创建 — Credit API 专用, ecd.cn-shanghai endpoint)
├── imManager       *im.Manager                (构造时立即创建 — IM 能力聚合)
│
├── openimClient    *openim.Client             (sync.Once 懒加载 — 委托给 IMManager)
├── openIMRoutes    *router.OpenIMRoutes       (sync.Once 懒加载)
├── agentRoutes     *router.AgentRoutes        (sync.Once 懒加载)
├── sessionRoutes   *router.SessionRoutes      (sync.Once 懒加载)
├── messageRoutes   *router.MessageRoutes      (sync.Once 懒加载)
├── eventRoutes     *router.EventRoutes        (sync.Once 懒加载)
├── agentSvc        *service.AgentService      (sync.Once 懒加载)
├── skillRouter     *router.SkillRouter        (sync.Once 懒加载)
├── skillSvc        *service.SkillService      (sync.Once 懒加载)
├── creditRouter    *router.CreditRouter       (sync.Once 懒加载)
├── creditSvc       *service.CreditService     (sync.Once 懒加载)
├── modelRouter     *router.ModelRouter        (sync.Once 懒加载)
├── modelSvc        *service.ModelService      (sync.Once 懒加载)
├── cloudAPIClient  *cloudapi.Client           (sync.Once 懒加载 — AK/SK 签名, nil if not configured)
├── streamState     *model.StreamState         (sync.Once 懒加载 — 定义在 model 包)
└── eventCenter     EventCenter                (sync.Once 懒加载 — 全局事件中心)
```

### 13.2 初始化顺序

```
NewServiceContainer(cfg, credential)
    |
    ├── 创建 appstreamClient (即时, appstream-center endpoint)
    ├── 创建 skillMgmtClient (即时, ecd endpoint)
    ├── 创建 salesClient (即时, ecd.cn-shanghai endpoint, 10s 超时)
    ├── 创建 imManager (即时)
    ├── 注入 cloudapi logger (module=cloudapi)
    ├── 注入 skillMgmtClient logger (module=cloudapi-skill-mgmt)
    ├── 注入 salesClient logger (module=cloudapi-sales)
    |
    └── [AuthCode] setupAuthCodeRefreshers()
            ├── 注入 TokenRefresher (GetStsToken)
            ├── 注入 LoginTokenRefresher (RefreshLoginToken)
            └── StartAutoRefresh(ctx) — 后台定时刷新

首次调用 IMClient():
    └── IMManager.Client()
            ├── ConsumerUserGetExtToken → IM Token + 端点
            ├── openim.NewClient(cfg, apiAddr, wsAddr)
            ├── oiClient.Init(ctx) + Login(ctx)
            ├── 设置连接监听器 (Token 过期自动刷新)
            └── 保存 imUserID
```

### 13.3 IM 管理器职责

```
internal/im/manager.go
    |
    ├── Client()          ← IM 客户端初始化 (懒加载 + sync.Once)
    ├── RefreshToken()    ← Token 过期刷新流程
    ├── UserID()          ← 获取 IM 用户 ID
    └── initialize()      ← 内部初始化逻辑
            ├── ConsumerUserGetExtToken (带 PlatformId)
            ├── 端点协议前缀处理 (https:// / wss://)
            ├── openim.Init() + Login()
            └── 设置 imUserID
```

---

## 十四、关键设计决策

| 决策点 | 选择 | 理由 |
|--------|------|------|
| 语言 | Go (首版) | 云原生友好, OpenIM SDK 原生 Go |
| 架构 | Client/Service/Router/Integrate 四层 | 职责清晰, 易于维护 |
| 依赖注入 | IoC Container + sync.Once | 懒加载, 避免循环依赖 |
| IM 封装 | 公共 API 隐藏 "OpenIM" 名称 | IM 层可替换, 降低耦合 |
| 配置 | UserConfig + Config 接口 | 内外分离，用户仅见 7 个字段，内部硬编码 cn-hangzhou |
| 包组织 | model/auth/cloudapi 分离 | 公共接口放 model，内部实现放 internal/auth，底层工具放 cloudapi |
| 鉴权方式 | 仅支持 AuthCode | 首版简化，Credential 接口预留扩展能力 |
| operationID | trace.OperationID(ctx, method) 动态生成 | 可追踪, 可关联请求链路 |
| 日志 | 缓存 logger + module 标签 | 减少链式访问, 分模块过滤 |
| 错误处理 | Service 层统一重试 + ErrorHandler 分类 | 集中管理, 业务层无需关心 |
| 命名规范 | Go 标准 (无 Get 前缀, ID 全大写) | 符合 Go 社区惯例 |
| 流式处理 | Service 层 StreamHandler | 多 Manager 复用, 职责分离 |
| 连接管理 | IMManager 监听 + 自动刷新 | 自动 Token 刷新, 用户无感知 |
| IM 端点 | ConsumerUserGetExtToken 直接返回 | 简化流程，移除 DescribeWuyingSdkConfig 调用 |
| IM 管理器 | 独立 internal/im/ 包 | 职责分离，容器仅负责生命周期管理 |
| 接口包 | internal/interfaces/ | 更准确反映职责（接口定义） |

---

## 十五、近期重构记录

### 15.1 重构内容

| 时间 | 变更 | 说明 |
|------|------|------|
| 2026-04-08 | 移除 DescribeWuyingSdkConfig | IM 端点直接从 ConsumerUserGetExtToken 获取 |
| 2026-04-08 | 修复 WS 端点前缀 Bug | wss:// 前缀重复问题 (检查条件改为 [:4] != "wss:") |
| 2026-04-08 | IM 管理器独立 | 创建 internal/im/ 包，容器职责简化 |
| 2026-04-08 | IoC 包重命名 | internal/ioc/ → internal/interfaces/ |
| 2026-04-08 | 修复 LoginToken 获取 | 使用 cred.LoginToken() 替代 TokenInfo() 前缀 |
| 2026-04-08 | 添加 PlatformId 参数 | ConsumerUserGetExtToken 请求添加 PlatformId |
| 2026-04-09 | IM 初始化优化：事件驱动等待同步 | 使用 OnSyncServerFinish 回调替代轮询，解决首次创建数据库查不到会话问题 |
| 2026-04-09 | 移除冗余等待逻辑 | 删除 waitForOpenIMReady、isLoginIncompleteError，简化 InitOpenIMClient |
| 2026-04-09 | 优化 checkOpenIMDatabase 调用时机 | 仅在缓存复用时检查，首次初始化跳过 |
| 2026-04-09 | 移除 IM Fallback 配置 | IMAPIFallback/IMWSFallback 不再需要 |
| 2026-04-09 | 移除 ECDEndpoint 配置 | ECD 客户端不再需要 |
| 2026-04-09 | 移除 APIKey 支持 | ClientOptions 仅保留 AuthCode |
| 2026-04-09 | 移除 config_api.go | DescribeWuyingSdkConfig 相关代码删除 |
| 2026-04-14 | Skill 模块独立化重构 | SkillRouter/SkillService/SkillManager 从 Agent 体系中剥离为独立结构体 |
| 2026-04-14 | Container 新增 Skill 访问方法 | 新增 SkillRouter()/SkillService() 懒加载单例 |
| 2026-04-14 | Client 新增 BuildSkillManager | 支持独立于 Agent/IM 的 Skill 管理入口 |
| 2026-04-16 | 新增 SkillMgmtClient | Skill API 使用独立的 ecd endpoint AnonymousClient (SkillMgmtEndpoint) |
| 2026-04-16 | SkillManager 新增 ListInstalledSkills | Manager 层第 4 个公开 API，查询指定桌面已安装的 Skill |
| 2026-04-16 | 08_skill_demo 扩展为 9 步流程 | 新增 ListInstalledSkills + DesktopID 条件分支 + 验证步骤 |
| 2026-04-16 | ListSkills 新增 4 个过滤参数 | 全层新增 SupplierType、SkillChannel、CategoryId、Filter 参数支持 |
| 2026-04-17 | TaskPoller 全局轮询器 | 重构 SetSkillEnabledAndWait，由独立轮询改为全局统一轮询，提升效率 |
| 2026-04-22 | ListSkills Manager 层暂时未导出 | listSkills 改为小写未导出，对外 Skill API 缩减为 3 个：ListCategories、ListInstalledSkills、SetSkillEnabled。内部 Service/Router/CloudAPI 层保留不动 |
| 2026-04-22 | Node.js SDK TaskPoller 全局统一轮询 | 新增 task-poller.ts，SkillService 集成 TaskPoller 替代独立 while 循环轮询。与 Go SDK 设计对齐：pollInterval=2s, maxBatchSize=100, initialDelay=500ms |
| 2026-04-22 | Node.js SDK ListSkills 暂时未导出 | skill-manager.ts 中 listSkills 改为 private，对外仅暴露 listCategories、listInstalledSkills、setSkillEnabled 三个 API |
| 2026-04-22 | Node.js SDK close() 优雅关闭 | SkillService 新增 close() 方法，Container 的 close()/reset() 中调用，关闭 TaskPoller |
| 2026-04-22 | Demo HTML 更新 | 删除 listSkills 分类区域，setSkillEnabled 回调打印时间和任务详情 |

---

## 十六、后续扩展计划

### 16.1 待实现能力

| 能力 | 说明 | 优先级 |
|------|------|--------|
| ApiKey 路由实现 | Router 层 ApiKey 分支 | P1 |
| AkSk 完整路由 | 通过 Cloud API 的完整 Agent 管理 | P1 |
| 多 Agent 管理器 | AgentManager (多会话并行) | P2 |
| 云电脑资源 | 连接/绑定/Session 拉起 | P2 |
| 云应用资源 | 连接/绑定/Session 拉起 | P2 |
| 单元测试 | mock 测试各层 | P1 |
| 集成测试 | 端到端场景测试 | P2 |

### 16.2 多语言扩展

```
wuying-sdk-java/    <-- Java 实现 (相同四层架构)
wuying-sdk-python/  <-- Python 实现
wuying-sdk-nodejs/  <-- Node.js 实现
```
