# Interfaces 逻辑文档

## 文件概述

`interfaces.go` 定义了 Wuying SDK 内部的核心接口，作为各组件之间的契约。它采用了依赖倒置原则（Dependency Inversion Principle），使得高层模块（如路由层）不依赖于低层模块（如具体的客户端实现），而是两者都依赖于抽象接口。该文件是整个 SDK 架构中解耦的关键。

**文件路径**: `internal/interfaces/interfaces.go`

## 依赖导入

```go
import (
    "context"

    "github.com/aliyun/wuying-sdk-go/config"
    "github.com/aliyun/wuying-sdk-go/internal/im"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/openim"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 类型定义

### Container 接口

```go
type Container interface {
    Config() config.Config
    Credential() model.Credential
    AppstreamClient() *cloudapi.AnonymousClient
    SkillMgmtClient() *cloudapi.AnonymousClient
    IMManager() *im.Manager
    IMClient() (*openim.Client, error)
    GetIMUserID() string
    RefreshIMToken(ctx context.Context) error
    AgentRoutes() AgentRoutes
    SessionRoutes() SessionRoutes
    MessageRoutes() MessageRoutes
    EventRoutes() EventRoutes
    OpenIMRoutes() OpenIMRoutes
    AgentService() AgentService
    SkillRouter() SkillRouter
    SkillService() SkillService
    CreditRouter() CreditRouter
    CreditService() CreditService
    CloudAPIClient() *cloudapi.Client
    StreamState() *model.StreamState
    EventCenter() EventCenter
}
```

`Container` 是依赖注入容器接口，提供对所有共享单例的访问。每个组件只接收这个容器接口，而不是具体的依赖项。

#### 方法说明

| 方法名 | 返回值 | 说明 |
|--------|--------|------|
| `Config()` | `config.Config` | 获取 SDK 配置 |
| `Credential()` | `model.Credential` | 获取当前认证凭证 |
| `AppstreamClient()` | `*cloudapi.AnonymousClient` | 获取 CloudAPI 匿名客户端（Agent API 用） |
| `SkillMgmtClient()` | `*cloudapi.AnonymousClient` | 获取 Skill API 专用 CloudAPI 匿名客户端（独立 ECD endpoint） |
| `IMManager()` | `*im.Manager` | 获取 IM 管理器 |
| `IMClient()` | `(*openim.Client, error)` | 获取已初始化的 IM 客户端。对于非 AuthCode 凭证返回 `(nil, nil)` |
| `GetIMUserID()` | `string` | 获取 IM 用户 ID（来自 ConsumerUserGetExtToken） |
| `RefreshIMToken(ctx)` | `error` | 刷新 IM Token |
| `AgentRoutes()` | `AgentRoutes` | 获取 Agent 路由（拆分后） |
| `SessionRoutes()` | `SessionRoutes` | 获取 Session 路由（拆分后） |
| `MessageRoutes()` | `MessageRoutes` | 获取 Message 路由（拆分后） |
| `EventRoutes()` | `EventRoutes` | 获取 Event 路由（拆分后） |
| `OpenIMRoutes()` | `OpenIMRoutes` | 获取 OpenIM 路由（拆分后） |
| `AgentService()` | `AgentService` | 获取 Agent 服务 |
| `SkillRouter()` | `SkillRouter` | 获取 Skill 路由器（独立单例） |
| `SkillService()` | `SkillService` | 获取 Skill 服务（独立单例） |
| `CreditRouter()` | `CreditRouter` | 获取 Credit 路由器（积分相关） |
| `CreditService()` | `CreditService` | 获取 Credit 服务（积分相关） |
| `CloudAPIClient()` | `*cloudapi.Client` | 获取 AK/SK 签名的 CloudAPI 客户端 |
| `StreamState()` | `*model.StreamState` | 获取流式消息聚合状态（懒加载，定义在 model 包） |
| `EventCenter()` | `EventCenter` | 获取全局事件中心 |

### AgentRoutes 接口

```go
type AgentRoutes interface {
    GetAgentList(ctx context.Context, pageNum, pageSize int) ([]*model.Agent, int, error)
    GetAgentStatus(ctx context.Context, agentID string) (*model.Agent, error)
}
```

`AgentRoutes` 定义了 Agent 相关的路由操作接口，由 `router.AgentRoutes` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `GetAgentList` | 获取 Agent 列表 | 返回 Agent 列表和总数 |
| `GetAgentStatus` | 获取 Agent 状态 | 返回指定 Agent 的信息 |

### SessionRoutes 接口

```go
type SessionRoutes interface {
    CreateSession(ctx context.Context, agent *model.Agent) (*model.Session, error)
    ListSessions(ctx context.Context) ([]*model.Session, error)
    QuerySession(ctx context.Context, sessionID string) (*model.Session, error)
}
```

`SessionRoutes` 定义了 Session 相关的路由操作接口，由 `router.SessionRoutes` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `CreateSession` | 创建会话 | 为 Agent 创建新会话 |
| `ListSessions` | 列出会话 | 获取当前用户的所有会话 |
| `QuerySession` | 查询会话 | 获取指定会话的信息 |

### MessageRoutes 接口

```go
type MessageRoutes interface {
    GetGroupInfo(ctx context.Context, groupIDs []string) ([]*model.GroupInfo, error)
    SendTextMessage(ctx context.Context, sessionID, content string) (*model.Message, error)
    SendImageMessage(ctx context.Context, sessionID, imagePath string) (*model.Message, error)
    SendFileMessage(ctx context.Context, sessionID, filePath string) (*model.Message, error)
    SendMergerMessage(ctx context.Context, sessionID string, messageIDs []string, title string, summaries []string) (*model.Message, error)
    SendCompositeMessage(ctx context.Context, sessionID string, req *model.MergerMessageRequest) (*model.Message, error)
    GetSessionHistoryMessageList(ctx context.Context, sessionID string, lastMessageID string, pageSize int) ([]*model.Message, int, string, bool, error)
}
```

`MessageRoutes` 定义了消息相关的路由操作接口，由 `router.MessageRoutes` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `GetGroupInfo` | 获取群组信息 | 返回指定群组的信息列表 |
| `SendTextMessage` | 发送文本消息 | 在会话中发送文本消息 |
| `SendImageMessage` | 发送图片消息 | 在会话中发送图片消息 |
| `SendFileMessage` | 发送文件消息 | 在会话中发送文件消息 |
| `SendMergerMessage` | 发送合并消息 | 将多条消息合并发送 |
| `SendCompositeMessage` | 发送复合消息 | 发送包含文本/图片/文件的复合消息 |
| `GetSessionHistoryMessageList` | 获取历史消息 | 使用游标分页获取历史消息 |

### EventRoutes 接口

```go
type EventRoutes interface {
    SubscribeEvent(sessionID string, eventTypes []model.EventType, cb func(eventType model.EventType, payload interface{})) func()
}
```

`EventRoutes` 定义了事件订阅相关的路由操作接口，由 `router.EventRoutes` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `SubscribeEvent` | 订阅事件 | 订阅会话事件，返回取消函数 |

### OpenIMRoutes 接口

```go
type OpenIMRoutes interface {
    InitOpenIMClient() (*openim.Client, error)
}
```

`OpenIMRoutes` 定义了 OpenIM 客户端初始化和权限检查的路由接口，由 `router.OpenIMRoutes` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `InitOpenIMClient` | 初始化 IM 客户端 | 返回 IM 客户端单例 |

### SkillRouter 接口

```go
type SkillRouter interface {
    GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error)
    ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error)
    ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error)
    ListCategories(ctx context.Context) ([]*model.SkillCategory, error)
    SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error)
    GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error)
    BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error)
    ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error)
    EntInstallSkills(ctx context.Context, identityId string, skillIDs []string) (*model.EntInstallSkillsResult, error)
    EntUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) (*model.EntUninstallSkillsResult, error)
}
```

`SkillRouter` 定义了 Skill 相关的路由接口，由独立的 `router.SkillRouter` 结构体实现。与 `AgentRouter` 完全解耦，不依赖 Agent/IM 组件。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `GetSkill` | 获取技能详情 | 指定技能 ID 和渠道 |
| `ListSkills` | 获取技能列表 | 支持按技能 ID、供应商类型、技能渠道、分类 ID 过滤，以及模糊搜索和分页 |
| `ListInstalledSkills` | 获取已安装技能 | 指定 identityId、分类、名称过滤 |
| `ListCategories` | 获取技能分类 | 返回所有分类 |
| `SetSkillEnabled` | 启用/禁用技能 | 返回任务 ID 列表 |
| `GetOperationTask` | 查询操作任务 | 查询单个任务状态 |
| `BatchGetOperationTask` | 批量查询操作任务 | 批量查询任务状态 |
| `ListAgentAuthedSkills` | 获取 Agent 已授权技能 | 指定 identityId，支持 agentPlatform/agentProvider 过滤 |
| `EntInstallSkills` | 企业安装技能 | 返回安装结果 |
| `EntUninstallSkills` | 企业卸载技能 | 返回卸载结果 |

### AgentService 接口

```go
type AgentService interface {
    GetAgentList(ctx context.Context, pageNum, pageSize int) ([]*model.Agent, int, error)
    GetAgentStatus(ctx context.Context, agentID string) (*model.Agent, error)
    CreateSession(ctx context.Context, agent *model.Agent) (*model.Session, error)
    ListSessions(ctx context.Context) ([]*model.Session, error)
    GetGroupInfo(ctx context.Context, groupIDs []string) ([]*model.GroupInfo, error)
    SendTextMessage(ctx context.Context, sessionID, content string) (*model.Message, error)
    SendImageMessage(ctx context.Context, sessionID, imagePath string) (*model.Message, error)
    SendFileMessage(ctx context.Context, sessionID, filePath string) (*model.Message, error)
    SendMergerMessage(ctx context.Context, sessionID string, messageIDs []string, title string, summaries []string) (*model.Message, error)
    SendCompositeMessage(ctx context.Context, sessionID string, req *model.MergerMessageRequest) (*model.Message, error)
    GetSessionHistoryMessageList(ctx context.Context, sessionID string, lastMessageID string, pageSize int) ([]*model.Message, int, string, bool, error)
    SubscribeEvent(sessionID string, eventTypes []model.EventType, callback func(event *model.Event)) func()
}
```

`AgentService` 定义了 Agent 服务层的接口，由 `service.AgentService` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `GetAgentList` | 获取 Agent 列表 | 返回 Agent 列表和总数 |
| `GetAgentStatus` | 获取 Agent 状态 | 返回指定 Agent 的信息 |
| `CreateSession` | 创建会话 | 为 Agent 创建新会话 |
| `ListSessions` | 列出会话 | 获取当前用户的所有会话 |
| `GetGroupInfo` | 获取群组信息 | 返回指定群组的信息列表 |
| `SendTextMessage` | 发送文本消息 | 在会话中发送文本消息 |
| `SendImageMessage` | 发送图片消息 | 在会话中发送图片消息 |
| `SendFileMessage` | 发送文件消息 | 在会话中发送文件消息 |
| `SendMergerMessage` | 发送合并消息 | 将多条消息合并发送 |
| `SendCompositeMessage` | 发送复合消息 | 发送包含文本/图片/文件的复合消息 |
| `GetSessionHistoryMessageList` | 获取历史消息 | 使用游标分页获取历史消息 |
| `SubscribeEvent` | 订阅事件 | 订阅会话事件，返回取消函数 |

### SkillService 接口

```go
type SkillService interface {
    GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error)
    ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error)
    ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error)
    ListCategories(ctx context.Context) ([]*model.SkillCategory, error)
    SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error)
    SetSkillEnabledAndWait(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]*model.OperationTask, error)
    GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error)
    BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error)
    ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error)
    EntInstallSkills(ctx context.Context, identityId string, skillIDs []string) (*model.EntInstallSkillsResult, error)
    EntInstallSkillsAndWait(ctx context.Context, identityId string, skillIDs []string) ([]*model.OperationTask, error)
    EntUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) (*model.EntUninstallSkillsResult, error)
    EntUninstallSkillsAndWait(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) ([]*model.OperationTask, error)
    Close() error
}
```

`SkillService` 定义了 Skill 服务层的接口，由独立的 `service.SkillService` 结构体实现。与 `AgentService` 完全解耦，拥有独立的重试器和错误处理器。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `GetSkill` | 获取技能详情 | 指定技能 ID 和渠道 |
| `ListSkills` | 获取技能列表 | 支持多维度过滤和分页 |
| `ListInstalledSkills` | 获取已安装技能 | 指定 identityId、分类、名称过滤 |
| `ListCategories` | 获取技能分类 | 返回所有分类 |
| `SetSkillEnabled` | 启用/禁用技能 | 返回任务 ID 列表 |
| `SetSkillEnabledAndWait` | 启用/禁用并等待完成 | 内部委托给 TaskPoller 轮询 |
| `GetOperationTask` | 查询操作任务 | 查询单个任务状态 |
| `BatchGetOperationTask` | 批量查询操作任务 | 批量查询任务状态 |
| `ListAgentAuthedSkills` | 获取 Agent 已授权技能 | 指定 identityId，支持 agentPlatform/agentProvider 过滤 |
| `EntInstallSkills` | 企业安装技能 | 返回安装结果 |
| `EntInstallSkillsAndWait` | 企业安装并等待完成 | 轮询至完成 |
| `EntUninstallSkills` | 企业卸载技能 | 返回卸载结果 |
| `EntUninstallSkillsAndWait` | 企业卸载并等待完成 | 轮询至完成 |
| `Close` | 关闭服务 | 释放资源，停止 TaskPoller |

#### Close 方法说明

`Close()` 方法用于释放 SkillService 使用的资源，主要包括停止内部的 TaskPoller 后台 goroutine。

**使用场景：**
- SDK 客户端关闭时（`Client.Close()` 会自动调用）
- 需要释放 Skill 相关资源时

**实现细节：**
```go
func (s *SkillService) Close() error {
    if s.taskPoller != nil {
        s.taskPoller.Stop()
    }
    return nil
}
```

#### 与 Agent 路由/服务的差异

| 方面 | Agent 路由/服务 | SkillRouter/SkillService |
|------|-------------|------------|
| 路由实现 | 按职责拆分为 `AgentRoutes`/`SessionRoutes`/`MessageRoutes`/`EventRoutes`/`OpenIMRoutes` | 独立的 `SkillRouter` 单一结构体 |
| 服务实现 | `AgentService` | `SkillService` |
| 依赖 IM | 是 | 否 |
| `SetSkillEnabledAndWait` | —（不存在） | 存在，内建轮询机制 |
| SubscribeEvent 回调 | Router: `(eventType, payload)` / Service: `*model.Event` | 不涉及 |

服务层使用更高层的 `model.Event` 作为回调参数，而路由层使用原始的 `(eventType, payload)` 对。

### CreditRouter 接口

```go
type CreditRouter interface {
    DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error)
    DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error)
}
```

`CreditRouter` 定义了 Credit（积分）相关的路由接口，由 `router.CreditRouter` 实现。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `DescribeCreditPackageAgents` | 查询积分包 Agent | 返回绑定积分包的 Agent 列表 |
| `DescribeCreditUsageInfo` | 查询积分使用信息 | 返回积分使用详情 |

### CreditService 接口

```go
type CreditService interface {
    DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error)
    DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error)
}
```

`CreditService` 定义了 Credit 服务层的接口，由 `service.CreditService` 实现。提供重试和错误分类能力。

#### 方法说明

| 方法名 | 功能 | 说明 |
|--------|------|------|
| `DescribeCreditPackageAgents` | 查询积分包 Agent | 带重试的积分包 Agent 查询 |
| `DescribeCreditUsageInfo` | 查询积分使用信息 | 带重试的积分使用查询 |

## 接口关系图

```
                        +-------------------+
                        |     Container     |
                        +-------------------+
                        | Config()          |
                        | Credential()      |
                        | AppstreamClient() |
                        | SkillMgmtClient() |
                        | IMManager()       |
                        | IMClient()        |
                        | GetIMUserID()     |
                        | RefreshIMToken()  |
                        | AgentRoutes()     |
                        | SessionRoutes()   |
                        | MessageRoutes()   |
                        | EventRoutes()     |
                        | OpenIMRoutes()    |
                        | AgentService()    |
                        | SkillRouter()     |
                        | SkillService()    |
                        | CreditRouter()    |
                        | CreditService()   |
                        | CloudAPIClient()  |
                        | StreamState()     |
                        | EventCenter()     |
                        +--------+----------+
                                 |
       +----------+---------+---+---+---------+----------+
       |          |         |       |         |          |
       v          v         v       v         v          v
+-----------++---------++---------++---------++---------++-----------+
|AgentRoutes||Session  ||Message  ||Event    ||OpenIM   ||AgentService|
+-----------+|Routes   ||Routes   ||Routes   ||Routes   |+-----------+
|GetAgentList|+---------++---------++---------++---------+|GetAgentList|
|GetAgentSta||CreateSes||GetGroup ||Subscribe||InitOpenIM||GetAgentSta|
+-----------+|ListSess ||SendText ||Event    ||Client   ||CreateSess |
     ^       |QuerySess||SendImage|+---------++---------+|ListSessions|
     |       +---------+|SendFile |    ^          ^      |GetGroupInfo|
     |           ^      |SendMerg |    |          |      |SendTextMsg |
     |           |      |SendComp |    |          |      |SendImage   |
     |           |      |GetHist  |    |          |      |SendFile    |
     |           |      +---------+    |          |      |SendMerger  |
     |           |           ^         |          |      |SendComposite|
     |           |           |         |          |      |GetHistory  |
     |    (实现: router.AgentRoutes,    |          |      |SubscribeEvt|
     |     router.SessionRoutes,       |          |      +-----------+
     |     router.MessageRoutes,       |          |           ^
     |     router.EventRoutes,         |          |           |
     |     router.OpenIMRoutes)        |          |     (实现: service.
     +---+-------+-------+------------+----------+      AgentService)
         |
   +-----+-------+-------+-------+-------+
   |             |        |       |       |
   v             v        v       v       v
+-----------++-----------++-----------++-----------++-----------+
|SkillRouter||SkillService|CreditRouter|CreditSvc  |StreamState|
+-----------++-----------++-----------++-----------++-----------+
|GetSkill   ||GetSkill    |DescPkgAgnt|DescPkgAgnt|| Update()  |
|ListSkills ||ListSkills  |DescUsage  |DescUsage  || Flush()   |
|ListInstall||ListInstall |+-----------++-----------++-----------+
|ListCateg  ||ListCateg   |  (model包)
|SetEnabled ||SetEnabled  |
|BatchGetOp ||GetOpTask   |
|ListAuthed ||BatchGetOp  |
|EntInstall ||ListAuthed  |
|EntUninst  ||EntInstall  |
+-----------+|EntInstAndWait|
     ^       |EntUninst  |
     |       |EntUninstAndWait|
(实现: router.|Close      |
 SkillRouter)+-----------+
                   ^
             (实现: service.
              SkillService)
```

## 依赖倒置原则的应用

```
高层模块 (用户代码)
    |
    | 依赖
    v
抽象接口 (interfaces.go)
    ^              ^
    |              |
    | 实现         | 实现
    |              |
低层模块 (router/)  低层模块 (service/)
```

通过 `interfaces.go`，实现了以下解耦：

1. **路由层** 只依赖 `Container` 接口，不依赖具体实现
2. **服务层** 同样只依赖接口，可以独立测试
3. **容器** 提供所有依赖的具体实现
4. **接口隔离**：不同模块只需要它们需要的接口（如路由按职责拆分为独立接口，各组件只依赖所需的路由接口）

## 伪代码

```
// Container 接口 - 依赖注入容器
INTERFACE Container:
    METHOD Config() -> Config
    METHOD Credential() -> Credential
    METHOD AppstreamClient() -> *AnonymousClient
    METHOD SkillMgmtClient() -> *AnonymousClient
    METHOD IMManager() -> *im.Manager
    METHOD IMClient() -> (*openim.Client, error)
    METHOD GetIMUserID() -> string
    METHOD RefreshIMToken(ctx) -> error
    METHOD AgentRoutes() -> AgentRoutes
    METHOD SessionRoutes() -> SessionRoutes
    METHOD MessageRoutes() -> MessageRoutes
    METHOD EventRoutes() -> EventRoutes
    METHOD OpenIMRoutes() -> OpenIMRoutes
    METHOD AgentService() -> AgentService
    METHOD SkillRouter() -> SkillRouter
    METHOD SkillService() -> SkillService
    METHOD CreditRouter() -> CreditRouter
    METHOD CreditService() -> CreditService
    METHOD CloudAPIClient() -> *cloudapi.Client
    METHOD StreamState() -> *model.StreamState
    METHOD EventCenter() -> EventCenter


// AgentRoutes 接口 - Agent 路由
INTERFACE AgentRoutes:
    METHOD GetAgentList(ctx, pageNum, pageSize) -> (agents, totalCount, error)
    METHOD GetAgentStatus(ctx, agentID) -> (agent, error)


// SessionRoutes 接口 - 会话路由
INTERFACE SessionRoutes:
    METHOD CreateSession(ctx, agent) -> (session, error)
    METHOD ListSessions(ctx) -> (sessions, error)
    METHOD QuerySession(ctx, sessionID) -> (session, error)


// MessageRoutes 接口 - 消息路由
INTERFACE MessageRoutes:
    METHOD GetGroupInfo(ctx, groupIDs) -> (groups, error)
    METHOD SendTextMessage(ctx, sessionID, content) -> (message, error)
    METHOD SendImageMessage(ctx, sessionID, imagePath) -> (message, error)
    METHOD SendFileMessage(ctx, sessionID, filePath) -> (message, error)
    METHOD SendMergerMessage(ctx, sessionID, messageIDs, title, summaries) -> (message, error)
    METHOD SendCompositeMessage(ctx, sessionID, req) -> (message, error)
    METHOD GetSessionHistoryMessageList(ctx, sessionID, lastMessageID, pageSize) -> (messages, count, nextCursor, hasMore, error)


// EventRoutes 接口 - 事件路由
INTERFACE EventRoutes:
    METHOD SubscribeEvent(sessionID, eventTypes, callback) -> unsubscribeFunc


// OpenIMRoutes 接口 - OpenIM 路由
INTERFACE OpenIMRoutes:
    METHOD InitOpenIMClient() -> (*openim.Client, error)


// SkillRouter 接口 - Skill 路由能力
INTERFACE SkillRouter:
    METHOD GetSkill(ctx, skillID, skillChannel) -> (skillInfo, error)
    METHOD ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber) -> (skills, error)
    METHOD ListInstalledSkills(ctx, identityId, categoryID, skillName) -> (installedSkills, error)
    METHOD ListCategories(ctx) -> (categories, error)
    METHOD SetSkillEnabled(ctx, identityId, skillNames, enabled) -> (taskIDs, error)
    METHOD GetOperationTask(ctx, taskID) -> (operationTask, error)
    METHOD BatchGetOperationTask(ctx, taskIDs) -> (operationTasks, error)


// AgentService 接口 - Agent 服务层
INTERFACE AgentService:
    METHOD GetAgentList(ctx, pageNum, pageSize) -> (agents, totalCount, error)
    METHOD GetAgentStatus(ctx, agentID) -> (agent, error)
    METHOD CreateSession(ctx, agent) -> (session, error)
    METHOD ListSessions(ctx) -> (sessions, error)
    METHOD GetGroupInfo(ctx, groupIDs) -> (groups, error)
    METHOD SendTextMessage(ctx, sessionID, content) -> (message, error)
    METHOD SendImageMessage(ctx, sessionID, imagePath) -> (message, error)
    METHOD SendFileMessage(ctx, sessionID, filePath) -> (message, error)
    METHOD SendMergerMessage(ctx, sessionID, messageIDs, title, summaries) -> (message, error)
    METHOD SendCompositeMessage(ctx, sessionID, req) -> (message, error)
    METHOD GetSessionHistoryMessageList(ctx, sessionID, lastMessageID, pageSize) -> (messages, count, nextCursor, hasMore, error)
    METHOD SubscribeEvent(sessionID, eventTypes, callback) -> unsubscribeFunc


// SkillRouter 接口 - Skill 路由能力（含新增方法）
INTERFACE SkillRouter:
    METHOD GetSkill(ctx, skillID, skillChannel) -> (skillInfo, error)
    METHOD ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber) -> (skills, error)
    METHOD ListInstalledSkills(ctx, identityId, categoryID, skillName) -> (installedSkills, error)
    METHOD ListCategories(ctx) -> (categories, error)
    METHOD SetSkillEnabled(ctx, identityId, skillNames, enabled) -> (taskIDs, error)
    METHOD GetOperationTask(ctx, taskID) -> (operationTask, error)
    METHOD BatchGetOperationTask(ctx, taskIDs) -> (operationTasks, error)
    METHOD ListAgentAuthedSkills(ctx, identityId, pageSize, pageNumber) -> (result, error)
    METHOD EntInstallSkills(ctx, identityId, skillIDs) -> (result, error)
    METHOD EntUninstallSkills(ctx, identityId, skillInfos) -> (result, error)


// SkillService 接口 - Skill 服务层（含新增方法）
INTERFACE SkillService:
    METHOD GetSkill(ctx, skillID, skillChannel) -> (skillInfo, error)
    METHOD ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber) -> (skills, error)
    METHOD ListInstalledSkills(ctx, identityId, categoryID, skillName) -> (installedSkills, error)
    METHOD ListCategories(ctx) -> (categories, error)
    METHOD SetSkillEnabled(ctx, identityId, skillNames, enabled) -> (taskIDs, error)
    METHOD SetSkillEnabledAndWait(ctx, identityId, skillNames, enabled) -> (operationTasks, error)
    METHOD GetOperationTask(ctx, taskID) -> (operationTask, error)
    METHOD BatchGetOperationTask(ctx, taskIDs) -> (operationTasks, error)
    METHOD ListAgentAuthedSkills(ctx, identityId, pageSize, pageNumber) -> (result, error)
    METHOD EntInstallSkills(ctx, identityId, skillIDs) -> (result, error)
    METHOD EntInstallSkillsAndWait(ctx, identityId, skillIDs) -> (operationTasks, error)
    METHOD EntUninstallSkills(ctx, identityId, skillInfos) -> (result, error)
    METHOD EntUninstallSkillsAndWait(ctx, identityId, skillInfos) -> (operationTasks, error)
    METHOD Close() -> error


// CreditRouter 接口 - Credit 路由
INTERFACE CreditRouter:
    METHOD DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent) -> (agents, error)
    METHOD DescribeCreditUsageInfo(ctx, req) -> (usageInfo, error)


// CreditService 接口 - Credit 服务层
INTERFACE CreditService:
    METHOD DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent) -> (agents, error)
    METHOD DescribeCreditUsageInfo(ctx, req) -> (usageInfo, error)




```

## 注意事项

1. **接口稳定性**: `interfaces.go` 中的接口是 SDK 内部契约，修改这些接口会影响所有实现方和调用方
2. **路由拆分**: Agent 相关路由已按职责拆分为 `AgentRoutes`/`SessionRoutes`/`MessageRoutes`/`EventRoutes`/`OpenIMRoutes` 五个独立接口，每个接口由对应的 `router.*Routes` 结构体实现
3. **Skill 独立解耦**: `SkillRouter` 和 `SkillService` 与 Agent 路由/服务完全独立，不依赖 Agent/IM 组件，可单独使用
4. **循环依赖避免**: 接口定义在 `internal/interfaces` 包中，路由层和服务层分别实现不同的接口，避免了循环依赖
5. **回调签名差异**: `EventRoutes.SubscribeEvent` 和 `AgentService.SubscribeEvent` 使用不同的回调签名，这是有意为之的设计。路由层传递原始的 `(eventType, payload)` 对，服务层传递解析后的 `*model.Event` 事件对象
6. **IMClient 的特殊返回**: 对于非 AuthCode 凭证，`IMClient()` 返回 `(nil, nil)` 而不是错误，调用方需要检查返回值
7. **类型安全**: 接口中的方法签名使用了具体的类型（如 `*model.Agent`），而不是空接口，保证了编译时类型安全
8. **扩展性**: 未来可以添加新的接口（如 `FileRouter`、`VideoRouter` 等）而不影响现有代码，只需在 `Container` 中添加对应的访问方法
