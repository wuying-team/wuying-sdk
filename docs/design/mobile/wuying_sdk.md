> 历史文档：下述旧 mobile 绑定已于 2026-10-15 退役，不能用于新版 IM。新版入口见 [Android](../../../packages/android-sdk/README.md)、[iOS](../../../packages/ios-sdk/README.md) 和 [统一移动绑定合同](../../../packages/go-sdk/docs/MOBILE_BINDING.md)。

# Mobile Wuying SDK 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/mobile/wuying_sdk.go`

`wuying_sdk.go` 是 `wuyingsdk` 包的入口文件，提供了兼容 `gomobile` 的 SDK 初始化和生命周期管理功能。该包是整个移动端 SDK 对外暴露的 API 入口。

`gomobile` 限制说明：
- 不支持 map、`time.Duration`、`*slog.Logger` 等复杂类型作为导出字段
- 不支持外部包的类型作为导出函数参数
- 所有导出类型只能使用：基本类型、string、[]byte、error，或本包中的导出类型

本包通过以下方式规避限制：
- 使用简单结构体替代复杂配置
- 将所有 `model` 包类型转换为本地等价类型
- 提供基本类型参数而非结构体指针

---

## 类型定义

### SDKConfig

```go
type SDKConfig struct {
    AuthCode       string
    Region         string
    DataDir        string
    TimeoutSeconds int
    MaxRetries     int
    Debug          bool
}
```

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| AuthCode | string | 是 | - | 从服务端获取的认证码 |
| Region | string | 否 | - | 区域标识（如 "cn-shanghai"），预留字段 |
| DataDir | string | 是 | - | IM 本地数据存储目录（Android: context.getFilesDir() + "/wuying"） |
| TimeoutSeconds | int | 否 | 30 | 请求超时时间（秒） |
| MaxRetries | int | 否 | 3 | 最大重试次数 |
| Debug | bool | 否 | false | 是否开启调试日志，预留字段 |

**说明**: gomobile 兼容的配置结构体。所有字段均为基本类型，确保可以被 Java/ObjC 直接访问。

---

### Client

```go
type Client struct {
    client    *wuying.Client
    sdkConfig *SDKConfig
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| client | *wuying.Client | 内部 SDK 客户端（不导出） |
| sdkConfig | *SDKConfig | SDK 配置（不导出） |

**说明**: 包装内部 `wuying.Client` 的 gomobile 兼容客户端。提供 SDK 初始化和生命周期管理功能。

---

## 函数说明

### GetSDKVersion()

```go
func GetSDKVersion() string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| 无 | - | - |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | SDK 版本号（当前为 "1.0.0"） |

**功能描述**: 返回当前 SDK 版本字符串。

---

### NewSDKConfig()

```go
func NewSDKConfig(authCode string, region string, dataDir string) *SDKConfig
```

| 参数 | 类型 | 说明 |
|------|------|------|
| authCode | string | 认证码 |
| region | string | 区域标识 |
| dataDir | string | 本地数据目录 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *SDKConfig | 创建的配置对象 |

**功能描述**: 创建包含最小必填字段的 `SDKConfig`。超时和重试次数使用默认值。

---

### NewClient()

```go
func NewClient(sdkCfg *SDKConfig) (*Client, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| sdkCfg | *SDKConfig | SDK 配置 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *Client | 初始化完成的 SDK 客户端 |
| error | 初始化失败时返回错误 |

**功能描述**: 从 `SDKConfig` 创建新的 Wuying SDK 客户端。

**关键流程**:

1. 校验 `sdkCfg` 不为 nil
2. 校验 `sdkCfg.AuthCode` 不为空
3. 调用 `buildInternalConfig()` 将 `SDKConfig` 转换为内部 `config.UserConfig`
4. 构建 `wuying.ClientOptions`，设置 `AuthCode`
5. 调用 `wuying.NewClient()` 创建内部客户端
6. 返回包装后的 `Client`

---

### buildInternalConfig()

```go
func buildInternalConfig(s *SDKConfig) *config.UserConfig
```

| 参数 | 类型 | 说明 |
|------|------|------|
| s | *SDKConfig | gomobile 兼容配置 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *config.UserConfig | 内部用户配置 |

**功能描述**: 将 gomobile 兼容的 `SDKConfig` 转换为内部 `config.UserConfig`。

**转换规则**:

| SDKConfig 字段 | UserConfig 字段 | 转换规则 |
|----------------|-----------------|----------|
| (固定) | IMPlatformID | 固定为 1 |
| DataDir | IMDataDir | 如果非空则设置 |
| TimeoutSeconds | Timeout | 如果 > 0 则转换为 `time.Duration` |
| MaxRetries | MaxRetries | 如果 > 0 则设置 |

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
| error | 关闭失败时返回错误；成功返回 nil |

**功能描述**: 释放客户端持有的所有资源。包含 nil 检查，可以安全地多次调用。

---

### IsValid()

```go
func (c *Client) IsValid() bool
```

| 参数 | 类型 | 说明 |
|------|------|------|
| (接收者) c | *Client | SDK 客户端 |

**返回值**:

| 类型 | 说明 |
|------|------|
| bool | 客户端是否已初始化且可用 |

**功能描述**: 检查客户端是否有效（非 nil 且内部 client 非 nil）。

---

### BuildSingleAgentManager()

```go
func (c *Client) BuildSingleAgentManager() (*SingleAgentManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| (接收者) c | *Client | SDK 客户端 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *SingleAgentManager | 初始化完成的单 Agent 管理器 |
| error | 初始化失败时返回错误 |

**功能描述**: 创建并初始化 `SingleAgentManager`。内部调用 `c.client.BuildSingleAgentManager()`，使用 `context.Background()` 作为上下文。

**关键流程**:

1. 调用内部 client 的 `BuildSingleAgentManager(context.Background())`
2. 内部自动完成 Agent 选择、IM 初始化、会话匹配/创建
3. 将返回的内部 Manager 包装为 gomobile 兼容的 `SingleAgentManager`

---

## 常量

### EventType 常量

| 常量名 | 值 | 说明 |
|--------|-----|------|
| EventTypeMessage | "message" | 最终消息事件 |
| EventTypeStreamMessage | "stream_message" | 流式消息事件 |

---

### MessageRole 常量

| 常量名 | 值 | 说明 |
|--------|-----|------|
| MessageRoleUser | "user" | 用户角色 |
| MessageRoleAssistant | "assistant" | 助手角色 |
| MessageRoleSystem | "system" | 系统角色 |

---

### MessageType 常量

| 常量名 | 值 | 说明 |
|--------|-----|------|
| MessageTypeText | "text" | 文本消息类型 |

---

## 伪代码示例

### 初始化 SDK

```
// Android 示例
config = wuyingsdk.NewSDKConfig(
    auth_code_from_server,
    "cn-shanghai",
    context.getFilesDir() + "/wuying"
)
config.TimeoutSeconds = 30
config.MaxRetries = 3

client, err = wuyingsdk.NewClient(config)
if err != nil {
    print("SDK 初始化失败:", err)
    return
}

print("SDK 版本:", wuyingsdk.GetSDKVersion())
print("客户端有效:", client.IsValid())
```

### 初始化 SDK（完整配置）

```
config = &wuyingsdk.SDKConfig{
    AuthCode:       "your_auth_code",
    Region:         "cn-shanghai",
    DataDir:        "/data/data/com.example.app/files/wuying",
    TimeoutSeconds: 60,
    MaxRetries:     5,
    Debug:          true,
}

client, err = wuyingsdk.NewClient(config)
```

### 生命周期管理

```
// 应用启动时
client, _ = wuyingsdk.NewClient(config)

// 使用 SDK
mgr, _ = client.BuildSingleAgentManager()
// ... 使用 mgr 进行交互

// 应用退出或后台时
err = client.Close()
if err != nil {
    print("关闭失败:", err)
}
```

### Android Activity 生命周期集成

```
class MainActivity : Activity() {
    private var client: Client? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        
        val config = wuyingsdk.NewSDKConfig(
            authCode,
            "cn-shanghai",
            filesDir.path + "/wuying"
        )
        
        try {
            client = wuyingsdk.NewClient(config)
        } catch (e: Exception) {
            showError("SDK 初始化失败")
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        client?.Close()
    }
}
```

---

## 注意事项

1. **gomobile 限制**: 所有导出类型和字段必须使用基本类型，不能使用 map、接口、外部包类型
2. **DataDir 路径**: Android 上应使用 `context.getFilesDir() + "/wuying"` 作为数据目录；iOS 上使用 Documents 目录
3. **Region 预留**: `Region` 字段当前预留，未在实际请求中使用
4. **Debug 预留**: `Debug` 字段当前预留，未实际影响日志级别
5. **幂等 Close**: `Close()` 方法包含 nil 检查，可以安全地多次调用
6. **IsValid 检查**: 调用 API 前建议使用 `IsValid()` 检查客户端状态
7. **上下文处理**: `BuildSingleAgentManager()` 内部使用 `context.Background()`，移动端不需要传递 context
8. **版本管理**: SDK 版本硬编码为 "1.0.0"，后续发布需要更新
9. **配置校验**: `NewClient` 严格校验 `AuthCode` 不能为空，`DataDir` 可以为空但可能导致 IM 存储异常
10. **线程安全**: Client 的方法可以在不同线程调用，但 Close 后不应再使用
