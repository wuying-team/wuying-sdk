# Config 配置模块文档

## 文件概述

`config.go` 是无影 SDK 的配置管理模块，负责管理 SDK 的所有配置项。该模块采用了**双层配置架构**设计：

- **UserConfig（公开 API）**：面向用户的配置结构体，提供简洁的配置选项，支持部分配置和零值默认机制。
- **Config 接口（内部 API）**：面向 SDK 内部模块的配置接口，提供完整的配置访问方法，隐藏实现细节。

该模块通过 `MergeToInternal` 函数将用户配置与内部默认值合并，生成完整的内部配置对象，并进行参数校验。

**文件路径**: `wuying-sdk-go/config/config.go`

---

## 类型定义

### 1. DiscardLogger（变量）

一个共享的空操作日志记录器，丢弃所有日志输出。用于不需要日志输出的场景。

```go
var DiscardLogger = slog.New(slog.NewTextHandler(io.Discard, nil))
```

---

### 2. UserConfig（结构体）

面向用户的公开配置结构体。用户创建 SDK 客户端时传入此结构体，可省略字段使用默认值。

#### 字段说明

| 字段名 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `Timeout` | `time.Duration` | `30s` | HTTP 请求超时时间 |
| `MaxRetries` | `int` | `3` | 最大重试次数。设为 0 时使用默认值 |
| `Logger` | `*slog.Logger` | 标准输出文本日志器 | 结构化日志记录器 |
| `ClientID` | `string` | `"sdk-client"` | 客户端标识符，用于 API 请求 |
| `IMDataDir` | `string` | `/tmp/wuying-im-data` | IM SDK 本地数据目录 |
| `IMPlatformID` | `int32` | `1` | IM 平台标识符：1=Linux, 2=Windows, 3=MacOS, 4=iOS, 5=Android, 6=Web |
| `SkillMgmtEndpoint` | `string` | `"https://ecd.cn-shanghai.aliyuncs.com"` | Skill 管理 API 端点地址 |
| `SalesEndpoint` | `string` | `"https://ecd.cn-shanghai.aliyuncs.com"` | Sales/Credit API 端点地址 |
| `AccessKeyID` | `string` | `""` | 阿里云 AccessKey ID，用于 AK/SK 签名的 API 调用（如 Model Config API） |
| `AccessKeySecret` | `string` | `""` | 阿里云 AccessKey Secret，用于 AK/SK 签名的 API 调用 |

---

### 3. Config（接口）

内部配置接口，由 SDK 内部模块消费。定义了所有配置项的访问方法。

#### 方法签名

| 方法签名 | 返回值 | 说明 | 分类 |
|----------|--------|------|------|
| `Timeout() time.Duration` | `time.Duration` | 获取 HTTP 请求超时时间 | Core |
| `MaxRetries() int` | `int` | 获取最大重试次数 | Core |
| `RetryBaseDelay() time.Duration` | `time.Duration` | 获取重试基础延迟时间 | Core |
| `RetryMaxDelay() time.Duration` | `time.Duration` | 获取重试最大延迟时间 | Core |
| `Logger() *slog.Logger` | `*slog.Logger` | 获取日志记录器 | Core |
| `ClientID() string` | `string` | 获取客户端标识符 | Core |
| `IMDataDir() string` | `string` | 获取 IM 数据目录 | IM |
| `IMPlatformID() int32` | `int32` | 获取 IM 平台标识符 | IM |
| `IMLogLevel() uint32` | `uint32` | 获取 IM 日志级别 | IM |
| `IMLogFilePath() string` | `string` | 获取 IM 日志文件路径 | IM |
| `AuthCodeRefreshInterval() time.Duration` | `time.Duration` | 获取认证码刷新间隔 | Auth |
| `LoginTokenDefaultExpiry() time.Duration` | `time.Duration` | 获取登录令牌默认过期时间 | Auth |
| `AppStreamEndpoint() string` | `string` | 获取云 API 端点地址 | Cloud API |
| `SkillMgmtEndpoint() string` | `string` | 获取 Skill 管理 API 端点地址 | Cloud API |
| `SalesEndpoint() string` | `string` | 获取 Sales/Credit API 端点地址 | Cloud API |
| `AccessKeyID() string` | `string` | 获取 AK/SK 的 AccessKey ID | Cloud API |
| `AccessKeySecret() string` | `string` | 获取 AK/SK 的 AccessKey Secret | Cloud API |

---

### 4. internalConfig（结构体）

`Config` 接口的内部实现结构体。包含所有配置字段，通过方法实现 `Config` 接口。该结构体不对外暴露。

#### 字段说明

| 字段名 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `timeout` | `time.Duration` | `30s` | HTTP 请求超时 |
| `maxRetries` | `int` | `3` | 最大重试次数 |
| `retryBaseDelay` | `time.Duration` | `200ms` | 重试基础延迟（指数退避起点） |
| `retryMaxDelay` | `time.Duration` | `5s` | 重试最大延迟上限 |
| `logger` | `*slog.Logger` | stdout 文本日志器 | 结构化日志记录器 |
| `clientID` | `string` | `"sdk-client"` | 客户端标识符 |
| `imDataDir` | `string` | `/tmp/wuying-im-data` | IM 数据目录 |
| `imPlatformID` | `int32` | `1` | IM 平台 ID（Linux） |
| `imLogLevel` | `uint32` | `5` | IM 日志级别 |
| `imLogFilePath` | `string` | `{imDataDir}/im.log` | IM 日志文件路径（自动派生） |
| `authCodeRefreshInterval` | `time.Duration` | `30m` | 认证码刷新间隔 |
| `loginTokenDefaultExpiry` | `time.Duration` | `2h` | 登录令牌默认过期时间 |
| `appStreamEndpoint` | `string` | `https://appstream-center.cn-shanghai.aliyuncs.com` | 云 API 端点 |
| `skillMgmtEndpoint` | `string` | `https://ecd.cn-shanghai.aliyuncs.com` | Skill 管理 API 端点 |
| `salesEndpoint` | `string` | `https://ecd.cn-shanghai.aliyuncs.com` | Sales/Credit API 端点 |
| `accessKeyID` | `string` | `""` | AK/SK 的 AccessKey ID |
| `accessKeySecret` | `string` | `""` | AK/SK 的 AccessKey Secret |

---

## 核心方法

### MergeToInternal

```go
func MergeToInternal(user *UserConfig) (Config, error)
```

#### 参数说明

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `user` | `*UserConfig` | 否（可为 nil） | 用户配置，nil 表示全部使用默认值 |

#### 返回值

| 返回值 | 类型 | 说明 |
|--------|------|------|
| `Config` | `Config` 接口 | 合并后的内部配置对象 |
| `error` | `error` | 配置校验失败时返回错误 |

#### 功能描述

1. 创建带有默认值的 `internalConfig` 实例
2. 如果用户配置非 nil，则应用用户覆盖值
3. 自动派生 `IMLogFilePath`（基于 `IMDataDir`）
4. 执行配置校验
5. 返回 `Config` 接口或错误

---

## 使用场景

### 场景 1：使用全部默认配置

```go
cfg, err := config.MergeToInternal(nil)
// 所有配置使用默认值
```

### 场景 2：自定义部分配置

```go
userCfg := &config.UserConfig{
    Timeout:    60 * time.Second,
    MaxRetries: 5,
    ClientID:   "my-app-client",
}
cfg, err := config.MergeToInternal(userCfg)
// Timeout、MaxRetries、ClientID 使用自定义值，其余使用默认值
```

### 场景 3：自定义 IM 数据目录

```go
userCfg := &config.UserConfig{
    IMDataDir:    "/var/data/my-im-data",
    IMPlatformID: 2, // Windows
}
cfg, err := config.MergeToInternal(userCfg)
// IMLogFilePath 自动设为 "/var/data/my-im-data/im.log"
```

### 场景 4：使用空日志记录器

```go
userCfg := &config.UserConfig{
    Logger: config.DiscardLogger,
}
cfg, err := config.MergeToInternal(userCfg)
```

---

## 数据流转图

```
┌─────────────────────────────────────────────────────────────────────┐
│                         用户层 (User Layer)                          │
│                                                                     │
│  UserConfig{                                                        │
│    Timeout: 60s                                                     │
│    MaxRetries: 5                                                    │
│    Logger: customLogger                                             │
│    ClientID: "my-client"                                            │
│    IMDataDir: "/data/im"                                            │
│    IMPlatformID: 2                                                  │
│  }                                                                  │
└──────────────────────────────┬──────────────────────────────────────┘
                               │
                               ▼
┌─────────────────────────────────────────────────────────────────────┐
│                   MergeToInternal(user)                              │
│                                                                     │
│  1. 创建默认 internalConfig                                         │
│     timeout: 30s, maxRetries: 3, retryBaseDelay: 200ms...           │
│                                                                     │
│  2. 应用用户覆盖值（非零值检查）                                      │
│     if user.Timeout > 0     -> cfg.timeout = user.Timeout           │
│     if user.MaxRetries > 0  -> cfg.maxRetries = user.MaxRetries     │
│     if user.Logger != nil   -> cfg.logger = user.Logger             │
│     if user.ClientID != ""  -> cfg.clientID = user.ClientID         │
│     if user.IMDataDir != "" -> cfg.imDataDir = user.IMDataDir       │
│     if user.IMPlatformID!=0 -> cfg.imPlatformID=user.IMPlatformID   │
│     if user.SkillMgmtEndpoint!="" -> cfg.skillMgmtEndpoint=...     │
│                                                                     │
│  3. 派生配置                                                        │
│     imLogFilePath = filepath.Join(imDataDir, "im.log")              │
│                                                                     │
│  4. 校验                                                            │
│     timeout > 0?  maxRetries >= 0?  imDataDir != ""?                │
│     imPlatformID > 0?                                               │
└──────────────────────────────┬──────────────────────────────────────┘
                               │
                   ┌───────────┴───────────┐
                   │ 校验失败              │ 校验成功
                   ▼                       ▼
              return error          return Config 接口
                                    (internalConfig 实例)
                                           │
                                           ▼
┌─────────────────────────────────────────────────────────────────────┐
│                      SDK 内部模块消费                                 │
│                                                                     │
│  cfg.Timeout()         -> 60s                                       │
│  cfg.MaxRetries()      -> 5                                         │
│  cfg.RetryBaseDelay()  -> 200ms (默认)                              │
│  cfg.RetryMaxDelay()   -> 5s (默认)                                 │
│  cfg.Logger()          -> customLogger                              │
│  cfg.ClientID()        -> "my-client"                               │
│  cfg.IMDataDir()       -> "/data/im"                                │
│  cfg.IMPlatformID()    -> 2                                         │
│  cfg.IMLogLevel()      -> 5 (默认)                                  │
│  cfg.IMLogFilePath()   -> "/data/im/im.log" (派生)                   │
│  cfg.AuthCodeRefreshInterval() -> 30m (默认)                        │
│  cfg.LoginTokenDefaultExpiry() -> 2h (默认)                         │
│  cfg.AppStreamEndpoint() -> "https://appstream-center..." (默认)     │
│  cfg.SkillMgmtEndpoint() -> "https://ecd.cn-shanghai..." (默认)      │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 伪代码示例

### MergeToInternal 方法实现逻辑

```
函数 MergeToInternal(用户配置 user):
    // 步骤 1: 创建带有默认值的内部配置
    配置 = new internalConfig
    配置.timeout = 30 秒
    配置.maxRetries = 3
    配置.retryBaseDelay = 200 毫秒
    配置.retryMaxDelay = 5 秒
    配置.logger = 创建标准输出文本日志器
    配置.clientID = "sdk-client"
    配置.imDataDir = 临时目录 + "/wuying-im-data"
    配置.imPlatformID = 1
    配置.imLogLevel = 5
    配置.authCodeRefreshInterval = 30 分钟
    配置.loginTokenDefaultExpiry = 2 小时
    配置.appStreamEndpoint = "https://appstream-center.cn-shanghai.aliyuncs.com"
    配置.skillMgmtEndpoint = "https://ecd.cn-shanghai.aliyuncs.com"
    配置.salesEndpoint = "https://ecd.cn-shanghai.aliyuncs.com"

    // 步骤 2: 应用用户覆盖值（仅当用户提供了非零值时）
    如果 user 不为 nil:
        如果 user.Timeout > 0:
            配置.timeout = user.Timeout
        如果 user.MaxRetries > 0:
            配置.maxRetries = user.MaxRetries
        如果 user.Logger 不为 nil:
            配置.logger = user.Logger
        如果 user.ClientID 不为空字符串:
            配置.clientID = user.ClientID
        如果 user.IMDataDir 不为空字符串:
            配置.imDataDir = user.IMDataDir
        如果 user.IMPlatformID != 0:
            配置.imPlatformID = user.IMPlatformID
        如果 user.SkillMgmtEndpoint 不为空字符串:
            配置.skillMgmtEndpoint = user.SkillMgmtEndpoint
        如果 user.SalesEndpoint 不为空字符串:
            配置.salesEndpoint = user.SalesEndpoint
        如果 user.AccessKeyID 不为空字符串:
            配置.accessKeyID = user.AccessKeyID
        如果 user.AccessKeySecret 不为空字符串:
            配置.accessKeySecret = user.AccessKeySecret

    // 步骤 3: 派生 IMLogFilePath
    配置.imLogFilePath = 路径拼接(配置.imDataDir, "im.log")

    // 步骤 4: 校验配置
    如果 配置.timeout <= 0:
        返回 nil, 错误("config: timeout must be positive")
    如果 配置.maxRetries < 0:
        返回 nil, 错误("config: max retries must be non-negative")
    如果 配置.imDataDir 为空:
        返回 nil, 错误("config: IMDataDir must not be empty")
    如果 配置.imPlatformID <= 0:
        返回 nil, 错误("config: IMPlatformID must be positive")

    // 步骤 5: 返回配置接口
    返回 配置, nil
```

---

## 注意事项

### 1. 零值默认机制

- `MaxRetries` 字段使用 `0` 作为"使用默认值"的标志，因此无法将重试次数设为 `0`（即禁用重试）
- 同样，`IMPlatformID` 使用 `0` 作为"使用默认值"的标志，因此平台 ID 必须大于 0
- 这种设计简化了用户配置，但限制了某些极端场景的配置能力

### 2. 配置不可变性

- `MergeToInternal` 返回的 `Config` 接口是只读的，没有 setter 方法
- 配置一旦创建后不可修改，保证了并发安全性
- 如需修改配置，必须重新调用 `MergeToInternal` 创建新配置

### 3. IMLogFilePath 自动派生

- `IMLogFilePath` 不由用户直接配置，而是基于 `IMDataDir` 自动派生
- 派生规则：`filepath.Join(IMDataDir, "im.log")`
- 这意味着 IM 日志文件始终名为 `im.log`，位于 IM 数据目录下

### 4. 内部默认值不暴露

- `RetryBaseDelay`、`RetryMaxDelay`、`IMLogLevel`、`AuthCodeRefreshInterval`、`LoginTokenDefaultExpiry`、`AppStreamEndpoint` 等字段在 `UserConfig` 中没有暴露
- 用户无法自定义这些值，只能使用内部默认值（`SkillMgmtEndpoint`、`SalesEndpoint`、`AccessKeyID`、`AccessKeySecret` 除外，已在 `UserConfig` 中暴露）
- 如果后续需要开放这些配置，需要在 `UserConfig` 中添加对应字段

### 5. 错误校验

校验规则：
- `timeout` 必须大于 0
- `maxRetries` 必须大于等于 0
- `imDataDir` 不能为空字符串
- `imPlatformID` 必须大于 0

### 6. 线程安全

- `MergeToInternal` 函数本身是线程安全的（无共享状态）
- 返回的 `internalConfig` 对象在创建后不会被修改，可安全并发读取
- `DiscardLogger` 是全局共享变量，但 `slog.Logger` 本身是并发安全的

### 7. 平台 ID 映射

| IMPlatformID 值 | 平台 |
|-----------------|------|
| 1 | Linux |
| 2 | Windows |
| 3 | MacOS |
| 4 | iOS |
| 5 | Android |
| 6 | Web |
