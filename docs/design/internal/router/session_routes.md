# SessionRoutes 逻辑文档

## 文件概述

`session_routes.go` 实现了会话（Session）管理相关的路由方法，包括创建会话、列出会话和查询会话。会话底层映射到 OpenIM 的群组（Group）和对话（Conversation），创建会话时会调用 CloudAPI 创建 IM 群组，并通过轮询等待本地数据库同步后获取真实的 ConversationID。

**文件路径**: `internal/router/session_routes.go`

## 依赖导入

```go
import (
    "context"
    "encoding/json"
    "fmt"
    "time"

    internalauth "github.com/aliyun/wuying-sdk-go/internal/auth"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 方法签名和说明

### CreateSession

```go
func (r *CapabilityRouter) CreateSession(ctx context.Context, agent *model.Agent) (*model.Session, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`agent *model.Agent` — 目标 Agent 信息（必须包含有效的 IMID） |
| **返回值** | `*model.Session` — 创建的会话信息<br>`error` — 错误信息 |
| **功能描述** | 为指定 Agent 创建一个新的会话。通过 CloudAPI 创建 IM 群组，等待本地 OpenIM 数据库同步后获取 ConversationID |

#### 处理流程

1. 权限检查 `CapCreateSession`
2. 验证 Agent 的 `IMID` 不为空
3. 从容器获取当前用户的 `IMUserID`
4. 构建群组信息 JSON（`groupInfo`），包含：
   - `GroupName`: Agent 名称
   - `GroupType`: "2"（单人群组类型）
   - `Ex`: 扩展字段 JSON（包含 `wuyingServerId` 和 `singleChat`）
5. 调用 `CreateAgentIMGroup` API 创建群组
6. 调用 `matchConversationAfterCreate()` 等待同步并获取 ConversationID
7. 返回创建的 Session

#### GroupInfo JSON 结构

```json
{
    "GroupName": "<agent.Name>",
    "GroupType": "2",
    "Ex": "{\"wuyingServerId\":\"<openImID>\",\"singleChat\":true}"
}
```

**重要**: `Ex` 字段是 JSON 编码的字符串（双重编码），不是对象。

### ListSessions

```go
func (r *CapabilityRouter) ListSessions(ctx context.Context) ([]*model.Session, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文 |
| **返回值** | `[]*model.Session` — 会话列表<br>`error` — 错误信息 |
| **功能描述** | 获取当前用户的所有会话。从 OpenIM 本地数据库获取对话列表，然后通过群组信息构建 Session 列表 |

#### 处理流程

1. 权限检查 `CapGetHistory`
2. 初始化 OpenIM 客户端
3. 调用 `GetConversationList()` 获取对话列表
4. 解析对话 JSON，收集 `groupID` 和 `conversationID` 的映射
5. 调用 `GetSpecifiedGroupsInfo()` 获取群组详细信息
6. 将群组信息映射为 Session 列表返回

### QuerySession

```go
func (r *CapabilityRouter) QuerySession(ctx context.Context, sessionID string) (*model.Session, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`sessionID string` — 会话 ID |
| **返回值** | `*model.Session` — 会话信息（当前为 nil）<br>`error` — 错误信息 |
| **功能描述** | 查询指定会话的详细信息。**当前版本未实现**，直接返回 `errNotImplemented` |

### DismissSession

```go
func (r *SessionRoutes) DismissSession(ctx context.Context, groupID string) (bool, error)
```

Node.js 概念签名：

```typescript
async dismissSession(context: ExecutionContext, groupID: string): Promise<boolean>
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`groupID string` — 群组 ID（纯数字的 POP API GroupId，**不带 `sg_` 前缀**，**不是** OpenIM 的 `conversationId`） |
| **返回值** | `bool` — 解散是否成功（来自 POP API 响应的 `Data` 字段）<br>`error` — 错误信息 |
| **功能描述** | 解散指定的 Agent IM 群组（关闭会话）。通过调用 CloudAPI 的 `DismissAgentIMGroup` 接口完成群组解散，解散后该会话在 OpenIM 中也会被相应清理 |
| **调用前提** | 需要 `AuthCode` 类型的凭证（`AuthTypeAuthCode`）。其他凭证类型会返回 `errNotImplemented` |
| **POP API 映射** | `DismissAgentIMGroup`（产品 `appstream-center`，版本 `2021-09-03`，匿名 RPC）|

#### 处理流程

1. 权限检查 `CapCreateSession`（解散会话与创建会话共用同一能力位）
2. 凭证类型断言为 `AuthCodeCredential`
3. 获取 `OperatorUid`（按以下优先级降级）：
   - **优先**：调用 `ConsumerUserGetExtToken` 获取最新的 `ImUserId`（与 Java/Python 实现对齐，每次都重新获取以避免使用过期值）
   - **降级 1**：`ConsumerUserGetExtToken` 调用失败或返回空时，使用容器中缓存的 `IMUserID`（`container.GetIMUserID()`）
   - **降级 2**（仅 Node.js）：仍为空时，尝试使用 `authCodeCred.getEndUserId()` 作为最终降级值
4. 校验 `OperatorUid` 非空，否则返回 `IM user ID not available` 错误
5. 调用 `AppstreamClient.DismissAgentIMGroup` 发起 POP 请求，提交参数：
   - `GroupId`、`LoginToken`、`SessionId`、`OperatorUid`
6. 返回 `resp.Data`（布尔值）作为解散结果

#### POP API 参数映射

| SDK 字段 | POP API 字段 | 是否必填 | 说明 |
|----------|-------------|----------|------|
| `groupID` | `GroupId` | 是 | 纯数字 GroupId，不带 `sg_` 前缀 |
| `authCodeCred.LoginToken()` | `LoginToken` | 是 | AuthCode 凭证的 LoginToken |
| `authCodeCred.SessionID()` | `SessionId` | 是 | AuthCode 凭证的 SessionId |
| `operatorUid` | `OperatorUid` | 否（强烈建议传） | 操作者 IM UserId，未传或为空会导致服务端鉴权失败 |
| —（可选） | `SessionToken` | 否 | 会话 Token，按需透传 |
| —（可选） | `LoginRegionId` | 否 | 登录 RegionId，按需透传 |

#### OperatorUid 获取策略（降级链）

```
DismissSession 调用
    -> 步骤 1: ConsumerUserGetExtToken(sessionId, loginToken)
        -> 成功且 tokenInfo.ImUserId != "": 使用该值
        -> 失败 / 返回空: 进入步骤 2
    -> 步骤 2: container.GetIMUserID()（容器缓存的 imUserID）
        -> 非空: 使用该值
        -> 空: 进入步骤 3（仅 Node.js）
    -> 步骤 3（Node.js 特有）: authCodeCred.getEndUserId()
        -> 非空: 使用该值
        -> 空: 抛出 "IM user ID not available" 错误
```

**为何每次都重新调 `ConsumerUserGetExtToken`**：与 Java/Python 实现保持对齐，避免使用过期的 `imUserID` 缓存。若网络抖动导致 ExtToken 调用失败，再降级使用本地缓存以提升可用性。

#### 权限检查流程

```
DismissSession 请求
    -> credential = r.container.Credential()
    -> authType = credential.Type()
    -> r.authChecker.Check(CapCreateSession, authType)
        -> 允许: [AuthTypeAuthCode]
    -> 获取 OperatorUid（三级降级链）
    -> 调用 DismissAgentIMGroup API
    -> 返回 resp.Data（bool）
```

#### 伪代码

```
METHOD DismissSession(ctx, groupID) -> (success, error):
    // 1. 权限检查
    credential = container.Credential()
    authType = credential.Type()
    err = authChecker.Check(CapCreateSession, authType)
    IF err != nil:
        RETURN false, err

    // 2. AuthCode 类型处理
    IF authType == AuthTypeAuthCode:
        authCodeCred = credential AS AuthCodeCredential
        IF authCodeCred == nil:
            RETURN false, "credential type mismatch"

        // 3. 优先调用 getExtToken 获取最新 operatorUid
        operatorUid = ""
        extResp, extErr = container.AppstreamClient().ConsumerUserGetExtToken(ctx, {
            SessionId:  authCodeCred.SessionID(),
            LoginToken: authCodeCred.LoginToken()
        })
        IF extErr == nil AND extResp.TokenInfo != nil:
            operatorUid = extResp.TokenInfo.ImUserId
        ELSE:
            logger.Warn("DismissSession: getExtToken failed, fallback to cached imUserID")

        // 4. 降级：缓存的 imUserID
        IF operatorUid == "":
            operatorUid = container.GetIMUserID()

        // 5.（仅 Node.js）再降级：endUserId
        IF operatorUid == "" AND PLATFORM == Node.js:
            operatorUid = authCodeCred.getEndUserId()

        // 6. 必填校验
        IF operatorUid == "":
            RETURN false, "DismissSession: IM user ID not available"

        // 7. 调用 POP API
        resp, err = container.AppstreamClient().DismissAgentIMGroup(ctx, {
            GroupId:     groupID,
            LoginToken:  authCodeCred.LoginToken(),
            SessionId:   authCodeCred.SessionID(),
            OperatorUid: operatorUid
        })
        IF err != nil:
            RETURN false, err

        RETURN resp.Data, nil

    RETURN false, errNotImplemented
```

#### 注意事项

1. **groupID 形态**：必须传入纯数字的 POP API `GroupId`，**不要**传入 OpenIM 的 `conversationId`（其格式为 `sg_<groupID>`）。如果上层只持有 `conversationId`，需要先去除 `sg_` 前缀再调用。
2. **能力位复用**：`DismissSession` 使用与 `CreateSession` 相同的能力位 `CapCreateSession` 进行鉴权，故 AuthCode 凭证默认即可解散自己创建的群组。
3. **OperatorUid 必传**：尽管 POP API 接口将其标记为可选，但服务端实际依赖 `OperatorUid` 进行操作者鉴权。SDK 通过三级降级链尽量保证该字段非空，若所有降级路径均失败则抛错而非发起空 OperatorUid 的请求。
4. **每次重新拉取 ExtToken**：与 Java/Python 实现对齐，每次调用都重新获取 `imUserID`，避免使用过期值导致 "操作者不匹配" 类错误。失败时会通过 `logger.Warn` 输出告警，并降级使用本地缓存。
5. **响应语义**：`resp.Data` 为 `true` 表示服务端已受理解散请求；上层应感知到该群组的会话不再可用，建议同步从本地会话列表中移除。
6. **不影响 OpenIM 本地缓存**：本接口仅调用 POP API 解散云端群组，不会主动清理 OpenIM SDK 本地数据库的对话缓存，业务侧如需立即刷新本地列表，应在调用成功后重新执行 `ListSessions`。

### matchConversationAfterCreate (内部方法)

```go
func (r *CapabilityRouter) matchConversationAfterCreate(ctx context.Context, groupID string) (string, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`groupID string` — 群组 ID |
| **返回值** | `string` — 匹配的 ConversationID<br>`error` — 错误信息 |
| **功能描述** | 等待 OpenIM 本地数据库同步新创建的群组，通过轮询对话列表找到匹配的 ConversationID。最多等待 10 秒（20 次 * 500ms） |

#### 轮询机制

```
初始化 openimClient
    -> FOR i = 0 TO 19:
        -> 获取对话列表 GetConversationList(0, 100)
        -> 解析 JSON 为 conversations 数组
        -> 遍历查找 groupID 匹配的对话
            -> 找到: 返回 conversationID
        -> 未找到: 等待 500ms 后重试
    -> 20 次后仍未找到: 返回错误
```

## 权限检查流程

```
CreateSession 请求
    -> credential = r.container.Credential()
    -> authType = credential.Type()
    -> r.authChecker.Check(CapCreateSession, authType)
        -> 允许: [AuthTypeAuthCode]
    -> 验证 agent.IMID != ""
    -> 验证 container.GetIMUserID() != ""
    -> 调用 CreateAgentIMGroup API
    -> 等待同步获取 ConversationID
    -> 返回 Session
```

```
ListSessions 请求
    -> authType = r.container.Credential().Type()
    -> r.authChecker.Check(CapGetHistory, authType)
        -> 允许: [AuthTypeAuthCode]
    -> 初始化 OpenIM 客户端
    -> 获取对话列表
    -> 获取群组信息
    -> 构建并返回 Session 列表
```

## 伪代码

```
METHOD CreateSession(ctx, agent) -> (session, error):
    // 1. 权限检查
    credential = container.Credential()
    authType = credential.Type()
    err = authChecker.Check(CapCreateSession, authType)
    IF err != nil:
        RETURN nil, err

    // 2. AuthCode 类型处理
    IF authType == AuthTypeAuthCode:
        // 2.1 类型断言
        authCodeCred = credential AS AuthCodeCredential
        IF authCodeCred == nil:
            RETURN nil, "credential type mismatch"

        // 2.2 验证必要字段
        openImID = agent.IMID
        IF openImID == "":
            RETURN nil, "agent has no IMID"

        imUserID = container.GetIMUserID()
        IF imUserID == "":
            RETURN nil, "IM user ID not available"

        // 2.3 构建 groupInfo JSON
        exData = {
            "wuyingServerId": openImID,
            "singleChat":     true
        }
        groupInfo = {
            "GroupName": agent.Name,
            "GroupType": "2",
            "Ex":        JSON.stringify(exData)  // 双重编码
        }

        // 2.4 调用 API 创建群组
        req = NEW CreateAgentIMGroupReq{
            MemberUserIDs:      [openImID],
            AdminUserIDs:       [openImID],
            OwnerUserID:        imUserID,
            GroupInfo:          JSON.stringify(groupInfo),
            RegionId:           "",
            SessionId:          authCodeCred.SessionID(),
            LoginToken:         authCodeCred.LoginToken(),
            SendWelcomeMessage: true
        }
        resp, err = container.AppstreamClient().CreateAgentIMGroup(ctx, req)
        IF err != nil:
            RETURN nil, err

        groupID = resp.Data.GroupID

        // 2.5 等待同步获取 ConversationID
        conversationID, err = matchConversationAfterCreate(ctx, groupID)
        IF err != nil:
            // 降级：使用构造的 ID
            conversationID = "sg_" + groupID

        RETURN NEW Session{
            ID:             groupID,
            AgentID:        agent.ID,
            GroupID:        groupID,
            ConversationID: conversationID,
        }, nil

    RETURN nil, errNotImplemented


METHOD ListSessions(ctx) -> (sessions, error):
    // 1. 权限检查
    authType = container.Credential().Type()
    err = authChecker.Check(CapGetHistory, authType)
    IF err != nil:
        RETURN nil, err

    // 2. AuthCode 类型处理
    IF authType == AuthTypeAuthCode:
        // 2.1 初始化 OpenIM 客户端
        client, err = InitOpenIMClient()
        IF err != nil:
            RETURN nil, err

        // 2.2 获取对话列表
        convJSON, err = client.GetConversationList(ctx, 0, 100)
        IF err != nil:
            RETURN nil, err

        // 2.3 解析并构建映射
        conversations = JSON.parse(convJSON)
        groupIDs = []
        convMap = {}  // groupID -> conversationID
        FOR conv IN conversations:
            IF conv.GroupID != "":
                groupIDs.add(conv.GroupID)
                convMap[conv.GroupID] = conv.ConversationID

        IF groupIDs is empty:
            RETURN [], nil

        // 2.4 获取群组信息
        groups, err = client.GetSpecifiedGroupsInfo(ctx, groupIDs)
        IF err != nil:
            RETURN nil, err

        // 2.5 构建 Session 列表
        sessions = []
        FOR group IN groups:
            sessions.add(NEW Session{
                ID:             group.GroupID,
                GroupID:        group.GroupID,
                ConversationID: convMap[group.GroupID],
            })

        RETURN sessions, nil

    RETURN nil, errNotImplemented


METHOD matchConversationAfterCreate(ctx, groupID) -> (conversationID, error):
    // 1. 初始化 OpenIM 客户端
    client, err = InitOpenIMClient()
    IF err != nil:
        RETURN "", err

    // 2. 轮询等待同步（最多 10 秒）
    FOR i = 0 TO 19:
        convJSON, err = client.GetConversationList(ctx, 0, 100)
        IF err == nil:
            conversations = JSON.parse(convJSON)
            FOR conv IN conversations:
                IF conv.GroupID == groupID:
                    RETURN conv.ConversationID, nil

        SLEEP 500ms

    RETURN "", "conversation for group " + groupID + " not found after sync"


METHOD QuerySession(ctx, sessionID) -> (session, error):
    RETURN nil, errNotImplemented
```

## 注意事项

1. **双重 JSON 编码**: `groupInfo.Ex` 字段需要先编码为 JSON 字符串，然后整个 `groupInfo` 再编码为 JSON。这是 API 的特殊要求
2. **PascalCase 字段名**: `groupInfo` 中的字段名必须使用 PascalCase（`GroupName`, `GroupType`, `Ex`）
3. **同步等待**: 创建群组后，OpenIM 需要时间将数据同步到本地数据库。`matchConversationAfterCreate` 通过轮询等待，最多 10 秒
4. **降级策略**: 如果同步等待超时，会使用 `"sg_" + groupID` 作为 `ConversationID` 的降级值
5. **单人群组**: `GroupType` 为 "2" 表示单人群组，适用于用户与 Agent 的一对一对话场景
6. **IMID 校验**: 创建会话前必须确保 `agent.IMID` 不为空，否则后续消息发送会失败
7. **欢迎消息**: `SendWelcomeMessage` 设置为 `true`，创建群组后会自动发送欢迎消息
