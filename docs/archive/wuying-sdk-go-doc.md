> **旧版接口归档（2026-10-15）**：本文的 SingleAgent/Session/OpenIM 接入不适用于当前 Go SDK。新版入口、迁移和源码构建见 [Go SDK README](../../packages/go-sdk/README.md)。旧缓存不自动迁移或删除。

# 无影 Agent SDK（Go 版本）对接文档

## 一、文档概述

本文档面向需要集成无影 Agent SDK 的 Go 语言开发者，提供完整的接口说明、数据模型、认证流程、示例代码等信息，帮助开发者快速接入无影 Agent 能力。

---

## 二、SDK 简介

无影 Agent SDK 是阿里云提供的 Go 语言客户端库，用于与无影 Agent 进行交互。SDK 支持以下核心能力：

- **Agent 管理**：查询 Agent 列表、状态等元数据
- **会话管理**：创建会话、查询会话列表、获取历史消息
- **消息收发**：支持文本、图片、文件、合并消息、复合消息等多种消息类型
- **事件订阅**：支持消息事件、流式消息、会话状态、Agent 状态等事件回调
- **Skill 管理**：查询 Skill 分类、Skill 列表、已安装 Skill，以及启用/禁用 Skill

### 技术特性

- 同步/异步双模式调用
- 自动认证令牌管理（AuthCode → STS Token → IM Token）
- 流式消息处理（支持打字机效果）
- 事件驱动设计
- 完整的错误分类体系
- Token 自动刷新机制（30分钟周期）

---

## 三、快速开始

### 3.1 安装依赖

```bash
go get github.com/aliyun/wuying-sdk-go
go mod download
```

### 3.2 环境准备

设置阿里云 AccessKey 环境变量（用于获取 AuthCode）：

```bash
export ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
export ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

或者直接设置已有的 AuthCode：

```bash
export WUYING_AUTH_CODE="your-auth-code"
```

### 3.3 最小示例

```go
package main

import (
    "context"
    "fmt"
    "log"
    "time"

    wuying "github.com/aliyun/wuying-sdk-go"
    "github.com/aliyun/wuying-sdk-go/config"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
    "github.com/aliyun/wuying-sdk-go/manager"
    "github.com/aliyun/wuying-sdk-go/model"
)

func main() {
    ctx := context.Background()

    // Step 1: 获取 AuthCode（需要 AK/SK）
    endpoint := "https://appstream-center.cn-shanghai.aliyuncs.com"
    akskClient := cloudapi.NewClient(endpoint, accessKeyID, accessKeySecret, 30*time.Second)
    authCodeResp, err := akskClient.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
        EndUserId:      "username",
        TokenType:      "LoginToken",
        AutoCreateUser: true,
    })
    if err != nil {
        log.Fatal(err)
    }
    authCode := authCodeResp.AuthModel.AuthCode

    // Step 2: 创建 SDK 客户端
    wuyingClient, err := wuying.NewClient(
        wuying.ClientOptions{AuthCode: authCode},
        &config.UserConfig{
            IMDataDir: "./.wuying-im-data",
        },
    )
    if err != nil {
        log.Fatal(err)
    }
    defer wuyingClient.Close()

    // Step 3: 构建单 Agent 管理器
    mgr, err := wuyingClient.BuildSingleAgentManager(ctx)
    if err != nil {
        log.Fatal(err)
    }

    // Step 4: 订阅事件
    _, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
        EventTypes: []model.EventType{
            model.EventTypeMessage,
            model.EventTypeStreamMessage,
        },
    }, func(event *model.Event) {
        if event.Message == nil {
            return
        }
        msg := event.Message

        switch event.Type {
        case model.EventTypeStreamMessage:
            if msg.StreamTextElem != nil {
                fmt.Print(msg.StreamTextElem.Content)
                if msg.StreamTextElem.IsRunFinal {
                    fmt.Println()
                }
            }
        case model.EventTypeMessage:
            if msg.TextElem != nil {
                fmt.Printf("[%s]: %s\n", msg.Sender, msg.TextElem.Content)
            }
        }
    })
    if err != nil {
        log.Fatal(err)
    }

    // Step 5: 发送消息
    _, err = mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
        Content: "你好，Agent！",
    })
    if err != nil {
        log.Fatal(err)
    }

    // 等待接收回复（实际应用中应使用信号量或通道等待）
    time.Sleep(10 * time.Second)
}
```

---

## 四、认证鉴权

### 4.1 认证流程

SDK 采用多级认证机制，整体流程如下：

```
┌──────────────────────────────────────┐
│ 1. 获取 AuthCode (需要 AK/SK)        │
│    GetAuthCode()                     │
└──────────────────────────────────────┘
                │
                ▼
┌──────────────────────────────────────┐
│ 2. 用 AuthCode 交换 STS Token        │
│    GetStsToken(AuthCode)             │
│    → SessionId, LoginToken           │
└──────────────────────────────────────┘
                │
                ▼
┌──────────────────────────────────────┐
│ 3. 获取 IM Token                     │
│    ConsumerUserGetExtToken()         │
│    → ImUserId, IMToken, IM端点       │
└──────────────────────────────────────┘
                │
                ▼
┌──────────────────────────────────────┐
│ 4. 创建 SDK 客户端 (自动完成以上步骤) │
│    NewClient(AuthCode)               │
│    - 自动交换 Token                  │
│    - 自动初始化 IM                   │
│    - 自动定期刷新 Token              │
└──────────────────────────────────────┘
```

### 4.2 获取 AuthCode

**接口说明**：通过阿里云 AccessKey 获取用户认证码

**请求参数**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| EndUserId | string | 是 | 用户 ID |
| TokenType | string | 是 | Token 类型，固定值 "LoginToken" |
| AutoCreateUser | bool | 否 | 是否自动创建用户 |

**返回参数**：

| 参数名 | 类型 | 说明 |
|--------|------|------|
| AuthCode | string | 认证码，用于后续 SDK 初始化 |

**示例代码**：

```go
akskClient := cloudapi.NewClient(endpoint, accessKeyID, accessKeySecret, 30*time.Second)
authCodeResp, err := akskClient.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
    EndUserId:      "username",
    TokenType:      "LoginToken",
    AutoCreateUser: true,
})
```

### 4.3 使用 AuthCode 创建客户端

**说明**：AuthCode 是后续所有 SDK 操作的凭证，无需 AK/SK 签名。

```go
wuyingClient, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: authCode},
    nil, // 使用默认配置
)
```

### 4.4 Token 自动刷新

SDK 内置 Token 自动刷新机制：
- 默认每 30 分钟自动刷新 LoginToken
- 刷新过程对用户透明，无需手动处理

---

## 五、核心接口

### 5.1 客户端（Client）

#### 5.1.1 创建客户端

**方法**：`wuying.NewClient()`

**参数**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| opts | ClientOptions | 是 | 客户端选项 |
| cfg | *config.UserConfig | 否 | 用户配置，nil 表示使用默认配置 |

**ClientOptions 结构**：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| AuthCode | string | 是 | 认证码 |

**UserConfig 配置项**：

| 配置项 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| Timeout | time.Duration | 30秒 | HTTP 请求超时时间 |
| MaxRetries | int | 3 | 最大重试次数 |
| Logger | *slog.Logger | stdout | 日志输出器 |
| ClientID | string | "sdk-client" | 客户端标识 |
| IMDataDir | string | "/tmp/wuying-im-data" | IM 数据目录 |
| IMPlatformID | int32 | 1 | 平台 ID（1=Linux, 2=Windows, 3=MacOS, 4=iOS, 5=Android, 6=Web） |
| SkillMgmtEndpoint | string | "https://ecd.cn-shanghai.aliyuncs.com" | Skill 管理端点 |

**返回值**：`(*Client, error)`

#### 5.1.2 构建单 Agent 管理器

**方法**：`client.BuildSingleAgentManager(ctx, ...CallOption)`

**参数**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| ctx | context.Context | 是 | 上下文 |
| opts | ...manager.CallOption | 否 | 调用选项（支持异步模式） |

**返回值**：`(*manager.SingleAgentManager, error)`

**说明**：该方法会自动完成 Agent 查询、IM 初始化、Session 创建等初始化工作。

#### 5.1.3 构建 Skill 管理器

**方法**：`client.BuildSkillManager(ctx, ...CallOption)`

**参数**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| ctx | context.Context | 是 | 上下文 |
| opts | ...manager.CallOption | 否 | 调用选项 |

**返回值**：`(*manager.SkillManager, error)`

**说明**：轻量级管理器，无需 Agent/IM/Session 依赖。

#### 5.1.4 关闭客户端

**方法**：`client.Close()`

**返回值**：`error`

**说明**：释放所有资源，应在程序退出前调用。

---

### 5.2 单 Agent 管理器（SingleAgentManager）

#### 5.2.1 发送文本消息

**方法**：`mgr.SendTextMessage(ctx, req, ...CallOption)`

**请求参数**（`SendTextMessageRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| Content | string | 是 | 消息内容 |

**返回参数**：`*model.Message`

**示例**：

```go
msg, err := mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: "你好，请帮我分析这段代码",
})
```

#### 5.2.2 发送图片消息

**方法**：`mgr.SendImageMessage(ctx, req, ...CallOption)`

**请求参数**（`SendImageMessageRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| ImagePath | string | 是 | 本地图片文件路径 |

**返回参数**：`*model.Message`

**示例**：

```go
msg, err := mgr.SendImageMessage(ctx, &manager.SendImageMessageRequest{
    ImagePath: "/path/to/image.png",
})
```

#### 5.2.3 发送文件消息

**方法**：`mgr.SendFileMessage(ctx, req, ...CallOption)`

**请求参数**（`SendFileMessageRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| FilePath | string | 是 | 本地文件路径 |

**返回参数**：`*model.Message`

**示例**：

```go
msg, err := mgr.SendFileMessage(ctx, &manager.SendFileMessageRequest{
    FilePath: "/path/to/document.pdf",
})
```

#### 5.2.4 发送合并消息

**方法**：`mgr.SendMergerMessage(ctx, req, ...CallOption)`

**请求参数**（`SendMergerMessageRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| Title | string | 是 | 合并消息标题 |
| Summaries | []string | 是 | 摘要文本列表 |

**返回参数**：`*model.Message`

**示例**：

```go
msg, err := mgr.SendMergerMessage(ctx, &manager.SendMergerMessageRequest{
    Title:     "今日工作总结",
    Summaries: []string{"完成了需求分析", "编写了测试用例", "修复了3个Bug"},
})
```

#### 5.2.5 发送复合消息

**方法**：`mgr.SendCompositeMessage(ctx, req, ...CallOption)`

**请求参数**（`SendCompositeMessageRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| Title | string | 是 | 合并消息标题 |
| Texts | []string | 否 | 文本内容列表 |
| ImagePaths | []string | 否 | 本地图片路径列表 |
| FilePaths | []string | 否 | 本地文件路径列表 |

**返回参数**：`*model.Message`

**示例**：

```go
msg, err := mgr.SendCompositeMessage(ctx, &manager.SendCompositeMessageRequest{
    Title:      "项目汇报",
    Texts:      []string{"项目进展顺利", "已完成第一阶段"},
    ImagePaths: []string{"/path/to/chart.png"},
    FilePaths:  []string{"/path/to/report.docx"},
})
```

#### 5.2.6 获取历史消息

**方法**：`mgr.GetSessionHistoryMessageList(ctx, req)`

**请求参数**（`GetSessionHistoryRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| PageSize | int | 否 | 每页大小 |
| LastMessageID | string | 否 | 上一页最后一条消息 ID，用于游标分页 |

**返回参数**：`*MessageList`

**MessageList 结构**：

| 字段 | 类型 | 说明 |
|------|------|------|
| Messages | []*model.Message | 消息列表 |
| Total | int | 总消息数（仅第一页返回） |
| PageSize | int | 每页大小 |
| LastMessageID | string | 最后一条消息 ID，用于获取下一页 |
| HasMore | bool | 是否还有更多消息 |

**示例**：

```go
var allMessages []*model.Message
var lastMessageID string
pageSize := 20

for {
    history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      pageSize,
        LastMessageID: lastMessageID,
    })
    if err != nil {
        log.Fatal(err)
    }

    if len(history.Messages) == 0 {
        break
    }

    allMessages = append(allMessages, history.Messages...)
    lastMessageID = history.LastMessageID

    if !history.HasMore {
        break
    }
}
```

#### 5.2.7 订阅事件

**方法**：`mgr.SubscribeEvent(ctx, req, callback)`

**请求参数**（`SubscribeEventRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| EventTypes | []model.EventType | 是 | 要订阅的事件类型列表 |

**回调函数签名**：`func(event *model.Event)`

**返回值**：`*model.EventHandle`（可用于取消订阅）

**事件类型**（`model.EventType`）：

| 常量 | 值 | 说明 |
|------|-----|------|
| EventTypeMessage | "message" | 非流式或完成的消息 |
| EventTypeStreamMessage | "stream_message" | 增量流式消息块 |
| EventTypeSessionStart | "session_start" | 会话同步开始 |
| EventTypeSessionFinish | "session_finish" | 会话同步完成 |
| EventTypeSessionFailed | "session_failed" | 会话同步失败 |
| EventTypeAgentStatus | "agent_status" | Agent 状态变化 |

**示例**：

```go
handle, err := mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeMessage,
        model.EventTypeStreamMessage,
        model.EventTypeSessionStart,
        model.EventTypeSessionFinish,
    },
}, func(event *model.Event) {
    if event.Message == nil {
        return
    }

    msg := event.Message

    switch event.Type {
    case model.EventTypeStreamMessage:
        if msg.StreamTextElem != nil {
            fmt.Print(msg.StreamTextElem.Content)
            if msg.StreamTextElem.IsRunFinal {
                fmt.Println()
            }
        }

    case model.EventTypeMessage:
        role := "You"
        if msg.Role == model.MessageRoleAssistant {
            role = msg.Sender
        }
        if msg.TextElem != nil {
            fmt.Printf("[%s]: %s\n", role, msg.TextElem.Content)
        }

    case model.EventTypeSessionStart:
        fmt.Println("会话同步开始")

    case model.EventTypeSessionFinish:
        fmt.Println("会话同步完成")
    }
})
if err != nil {
    log.Fatal(err)
}

// 取消订阅
if handle != nil {
    handle.Unsubscribe()
}
```

#### 5.2.8 获取 Agent 信息

**方法**：`mgr.Agent()`

**返回值**：`*model.Agent`

**说明**：获取当前 Agent 元数据，无需参数。

#### 5.2.9 获取群组 ID

**方法**：`mgr.GroupID()`

**返回值**：`string`（OpenIM 组 ID）

#### 5.2.10 获取会话 ID

**方法**：`mgr.ConversationID()`

**返回值**：`string`（OpenIM 会话 ID）

---

### 5.3 Skill 管理器（SkillManager）

#### 5.3.1 查询 Skill 分类列表

**方法**：`mgr.ListCategories(ctx, req)`

**请求参数**（`ListCategoriesRequest`）：无参数

**返回参数**：`[]*model.SkillCategory`

**SkillCategory 结构**：

| 字段 | 类型 | 说明 |
|------|------|------|
| CategoryId | string | 分类 ID |
| CategoryName | string | 分类名称 |

**示例**：

```go
categories, err := mgr.ListCategories(ctx, nil)
if err != nil {
    log.Fatal(err)
}

for _, cat := range categories {
    fmt.Printf("ID: %s, Name: %s\n", cat.CategoryId, cat.CategoryName)
}
```

#### 5.3.2 查询 Skill 列表

**方法**：`mgr.ListSkills(ctx, req)`

**请求参数**（`ListSkillsRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| SkillIDs | []string | 否 | Skill ID 列表过滤 |
| SupplierType | string | 否 | 供应商类型过滤 |
| SkillChannel | string | 否 | Skill 渠道过滤 |
| CategoryId | string | 否 | 分类 ID 过滤 |
| Filter | string | 否 | 模糊搜索关键词 |
| PageSize | int32 | 否 | 每页大小 |
| PageNumber | int32 | 否 | 页码 |

**返回参数**：`[]*model.SkillItem`

**SkillItem 结构**：

| 字段 | 类型 | 说明 |
|------|------|------|
| SkillId | string | Skill ID |
| SkillName | string | Skill 名称 |
| Slug | string | Slug 标识 |
| SkillIconUrl | string | 图标 URL |
| DisplayName | string | 显示名称 |
| CategoryName | string | 分类名称 |
| Tags | []model.SkillTag | 标签列表 |
| SupportOSList | []model.SkillTag | 支持的操作系统列表 |
| DefaultVersion | string | 默认版本 |
| Description | string | 描述 |
| SupplierType | string | 供应商类型 |
| SourceMarket | string | 来源市场 |
| Enable | string | 是否启用 |

**示例**：

```go
skills, err := mgr.ListSkills(ctx, &manager.ListSkillsRequest{
    PageSize:   10,
    PageNumber: 1,
})
if err != nil {
    log.Fatal(err)
}

for _, skill := range skills {
    fmt.Printf("ID: %s, Name: %s, Category: %s\n",
        skill.SkillId, skill.SkillName, skill.CategoryName)
}
```

#### 5.3.3 查询已安装的 Skill 列表

**方法**：`mgr.ListInstalledSkills(ctx, req)`

**请求参数**（`ListInstalledSkillsRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| DesktopID | string | 是 | 云桌面 ID |
| CategoryID | string | 否 | 分类 ID 过滤 |
| SkillName | string | 否 | Skill 名称过滤 |

**返回参数**：`[]*model.InstalledSkill`

**InstalledSkill 结构**：

| 字段 | 类型 | 说明 |
|------|------|------|
| SkillId | string | Skill ID |
| SkillName | string | Skill 名称 |
| Slug | string | Slug 标识 |
| Version | string | 版本 |
| DisplayName | string | 显示名称 |
| Description | string | 描述 |
| SkillSummary | string | 摘要 |
| SkillIconUrl | string | 图标 URL |
| CategoryId | string | 分类 ID |
| CategoryName | string | 分类名称 |
| UserEnabled | bool | 用户是否启用 |
| AdminEnabled | bool | 管理员是否启用 |
| GmtInstalled | string | 安装时间 |
| OperationStatus | string | 操作状态 |
| OperationType | string | 操作类型 |
| SupplierType | string | 供应商类型 |
| Author | string | 作者 |
| SourceMarket | string | 来源市场 |
| SourceLink | string | 来源链接 |
| GmtCreated | string | 创建时间 |
| Tags | []model.SkillTag | 标签列表 |
| SupportOSList | []model.SkillTag | 支持的操作系统列表 |
| TaskId | string | 任务 ID |

**示例**：

```go
installed, err := mgr.ListInstalledSkills(ctx, &manager.ListInstalledSkillsRequest{
    DesktopID: "your-desktop-id",
})
if err != nil {
    log.Fatal(err)
}

for _, skill := range installed {
    fmt.Printf("Name: %s, Enabled: %v, Status: %s\n",
        skill.SkillName, skill.UserEnabled, skill.OperationStatus)
}
```

#### 5.3.4 启用/禁用 Skill

**方法**：`mgr.SetSkillEnabled(ctx, req)`

**请求参数**（`SetSkillEnabledRequest`）：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| DesktopID | string | 否 | 云桌面 ID |
| SkillNames | []string | 是 | Skill 名称列表 |
| Enabled | bool | 是 | true 启用，false 禁用 |

**返回参数**：`[]*model.OperationTask`

**OperationTask 结构**：

| 字段 | 类型 | 说明 |
|------|------|------|
| TaskId | string | 任务 ID |
| SkillId | string | Skill ID |
| OperationType | string | 操作类型 |
| OperationStatus | string | 操作状态 |
| ErrorMsg | string | 错误信息 |
| GmtComplete | string | 完成时间 |
| SkillName | string | Skill 名称 |

**示例**：

```go
// 启用 Skill
tasks, err := mgr.SetSkillEnabled(ctx, &manager.SetSkillEnabledRequest{
    DesktopID:  "your-desktop-id",
    SkillNames: []string{"skill-name-1", "skill-name-2"},
    Enabled:    true,
})
if err != nil {
    log.Fatal(err)
}

for _, task := range tasks {
    fmt.Printf("Skill: %s, Status: %s, TaskId: %s\n",
        task.SkillName, task.OperationStatus, task.TaskId)
}
```

---

## 六、数据模型

### 6.1 Agent 模型（model.Agent）

| 字段 | 类型 | 说明 |
|------|------|------|
| ID | string | Agent ID |
| Name | string | Agent 名称 |
| Type | string | Agent 类型 |
| SessionID | string | 会话 ID |
| Metadata | map[string]string | 元数据 |
| CreatedAt | time.Time | 创建时间 |
| AvatarUrl | string | 头像 URL |
| Description | string | 描述 |
| RuntimeID | string | 运行时 ID |
| RuntimeType | string | 运行时类型 |
| RegionID | string | 地域 ID |
| OsType | string | 操作系统类型 |
| IMID | string | IM 用户 ID |
| SimplePersonaType | string | 人物类型 |
| SimpleModelType | string | 模型类型 |

### 6.2 消息模型（model.Message）

| 字段 | 类型 | 说明 |
|------|------|------|
| ID | string | 消息 ID |
| SessionID | string | 会话 ID |
| Role | model.MessageRole | 角色（user/assistant/system） |
| Type | model.MessageType | 类型（text/image/file/merger） |
| Sender | string | 发送者 |
| Timestamp | time.Time | 时间戳 |
| TextElem | *TextElem | 文本内容 |
| StreamTextElem | *StreamTextElem | 流式文本（增量内容） |
| ImageElem | *ImageElem | 图片内容 |
| FileElem | *FileElem | 文件内容 |
| MergerElem | *MergerElem | 合并消息内容 |

#### 6.2.1 文本元素（TextElem）

| 字段 | 类型 | 说明 |
|------|------|------|
| Content | string | 文本内容 |

#### 6.2.2 流式文本元素（StreamTextElem）

| 字段 | 类型 | 说明 |
|------|------|------|
| Content | string | 增量文本内容 |
| IsRunFinal | bool | 是否为最后一个块 |

#### 6.2.3 图片元素（ImageElem）

| 字段 | 类型 | 说明 |
|------|------|------|
| SourcePath | string | 源路径 |
| UUID | string | 唯一标识 |
| URL | string | 图片 URL |
| Width | int32 | 宽度 |
| Height | int32 | 高度 |
| Size | int64 | 文件大小 |
| Type | string | 图片类型 |

#### 6.2.4 文件元素（FileElem）

| 字段 | 类型 | 说明 |
|------|------|------|
| SourcePath | string | 源路径 |
| UUID | string | 唯一标识 |
| URL | string | 文件 URL |
| FileName | string | 文件名 |
| Size | int64 | 文件大小 |
| Type | string | 文件类型 |

#### 6.2.5 合并消息元素（MergerElem）

| 字段 | 类型 | 说明 |
|------|------|------|
| Title | string | 标题 |
| Summaries | []string | 摘要列表 |
| MessageID | string | 消息 ID |

### 6.3 事件模型（model.Event）

| 字段 | 类型 | 说明 |
|------|------|------|
| Type | model.EventType | 事件类型 |
| Message | *model.Message | 消息对象 |
| SessionEvent | *model.SessionEvent | 会话事件 |
| AgentStatus | *model.AgentStatusEvent | Agent 状态事件 |

### 6.4 会话模型（model.Session）

| 字段 | 类型 | 说明 |
|------|------|------|
| ID | string | 会话 ID |
| AgentID | string | Agent ID |
| CreatedAt | time.Time | 创建时间 |
| UpdatedAt | time.Time | 更新时间 |

---

## 七、高级特性

### 7.1 异步调用模式

SDK 支持异步调用模式，通过 `CallOption` 实现：

```go
// 异步创建客户端
wuying.NewClient(opts, cfg, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        log.Fatal(err)
    }
    client := result.(*wuying.Client)
    // 处理结果
}))

// 异步构建管理器
client.BuildSingleAgentManager(ctx, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        log.Fatal(err)
    }
    mgr := result.(*manager.SingleAgentManager)
    // 处理结果
}))

// 异步发送消息
mgr.SendTextMessage(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        log.Fatal(err)
    }
    msg := result.(*model.Message)
    // 处理结果
}))
```

### 7.2 流式消息处理

SDK 支持流式消息输出，可以实现打字机效果：

```go
_, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeStreamMessage,
    },
}, func(event *model.Event) {
    if event.Message == nil {
        return
    }

    msg := event.Message

    if event.Type == model.EventTypeStreamMessage && msg.StreamTextElem != nil {
        // 输出增量文本
        fmt.Print(msg.StreamTextElem.Content)

        // 判断是否为最后一个块
        if msg.StreamTextElem.IsRunFinal {
            fmt.Println() // 换行
        }
    }
})
```

### 7.3 自定义配置

可以通过 `UserConfig` 自定义 SDK 行为：

```go
wuyingClient, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: authCode},
    &config.UserConfig{
        Timeout:           60 * time.Second,     // 60秒超时
        MaxRetries:        5,                    // 最多重试5次
        ClientID:          "my-custom-client",   // 自定义客户端标识
        IMDataDir:         "./im-data",          // 自定义IM数据目录
        IMPlatformID:      2,                    // Windows平台
        SkillMgmtEndpoint: "https://ecd.cn-shanghai.aliyuncs.com",
    },
)
```

---

## 八、示例代码清单

SDK 提供了 12 个完整示例，位于 `examples/` 目录：

| 示例 | 目录 | 功能说明 |
|------|------|---------|
| 01 | `01_auth_chain/` | 低级认证 API 演示（GetAuthCode → GetStsToken → RefreshLoginToken → ConsumerUserGetExtToken） |
| 02 | `02_sdk_client/` | SDK 客户端生命周期和 Agent 列表 |
| 03 | `03_group_queries/` | 群组查询操作 |
| 04 | `04_single_chat/` | 单个 Agent 聊天 |
| 05 | `05_group_chat/` | 群组聊天 |
| 05b | `05_file_and_image_chat/` | 文件和图片消息发送 |
| 06 | `06_full_workflow/` | **完整交互式聊天工作流**（推荐参考） |
| 06b | `07_composite_message_chat/` | 复合消息（文本+图片+文件） |
| 06c | `06_merger_message_chat/` | 合并消息（多条消息聚合） |
| 07 | `07_pagination_test/` | 消息分页测试 |
| 07b | `07_stream_demo/` | 流式消息处理 |
| 08 | `08_skill_demo/` | **Skill 管理完整演示** |

---

## 九、错误处理

SDK 提供完整的错误分类体系，所有操作返回的 `error` 对象可以通过类型断言获取详细错误信息：

```go
_, err := mgr.SendTextMessage(ctx, req)
if err != nil {
    // 检查错误类型
    if strings.Contains(err.Error(), "auth") {
        // 认证错误
    } else if strings.Contains(err.Error(), "timeout") {
        // 超时错误
    } else {
        // 其他错误
    }
}
```

### 常见错误场景

| 场景 | 可能原因 | 解决方案 |
|------|---------|---------|
| NewClient 失败 | AuthCode 无效或过期 | 重新获取 AuthCode |
| BuildSingleAgentManager 失败 | Agent 不存在或 IM 初始化失败 | 检查 Agent ID 和网络连接 |
| SendTextMessage 失败 | 会话未创建或网络异常 | 检查管理器初始化状态 |
| SubscribeEvent 无回调 | 事件类型未订阅 | 检查 EventTypes 配置 |

---

## 十、最佳实践

### 10.1 资源管理

- 使用 `defer client.Close()` 确保资源释放
- 及时取消不需要的订阅：`handle.Unsubscribe()`

### 10.2 并发安全

- 同一个 `SingleAgentManager` 实例可在多个 goroutine 中使用
- 事件回调在独立 goroutine 中执行，注意并发安全

### 10.3 消息历史分页

使用游标分页获取历史消息，推荐 PageSize 设置为 20-50：

```go
var allMessages []*model.Message
var lastMessageID string

for {
    history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      20,
        LastMessageID: lastMessageID,
    })
    if err != nil || !history.HasMore {
        break
    }
    allMessages = append(allMessages, history.Messages...)
    lastMessageID = history.LastMessageID
}
```

### 10.4 事件订阅策略

- 优先订阅 `EventTypeStreamMessage` 实现流式输出
- 同时订阅 `EventTypeMessage` 获取完整消息
- 根据需要订阅会话和 Agent 状态事件

---

## 十一、依赖说明

### 核心依赖

| 依赖 | 版本 | 用途 |
|------|------|------|
| OpenIM SDK | v3+ | IM 通信 |
| Alibaba Cloud SDK | 最新 | 阿里云 API 调用 |
| godotenv | 最新 | 环境变量加载（示例中使用） |

### 环境要求

- Go 1.21+
- Linux / Windows / macOS

---

## 十二、常见问题（FAQ）

### Q1: 如何判断流式消息是否结束？

检查 `StreamTextElem.IsRunFinal` 字段，当为 `true` 时表示流式输出完成。

### Q2: AuthCode 有效期是多久？

AuthCode 用于交换 STS Token，建议在获取后立即使用。SDK 会自动刷新 LoginToken（默认 30 分钟）。

### Q3: 如何同时支持流式和非流式输出？

同时订阅 `EventTypeStreamMessage` 和 `EventTypeMessage`，在回调中根据事件类型分别处理。

### Q4: Skill 管理器是否需要 Agent？

不需要。SkillManager 是轻量级管理器，无需 Agent/IM/Session 依赖。

### Q5: 如何取消事件订阅？

调用 `handle.Unsubscribe()` 方法取消订阅。

---

## 十三、附录

### 13.1 平台 ID 对照表

| ID | 平台 |
|----|------|
| 1 | Linux |
| 2 | Windows |
| 3 | macOS |
| 4 | iOS |
| 5 | Android |
| 6 | Web |

### 13.2 消息角色（MessageRole）

| 常量 | 值 | 说明 |
|------|-----|------|
| MessageRoleUser | "user" | 用户消息 |
| MessageRoleAssistant | "assistant" | Agent 回复 |
| MessageRoleSystem | "system" | 系统消息 |

### 13.3 消息类型（MessageType）

| 常量 | 值 | 说明 |
|------|-----|------|
| MessageTypeText | "text" | 文本消息 |
| MessageTypeImage | "image" | 图片消息 |
| MessageTypeFile | "file" | 文件消息 |
| MessageTypeMerger | "merger" | 合并消息 |

### 13.4 地域端点说明

| 地域 | AuthCode 端点 | Skill 管理端点 |
|------|--------------|---------------|
| 上海 | https://appstream-center.cn-shanghai.aliyuncs.com | - |
| 杭州 | - | https://ecd.cn-shanghai.aliyuncs.com |

---

## 十四、技术支持

如有问题，请通过以下方式联系我们：

- 钉钉文档反馈
- 阿里云工单系统
- GitHub Issues: https://github.com/aliyun/wuying-sdk-go/issues
