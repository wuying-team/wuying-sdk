# IM Manager 模块文档

> 对应源码：`internal/im/manager.go`

---

## 文件概述

`manager.go` 实现了即时通讯（IM）管理器 `Manager`，负责封装所有与 IM 相关的操作。该模块的核心职责包括：

1. **IM SDK 延迟初始化**：在首次需要时才初始化 OpenIM SDK，包括获取 IM Token、端点信息、SDK 初始化和登录
2. **IM 令牌管理**：提供 IM 令牌的刷新和重新登录能力
3. **IM 用户 ID 管理**：管理从 CloudAPI 获取的 IM 用户 ID
4. **凭证状态感知**：仅在 AuthCodeCredential 类型且凭据就绪时才进行 IM 初始化

该模块将 IM 逻辑从 ServiceContainer 中分离出来，遵循单一职责原则，使容器代码更简洁、更易于维护。

---

## 类型定义详解

### Manager

```go
type Manager struct {
    cfg        config.Config
    credential model.Credential
    apiClient  *cloudapi.AnonymousClient

    // Protected by mu after initialization.
    mu       sync.RWMutex
    imUserID string
    client   *openim.Client
}
```

**字段说明：**

| 字段名 | 类型 | 可见性 | 说明 |
|--------|------|--------|------|
| cfg | config.Config | 私有 | SDK 配置对象，用于获取客户端 ID、平台 ID、日志记录器、数据目录等 |
| credential | model.Credential | 私有 | 认证凭据，用于获取 SessionId 和 LoginToken |
| apiClient | *cloudapi.AnonymousClient | 私有 | CloudAPI 匿名客户端，用于调用 ConsumerUserGetExtToken 获取 IM 相关令牌和端点 |
| mu | sync.RWMutex | 私有 | 读写互斥锁，保护 `imUserID` 和 `client` 字段的并发访问 |
| imUserID | string | 私有 | IM 用户 ID，从 ConsumerUserGetExtToken 响应中获取 |
| client | *openim.Client | 私有 | OpenIM 客户端实例，完成初始化并登录后的 IM SDK 客户端 |

**设计要点：**

| 设计点 | 说明 |
|--------|------|
| 延迟初始化 | `client` 字段在创建时为零值（nil），首次调用 `Client()` 时才进行实际初始化 |
| 双重检查锁 | `Client()` 方法使用读锁快速检查 -> 释放 -> 初始化 -> 写锁二次检查的模式，避免不必要的阻塞 |
| 凭证类型感知 | 只对 AuthCodeCredential 执行初始化，其他类型直接返回 `(nil, nil)` |

---

## 方法签名和说明

### NewManager

```go
func NewManager(cfg config.Config, credential model.Credential, apiClient *cloudapi.AnonymousClient) *Manager
```

| 属性 | 说明 |
|------|------|
| 功能 | 创建一个新的 IM 管理器实例 |
| 输入 | cfg (config.Config) - SDK 配置, credential (model.Credential) - 认证凭据, apiClient (*cloudapi.AnonymousClient) - CloudAPI 匿名客户端 |
| 返回 | *Manager - IM 管理器实例 |
| 说明 | 此方法仅创建结构体实例，不执行任何网络请求或 SDK 初始化 |

---

### Client

```go
func (m *Manager) Client() (*openim.Client, error)
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回已初始化的 IM 客户端。如果尚未初始化，则执行完整的初始化流程 |
| 输入 | 无 |
| 返回 | (*openim.Client, error) - 对于非 AuthCode 凭证，返回 (nil, nil) |

**执行流程：**

```
1. 快速检查（读锁）
   mu.RLock()
   if client != nil:
       c = client
       mu.RUnlock()
       return c, nil  // 已初始化，快速返回
   mu.RUnlock()

2. 凭证类型检查
   authCodeCred, ok = credential.(*AuthCodeCredential)
   if !ok:
       return nil, nil  // 非 AuthCode 凭据，不支持 IM

3. 凭据就绪性检查
   sessionId, _, _, _, isExpired = authCodeCred.TokenInfo()
   if isExpired || sessionId == "":
       logger.Warn("credential not ready for IM init")
       return nil, nil  // 凭据未就绪，返回 nil

4. 获取完整令牌
   fullLoginToken = authCodeCred.LoginToken()
   fullSessionId = authCodeCred.SessionID()
   if fullLoginToken == "" || fullSessionId == "":
       logger.Warn("credential tokens empty")
       return nil, nil

5. 执行初始化
   client, err = m.initialize(fullSessionId, fullLoginToken)
   if err != nil:
       return nil, err

6. 二次检查并赋值（写锁）
   mu.Lock()
   defer mu.Unlock()
   if m.client == nil:
       m.client = client  // 防止并发初始化覆盖
   return m.client, nil
```

---

### RefreshToken

```go
func (m *Manager) RefreshToken(ctx context.Context) error
```

| 属性 | 说明 |
|------|------|
| 功能 | 刷新 IM 令牌并执行重新登录。在 IM Token 过期时被连接监听器调用 |
| 输入 | ctx (context.Context) - 上下文 |
| 返回 | error - 刷新或重新登录失败时返回错误 |

**执行流程：**

```
1. 凭证类型检查
   cred, ok = credential.(*AuthCodeCredential)
   if !ok:
       return SDKError("credential is not AuthCodeCredential")

2. 获取当前令牌
   sessionId = cred.SessionID()
   loginToken = cred.LoginToken()
   if sessionId == "" || loginToken == "":
       return SDKError("credential expired or empty")

3. 获取新 IM Token
   extTokenResp, extErr = apiClient.ConsumerUserGetExtToken(ctx, &ConsumerUserGetExtTokenReq{
       SessionId:  sessionId,
       LoginToken: loginToken,
       ClientId:   cfg.ClientID(),
       PlatformId: cfg.IMPlatformID(),
   })
   if extErr != nil:
       return SDKError("get new IM token: " + extErr.Error())
   if extTokenResp.TokenInfo == nil:
       return SDKError("get new IM token: empty token info")

4. 更新 IM 用户 ID
   m.imUserID = extTokenResp.TokenInfo.ImUserId

5. 获取 IM 客户端（读锁）
   mu.RLock()
   client = m.client
   mu.RUnlock()
   if client == nil:
       return SDKError("IM client not initialized")

6. 重新登录
   err = client.ReLogin(ctx, extTokenResp.TokenInfo.ImUserId, extTokenResp.TokenInfo.Token)
   if err != nil:
       return SDKError("IM re-login failed: " + err.Error())

7. return nil  // 刷新和重新登录成功
```

---

### UserID

```go
func (m *Manager) UserID() string
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回 IM 用户 ID |
| 输入 | 无 |
| 返回 | string - IM 用户 ID（从 ConsumerUserGetExtToken 获取） |
| 线程安全 | 是（使用 mu.RLock 保护） |

---

### initialize（内部方法）

```go
func (m *Manager) initialize(fullSessionId, fullLoginToken string) (*openim.Client, error)
```

| 属性 | 说明 |
|------|------|
| 功能 | 执行实际的 IM SDK 初始化流程 |
| 输入 | fullSessionId (string) - 完整会话 ID, fullLoginToken (string) - 完整登录令牌 |
| 返回 | (*openim.Client, error) - 初始化完成的 IM 客户端或错误 |

**执行流程：**

```
1. 获取 IM Token 和端点
   extTokenResp, extErr = apiClient.ConsumerUserGetExtToken(context.Background(), &ConsumerUserGetExtTokenReq{
       SessionId:  fullSessionId,
       LoginToken: fullLoginToken,
       ClientId:   cfg.ClientID(),
       PlatformId: cfg.IMPlatformID(),
   })
   if extErr != nil:
       return nil, SDKError("get ext token: " + extErr.Error())
   if extTokenResp.TokenInfo == nil:
       return nil, SDKError("get ext token: empty token info")

   日志: "got IM token and endpoints"
         userId, apiEndpoint, wsEndpoint

2. 归一化端点
   imAPIEndpoint = normalizeAPIEndpoint(extTokenResp.TokenInfo.ImApiEndpoint)
   imWSSEndpoint = normalizeWSSendpoint(extTokenResp.TokenInfo.ImWssEndpoint)

   如果 imAPIEndpoint == "" || imWSSEndpoint == "":
       return nil, SDKError("missing IM endpoints")

3. 更新 IM 用户 ID（写锁）
   mu.Lock()
   m.imUserID = extTokenResp.TokenInfo.ImUserId
   mu.Unlock()

4. 创建 IM 数据目录
   os.MkdirAll(cfg.IMDataDir(), 0755)
   如果失败:
       return nil, SDKError("create IM data dir: " + err.Error())

5. 创建 IM 客户端
   oiClient = openim.NewClient(cfg, imAPIEndpoint, imWSSEndpoint)

6. 初始化 IM SDK
   oiClient.Init(context.Background())
   如果失败:
       return nil, SDKError("im init: " + err.Error())

7. 登录 IM
   oiClient.Login(context.Background(), extTokenResp.TokenInfo.ImUserId, extTokenResp.TokenInfo.Token)
   如果失败:
       return nil, SDKError("im login: " + err.Error())

8. 日志: "IM initialization completed"
   return oiClient, nil
```

---

### normalizeAPIEndpoint（内部函数）

```go
func normalizeAPIEndpoint(endpoint string) string
```

| 属性 | 说明 |
|------|------|
| 功能 | 为 API 端点添加 `https://` 前缀（如果缺失） |
| 输入 | endpoint (string) - 原始 API 端点 |
| 返回 | string - 归一化后的 API 端点 |

**规则：**
- 空字符串：返回空字符串
- 以 `http` 开头：原样返回
- 其他：添加 `https://` 前缀

---

### normalizeWSSendpoint（内部函数）

```go
func normalizeWSSendpoint(endpoint string) string
```

| 属性 | 说明 |
|------|------|
| 功能 | 为 WebSocket 端点添加 `wss://` 前缀（如果缺失） |
| 输入 | endpoint (string) - 原始 WS 端点 |
| 返回 | string - 归一化后的 WS 端点 |

**规则：**
- 空字符串：返回空字符串
- 以 `wss:` 开头：原样返回
- 其他：添加 `wss://` 前缀

---

## IM 初始化流程

### 完整初始化时序

```
用户/组件                    Manager                     CloudAPI                   OpenIM SDK
  |                            |                            |                          |
  |-- Client() -------------->|                            |                          |
  |                            |-- [双重检查: client==nil?] |                          |
  |                            |-- [检查: AuthCodeCredential?]                       |
  |                            |-- [检查: 凭据就绪?]       |                          |
  |                            |                            |                          |
  |                            |-- initialize(sid, token)->|                          |
  |                            |                            |                          |
  |                            |-- ConsumerUserGetExtToken>|                          |
  |                            |                            |-- 返回 TokenInfo -------->|
  |                            |                            |  (ImUserId, Token,       |
  |                            |                            |   ImApiEndpoint,         |
  |                            |                            |   ImWssEndpoint)          |
  |                            |                            |                          |
  |                            |-- normalizeAPIEndpoint()   |                          |
  |                            |-- normalizeWSSendpoint()   |                          |
  |                            |-- os.MkdirAll(dataDir)     |                          |
  |                            |                            |                          |
  |                            |-- NewClient(api, ws) ------>|------------------------>|
  |                            |                            |                          |
  |                            |-- Init() ----------------->|------------------------>|
  |                            |                            |                          |-- SDK 初始化
  |                            |                            |                          |
  |                            |-- Login(userId, token) --->|------------------------>|
  |                            |                            |                          |-- 登录 IM
  |                            |                            |                          |
  |                            |<--- *openim.Client --------|<-------------------------|
  |<--- *openim.Client --------|                            |                          |
```

### 端点归一化示例

```
输入: "im-api.example.com"
normalizeAPIEndpoint -> "https://im-api.example.com"

输入: "https://im-api.example.com"
normalizeAPIEndpoint -> "https://im-api.example.com"  (不变)

输入: "im-ws.example.com"
normalizeWSSendpoint -> "wss://im-ws.example.com"

输入: "wss://im-ws.example.com"
normalizeWSSendpoint -> "wss://im-ws.example.com"  (不变)
```

---

## IM 令牌刷新流程

### 刷新时序

```
OpenIM 连接监听器             Manager                     CloudAPI                   OpenIM SDK
  |                            |                            |                          |
  |-- OnUserTokenExpired ---->|                            |                          |
  |                            |                            |                          |
  |-- RefreshToken(ctx) ----->|                            |                          |
  |                            |                            |                          |
  |                            |-- [检查: AuthCodeCredential?]                        |
  |                            |-- [检查: sessionId/loginToken 非空]                  |
  |                            |                            |                          |
  |                            |-- ConsumerUserGetExtToken>|                          |
  |                            |                            |-- 返回新 TokenInfo ----->|
  |                            |                            |  (ImUserId, Token)       |
  |                            |                            |                          |
  |                            |-- m.imUserID = newUserId   |                          |
  |                            |                            |                          |
  |                            |-- client.ReLogin(userId, token) -------------------->|
  |                            |                            |                          |-- 重新登录
  |                            |                            |                          |
  |<--- nil ------------------|                            |<-------------------------|
```

---

## 生命周期管理

### 创建阶段

```go
manager := im.NewManager(cfg, credential, apiClient)
// 此时仅存储引用，不执行任何网络请求
```

### 初始化阶段（首次调用 Client() 时）

```
1. ConsumerUserGetExtToken  --> 获取 IM Token、端点信息
2. normalizeAPIEndpoint     --> 归一化 API 端点
3. normalizeWSSendpoint     --> 归一化 WS 端点
4. os.MkdirAll              --> 创建 IM 数据目录
5. openim.NewClient         --> 创建 OpenIM 客户端
6. oiClient.Init            --> 初始化 IM SDK
7. oiClient.Login           --> 登录 IM
```

### 运行阶段

- IM 客户端保持连接状态
- 当收到 `OnUserTokenExpired` 事件时，调用 `RefreshToken()` 刷新令牌并重新登录

### 销毁阶段

```go
// Manager 本身没有显式的 Close 方法
// 资源释放在 ServiceContainer.Close() 中完成:
if sc.openimClient != nil {
    sc.openimClient.Close(context.Background())
}
```

---

## 伪代码示例

### 完整 IM 初始化

```
// 步骤 1: 创建 Manager（由 ServiceContainer 完成）
manager = NewManager(cfg, credential, apiClient)

// 步骤 2: 获取 IM 客户端（触发初始化）
client, err = manager.Client()
    |
    +-- [读锁] if client != nil --> return client  (已初始化)
    +-- [读锁] release
    |
    +-- if credential 不是 AuthCodeCredential:
    |       return nil, nil
    |
    +-- sessionId, _, _, _, isExpired = credential.TokenInfo()
    +-- if isExpired || sessionId == "":
    |       return nil, nil  (凭据未就绪)
    |
    +-- loginToken = credential.LoginToken()
    +-- sessionId = credential.SessionID()
    +-- if loginToken == "" || sessionId == "":
    |       return nil, nil
    |
    +-- initialize(sessionId, loginToken)
        |
        +-- extTokenResp = apiClient.ConsumerUserGetExtToken(ctx, req)
        |       req = {
        |           SessionId: sessionId,
        |           LoginToken: loginToken,
        |           ClientId: cfg.ClientID(),
        |           PlatformId: cfg.IMPlatformID()
        |       }
        |
        +-- imApiEndpoint = normalizeAPIEndpoint(extTokenResp.ImApiEndpoint)
        +-- imWsEndpoint = normalizeWSSendpoint(extTokenResp.ImWssEndpoint)
        |
        +-- if imApiEndpoint == "" || imWsEndpoint == "":
        |       return error("missing IM endpoints")
        |
        +-- [写锁] manager.imUserID = extTokenResp.ImUserId
        |
        +-- os.MkdirAll(cfg.IMDataDir(), 0755)
        |
        +-- oiClient = openim.NewClient(cfg, imApiEndpoint, imWsEndpoint)
        +-- oiClient.Init(ctx)
        +-- oiClient.Login(ctx, extTokenResp.ImUserId, extTokenResp.Token)
        |
        +-- return oiClient, nil
    |
    +-- [写锁] if manager.client == nil:
    |       manager.client = client
    +-- return client, nil

// 步骤 3: 获取 IM 用户 ID
userId = manager.UserID()

// 步骤 4: 使用 IM 客户端发送消息
client.SendTextMessage(ctx, recvID, groupID, text)
```

### IM 令牌刷新

```
// 当 OpenIM 连接监听器检测到 Token 过期时
func onUserTokenExpired() {
    manager.RefreshToken(ctx)
        |
        +-- cred = credential.(*AuthCodeCredential)
        +-- sessionId = cred.SessionID()
        +-- loginToken = cred.LoginToken()
        |
        +-- extTokenResp = apiClient.ConsumerUserGetExtToken(ctx, req)
        |
        +-- manager.imUserID = extTokenResp.ImUserId  (更新用户 ID)
        |
        +-- [读锁] client = manager.client
        +-- if client == nil:
        |       return error("IM client not initialized")
        |
        +-- client.ReLogin(ctx, extTokenResp.ImUserId, extTokenResp.Token)
        |
        +-- return nil  (刷新成功)
}
```

### 端点归一化逻辑

```
normalizeAPIEndpoint(endpoint):
    if endpoint == "":
        return ""
    if endpoint[:4] != "http":
        return "https://" + endpoint
    return endpoint

normalizeWSSendpoint(endpoint):
    if endpoint == "":
        return ""
    if endpoint[:4] != "wss:":
        return "wss://" + endpoint
    return endpoint
```

---

## 线程安全说明

`Manager` 是**线程安全**的，使用了以下同步机制：

| 场景 | 锁类型 | 说明 |
|------|--------|------|
| 读取 IM 用户 ID | `sync.RWMutex`（读锁） | `UserID()` |
| 快速检查 client 是否已初始化 | `sync.RWMutex`（读锁） | `Client()` 的第一步检查 |
| 更新 IM 用户 ID | `sync.RWMutex`（写锁） | `initialize()` 中赋值 `imUserID` |
| 赋值 IM 客户端（防并发覆盖） | `sync.RWMutex`（写锁） | `Client()` 完成初始化后的二次检查 |
| 读取 IM 客户端 | `sync.RWMutex`（读锁） | `RefreshToken()` 中获取 client 引用 |

**双重检查锁模式：**

```
Client() 方法使用双重检查锁来确保线程安全的延迟初始化:

步骤 1 (读锁):     mu.RLock()
                   if client != nil {  // 第一次检查
                       return client
                   }
                   mu.RUnlock()

步骤 2 (初始化):   client = initialize()  // 无锁状态下初始化（可能多个 goroutine 同时执行）

步骤 3 (写锁):     mu.Lock()
                   if m.client == nil {  // 第二次检查
                       m.client = client // 只有第一个到达的 goroutine 赋值
                   }
                   mu.Unlock()
                   return m.client
```

这种模式的优点：
- 已初始化后：只需一次读锁，性能接近无锁
- 首次初始化时：避免在持有写锁的情况下执行耗时操作（网络请求）
- 并发安全：确保只有一个初始化结果被保留

---

## 注意事项

1. **仅支持 AuthCode 凭证**：Manager 只对 `AuthCodeCredential` 类型的凭据执行 IM 初始化。对于其他类型的凭据，`Client()` 返回 `(nil, nil)`，调用方必须处理 nil 情况

2. **凭据就绪性检查**：即使凭证类型正确，如果 `sessionId` 为空或令牌已过期，`Client()` 也会返回 `(nil, nil)` 而不是阻塞等待。这要求调用方在凭据就绪后再调用 `Client()`

3. **context.Background() 的使用**：`initialize()` 方法中使用 `context.Background()` 而不是传入的上下文，这意味着初始化过程不受调用方上下文取消的影响。这确保了 IM 初始化能够完成，但也意味着无法通过取消上下文来中断初始化

4. **数据目录自动创建**：`initialize()` 会自动调用 `os.MkdirAll(cfg.IMDataDir(), 0755)` 创建 IM 数据目录。如果目录创建失败（如权限不足），初始化将失败

5. **端点归一化**：API 端点和 WS 端点的归一化是**非幂等**的。如果端点已经包含协议前缀，不会重复添加；但如果端点以 `ftp://` 等非预期前缀开头，仍会被添加 `https://` 前缀

6. **错误类型统一**：所有错误都包装为 `model.SDKError` 类型，包含数字错误码、字符串错误码和详细描述，便于调用方进行错误分类和处理

7. **日志记录**：每个关键步骤都有详细的日志记录，包括：
   - 获取 IM Token 和端点
   - IM SDK 初始化成功
   - IM 登录成功
   - 令牌刷新开始/成功
   - 凭据未就绪的警告

8. **Manager 无 Close 方法**：Manager 本身不管理资源的生命周期，资源释放由 ServiceContainer 负责。Manager 中的 `client` 字段指向的 `openim.Client` 由容器在 `Close()` 中调用 `client.Close()`

9. **ConsumerUserGetExtToken 调用**：该 API 被调用了两次——一次在 `initialize()` 中，一次在 `RefreshToken()` 中。两次调用使用相同的请求参数，但目的不同：
   - `initialize()`：首次获取 IM Token、端点信息和用户 ID
   - `RefreshToken()`：获取新的 IM Token 用于重新登录

10. **并发初始化的竞态条件处理**：如果多个 goroutine 同时调用 `Client()`，它们可能同时进入 `initialize()` 方法。通过写锁保护下的二次检查 (`if m.client == nil`)，确保只有第一个完成的初始化结果被保留，后续的初始化结果被丢弃
