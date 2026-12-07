# OpenIMRoutes 逻辑文档

## 文件概述

`openim_routes.go` 是 Wuying SDK 路由层中专门管理 OpenIM 客户端初始化的独立模块。该路由器负责 OpenIM 客户端的懒加载单例管理、数据库健康检查、错误恢复机制以及权限检查。它直接从 `*openim.Client` 返回客户端实例，无需适配层。

**文件路径**: `internal/router/openim_routes.go`

## 依赖导入

```go
import (
    "context"
    "fmt"
    "os"
    "strings"
    "sync"

    "github.com/aliyun/wuying-sdk-go/internal/im"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/openim"
    "github.com/aliyun/wuying-sdk-go/internal/interfaces"
    "github.com/aliyun/wuying-sdk-go/model"
    "log/slog"
)
```

## 类型定义

### OpenIMRoutes 结构体

```go
type OpenIMRoutes struct {
    container   interfaces.Container
    imManager   *im.Manager
    authChecker *AuthChecker
    logger      *slog.Logger

    openimOnce   sync.Once
    openimClient *openim.Client
    openimErr    error
}
```

### 字段说明

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `container` | `interfaces.Container` | 依赖注入容器，提供配置、凭证、Token 刷新等共享单例 |
| `imManager` | `*im.Manager` | IM 管理器，负责实际的客户端初始化和 Token 刷新 |
| `authChecker` | `*AuthChecker` | 权限检查器，用于验证认证类型是否被允许调用 OpenIM |
| `logger` | `*slog.Logger` | 结构化日志记录器 |
| `openimOnce` | `sync.Once` | 用于保证 OpenIM 客户端只初始化一次的同步原语 |
| `openimClient` | `*openim.Client` | OpenIM SDK 客户端单例，懒加载创建（直接存储，无适配层） |
| `openimErr` | `error` | 缓存 OpenIM 客户端初始化时的错误，避免重复初始化尝试 |

## 方法签名和说明

### NewOpenIMRoutes

```go
func NewOpenIMRoutes(c interfaces.Container, imMgr *im.Manager, ac *AuthChecker, logger *slog.Logger) *OpenIMRoutes
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `c interfaces.Container` — 依赖容器<br>`imMgr *im.Manager` — IM 管理器<br>`ac *AuthChecker` — 权限检查器<br>`logger *slog.Logger` — 日志记录器 |
| **返回值** | `*OpenIMRoutes` — 新创建的 OpenIMRoutes 实例 |
| **功能描述** | 创建一个新的 OpenIMRoutes 实例 |

### InitOpenIMClient

```go
func (r *OpenIMRoutes) InitOpenIMClient() (*openim.Client, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无（使用接收者 `r *OpenIMRoutes`） |
| **返回值** | `*openim.Client` — OpenIM SDK 客户端实例<br>`error` — 错误信息 |
| **功能描述** | 初始化并返回 OpenIM 客户端。实现懒加载单例模式，包含权限检查、数据库健康检查和自动重试机制 |

#### 初始化流程

```
1. 权限检查 (CapSendMessage)
2. 验证认证类型为 AuthTypeAuthCode
3. 快速路径检查:
   -> 如果 openimClient 已缓存且 openimErr 为 nil:
      -> 检查数据库状态 checkOpenIMDatabase()
         -> 数据库正常: 直接返回缓存的客户端
         -> 数据库关闭: 重置 openimOnce，清空缓存，继续初始化
4. 重试循环 (最多 3 次):
   -> sync.Once.Do():
      -> 调用 imManager.Client() 获取客户端
      -> 设置三个回调:
         -> SetOnUserTokenExpired: Token 过期时自动刷新
         -> SetOnKickedOffline: 账号被踢下线时记录日志
         -> SetOnConnectFailed: 连接失败时记录日志
      -> 直接存储 *openim.Client（无适配层）
   -> 检查 openimErr:
      -> 为 nil: 返回成功
      -> 是数据库关闭错误: 清理数据库目录，重置状态，重试
      -> 其他错误: 返回错误
5. 返回结果
```

### 内部辅助方法

#### cleanupIMDatabase

```go
func (r *OpenIMRoutes) cleanupIMDatabase()
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | 无 |
| **功能描述** | 删除 IM SDK 的数据目录，强制下次初始化时创建新的数据库。如果配置中没有 `IMDataDir` 则直接返回 |

#### checkOpenIMDatabase

```go
func (r *OpenIMRoutes) checkOpenIMDatabase() error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `error` — 数据库状态检查结果 |
| **功能描述** | 通过调用轻量的 `GetConversationList(0, 0)` 检查 IM 数据库是否仍然打开 |

#### isDatabaseClosedError

```go
func (r *OpenIMRoutes) isDatabaseClosedError(err error) bool
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `err error` — 要检查的错误 |
| **返回值** | `bool` — 是否为数据库关闭错误 |
| **功能描述** | 检查错误信息是否包含 "database is closed" 或 "sql: database is closed" |

## 单例和延迟初始化机制

### 设计要点

1. **sync.Once 懒加载**: 使用 `openimOnce` 确保客户端只初始化一次
2. **错误缓存**: `openimErr` 缓存初始化错误，避免重复失败的初始化尝试
3. **数据库健康检查**: 在返回缓存客户端前检查数据库状态
4. **自动恢复**: 检测到数据库关闭时自动清理并重试（最多 3 次）
5. **Token 自动刷新**: Token 过期时自动调用 `RefreshIMToken` 并重新登录
6. **无适配层**: 直接返回 `*openim.Client`，无需 `openIMClientAdapter`

### 状态机

```
                    +------------------+
                    |   未初始化状态     |
                    | openimClient=nil |
                    | openimErr=nil    |
                    +--------+---------+
                             |
                     InitOpenIMClient()
                             |
                             v
                    +------------------+
                    |   初始化中状态     |
                    | sync.Once.Do()   |
                    +--------+---------+
                             |
              +--------------+--------------+
              |                             |
              v                             v
    +-------------------+        +-------------------+
    | 初始化成功状态     |        | 初始化失败状态     |
    | openimClient!=nil |        | openimErr!=nil    |
    | openimErr=nil     |        +--------+----------+
    +--------+----------+                 |
             |                            |
     checkOpenIMDatabase()                 |
             |                            |
    +--------+--------+                   |
    |                 |                   |
  正常              关闭                   |
    |                 |                   |
    v                 v                   v
  返回客户端    重置状态 -> 重试          返回错误
                    (最多3次)
```

### 回调注册

在 `sync.Once.Do()` 内部注册三个回调：

```go
// 1. Token 过期回调
client.SetOnUserTokenExpired(func() {
    ctx := context.Background()
    if err := r.container.RefreshIMToken(ctx); err != nil {
        r.logger.Error("Failed to refresh token", "err", err)
    } else {
        r.logger.Info("Token refreshed")
    }
})

// 2. 被踢下线回调
client.SetOnKickedOffline(func() {
    r.logger.Error("Account kicked offline")
})

// 3. 连接失败回调
client.SetOnConnectFailed(func(code int32, msg string) {
    r.logger.Error("Connection failed", "code", code, "msg", msg)
})
```

## 伪代码

```
CLASS OpenIMRoutes
    FIELDS
        container: Container
        imManager: *im.Manager
        authChecker: AuthChecker
        logger: Logger
        openimOnce: SyncOnce
        openimClient: *openim.Client
        openimErr: Error

    CONSTRUCTOR NewOpenIMRoutes(container, imManager, authChecker, logger):
        this.container = container
        this.imManager = imManager
        this.authChecker = authChecker
        this.logger = logger
        this.openimOnce = NEW SyncOnce()
        this.openimClient = nil
        this.openimErr = nil

    METHOD InitOpenIMClient() -> (*openim.Client, Error):
        authType = container.Credential().Type()

        // 1. 权限检查
        err = authChecker.Check(CapSendMessage, authType)
        IF err != nil:
            RETURN nil, err

        IF authType != AuthTypeAuthCode:
            RETURN nil, errNotImplemented

        // 2. 快速路径：检查缓存
        IF openimClient != nil AND openimErr == nil:
            dbErr = checkOpenIMDatabase()
            IF dbErr == nil:
                RETURN openimClient, nil
            // 数据库已关闭，重置
            logger.Warn("IM database closed, reinitializing")
            openimOnce = NEW SyncOnce()
            openimClient = nil
            openimErr = nil

        // 3. 重试初始化（最多 3 次）
        FOR attempt = 1 TO 3:
            openimOnce.Do(FUNCTION():
                client, err = imManager.Client()
                IF err != nil:
                    openimErr = WRAP(err, "init IM client")
                    RETURN
                IF client == nil:
                    openimErr = NEW("IM client not available")
                    RETURN

                // 设置回调
                client.SetOnUserTokenExpired(FUNCTION():
                    ctx = context.Background()
                    err = container.RefreshIMToken(ctx)
                    IF err != nil:
                        logger.Error("Failed to refresh token", err)
                    ELSE:
                        logger.Info("Token refreshed")
                )

                client.SetOnKickedOffline(FUNCTION():
                    logger.Error("Account kicked offline")
                )

                client.SetOnConnectFailed(FUNCTION(code, msg):
                    logger.Error("Connection failed", code, msg)
                )

                // 直接存储客户端，无需适配层
                openimClient = client
            )

            IF openimErr == nil:
                RETURN openimClient, nil

            // 数据库关闭错误则清理并重试
            IF isDatabaseClosedError(openimErr) AND attempt < 3:
                logger.Warn("Retrying IM initialization", attempt)
                cleanupIMDatabase()
                openimOnce = NEW SyncOnce()
                openimClient = nil
                openimErr = nil
                CONTINUE

            RETURN openimClient, openimErr

        RETURN openimClient, openimErr

    METHOD cleanupIMDatabase():
        dataDir = container.Config().IMDataDir()
        IF dataDir == "":
            RETURN
        logger.Info("cleaning up IM database", dataDir)
        os.RemoveAll(dataDir)  // 忽略错误，只记录警告

    METHOD checkOpenIMDatabase() -> error:
        IF openimClient == nil:
            RETURN "IM client is nil"

        _, err = openimClient.GetConversationList(ctx, 0, 0)
        IF err != nil AND isDatabaseClosedError(err):
            RETURN WRAP(err, "IM database closed")

        RETURN nil

    METHOD isDatabaseClosedError(err) -> bool:
        IF err == nil:
            RETURN false
        errStr = err.Error()
        RETURN contains(errStr, "database is closed") OR
               contains(errStr, "sql: database is closed")
```

## 与其他 Routes 的关系

`OpenIMRoutes` 是独立的初始化模块，其他 Routes 通过 `container.OpenIMRoutes().InitOpenIMClient()` 获取 OpenIM 客户端：

```
SessionRoutes    ──> container.OpenIMRoutes().InitOpenIMClient() ──> *openim.Client
MessageRoutes    ──> container.OpenIMRoutes().InitOpenIMClient() ──> *openim.Client
EventRoutes      ──> container.OpenIMRoutes().InitOpenIMClient() ──> *openim.Client
```

这种设计避免了循环依赖，每个 Routes 类只依赖 `Container` 接口。

## 注意事项

1. **数据库目录清理**: `cleanupIMDatabase()` 会删除整个 IM 数据目录。这会丢失所有本地缓存的对话和消息，客户端需要重新从服务器同步
2. **重试限制**: 最多重试 3 次初始化。如果 3 次都失败（非数据库关闭错误），会返回最后一个错误
3. **sync.Once 重置**: 标准库的 `sync.Once` 不支持重置。代码中通过创建新的 `sync.Once{}` 实例来实现重置，这是安全但非常规的做法
4. **轻量健康检查**: `checkOpenIMDatabase()` 使用 `GetConversationList(0, 0)` 作为健康检查，这是一个轻量级操作，不会对性能造成显著影响
5. **Token 刷新**: Token 过期回调在后台自动执行 Token 刷新和重新登录，对用户透明
6. **无适配层**: 直接返回 `*openim.Client`，不再需要 `openIMClientAdapter`，简化了代码结构
7. **回调线程安全**: OpenIM SDK 的回调可能在任意 goroutine 中执行，回调函数中的操作应考虑线程安全
8. **权限检查**: 每次调用 `InitOpenIMClient()` 都会进行权限检查，确保调用方有 `CapSendMessage` 权限
