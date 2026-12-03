# Error Codes 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/internal/errors/codes.go`

`codes.go` 定义了 SDK 中所有错误码的常量和默认错误消息。错误码按照功能模块进行分组，每个错误码都有唯一的数值标识和对应的英文描述信息。该模块是 SDK 错误处理的基础设施，为各模块提供统一的错误码体系。

错误码设计特点：
- 使用 Go 的类型别名 `type ErrorCode int` 定义，兼具类型安全和数值比较能力
- 按功能模块分段编号，便于识别错误来源
- 提供 `Code()` 和 `Message()` 方法获取错误码值和默认描述

---

## 类型定义

### ErrorCode

```go
type ErrorCode int
```

| 字段 | 类型 | 说明 |
|------|------|------|
| (底层类型) | int | 数值型错误码 |

**说明**: `ErrorCode` 是基于 `int` 的类型别名，用于定义类型安全的错误码。每个错误码常量都是 `ErrorCode` 类型。

**提供的方法**:

| 方法签名 | 说明 |
|----------|------|
| `Code() int` | 返回错误码的数值 |
| `Message() string` | 返回错误码对应的默认英文描述信息 |

---

## 错误码常量

### SDK Core 错误码 (1000-1999)

| 常量名 | 数值 | 默认消息 | 说明 |
|--------|------|----------|------|
| ErrCodeUnknown | 9000 | "unknown error" | 未知错误 |
| ErrCodeInternal | 1000 | "internal error" | 内部错误 |
| ErrCodeInvalidParameter | 1001 | "invalid parameter" | 参数无效 |
| ErrCodeNotInitialized | 1002 | "not initialized" | 未初始化 |
| ErrCodeClosed | 1003 | "closed" | 已关闭 |

---

### Authentication 错误码 (2000-2999)

| 常量名 | 数值 | 默认消息 | 说明 |
|--------|------|----------|------|
| ErrCodeAuthFailed | 2000 | "authentication failed" | 认证失败 |
| ErrCodeTokenExpired | 2001 | "token expired" | Token 过期 |
| ErrCodeTokenInvalid | 2002 | "token invalid" | Token 无效 |
| ErrCodePermissionDenied | 2003 | "permission denied" | 权限不足 |
| ErrCodeCredentialError | 2004 | "credential error" | 凭证错误 |

---

### Network/Transport 错误码 (3000-3999)

| 常量名 | 数值 | 默认消息 | 说明 |
|--------|------|----------|------|
| ErrCodeNetworkError | 3000 | "network error" | 网络错误 |
| ErrCodeTimeout | 3001 | "request timeout" | 请求超时 |
| ErrCodeRateLimited | 3002 | "rate limited" | 请求频率受限 |
| ErrCodeServerError | 3003 | "server error" | 服务端错误 |

---

### IM 错误码 (4000-4999)

| 常量名 | 数值 | 默认消息 | 说明 |
|--------|------|----------|------|
| ErrCodeIMInitFailed | 4000 | "IM initialization failed" | IM 初始化失败 |
| ErrCodeIMLoginFailed | 4001 | "IM login failed" | IM 登录失败 |
| ErrCodeIMReLoginFailed | 4002 | "IM re-login failed" | IM 重新登录失败 |
| ErrCodeIMSendFailed | 4003 | "IM send message failed" | IM 发送消息失败 |
| ErrCodeIMTokenFailed | 4004 | "IM token acquisition failed" | IM Token 获取失败 |
| ErrCodeIMNotReady | 4005 | "IM not ready" | IM 未就绪 |
| ErrCodeIMDBClosed | 4006 | "IM database closed" | IM 数据库已关闭 |

---

### Agent/Business 错误码 (5000-5999)

| 常量名 | 数值 | 默认消息 | 说明 |
|--------|------|----------|------|
| ErrCodeAgentNotFound | 5000 | "agent not found" | Agent 不存在 |
| ErrCodeSessionNotFound | 5001 | "session not found" | 会话不存在 |
| ErrCodeGroupNotFound | 5002 | "group not found" | 群组不存在 |
| ErrCodeBusinessError | 5999 | "business error" | 业务错误 |

---

### Configuration 错误码 (6000-6999)

| 常量名 | 数值 | 默认消息 | 说明 |
|--------|------|----------|------|
| ErrCodeConfigInvalid | 6000 | "invalid configuration" | 配置无效 |
| ErrCodeConfigMissing | 6001 | "missing configuration" | 配置缺失 |

---

## 方法说明

### Message()

```go
func (c ErrorCode) Message() string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| (接收者) c | ErrorCode | 错误码 |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | 错误码对应的默认英文描述；如果错误码未注册，返回 "unknown error" |

**功能描述**: 从 `codeMessages` 映射表中查找并返回错误码对应的默认消息。

---

### Code()

```go
func (c ErrorCode) Code() int
```

| 参数 | 类型 | 说明 |
|------|------|------|
| (接收者) c | ErrorCode | 错误码 |

**返回值**:

| 类型 | 说明 |
|------|------|
| int | 错误码的数值 |

**功能描述**: 返回错误码的整数值。

---

## 内部变量

### codeMessages

```go
var codeMessages = map[ErrorCode]string{ ... }
```

**说明**: 内部映射表，存储错误码到默认消息的映射。该变量不对外暴露，仅供 `Message()` 方法使用。

---

## 伪代码示例

### 基本使用

```
// 获取错误码数值
code = errors.ErrCodeInternal.Code()
// 输出: 1000

// 获取默认消息
msg = errors.ErrCodeInternal.Message()
// 输出: "internal error"

// 获取未注册错误码的消息
msg = ErrorCode(9999).Message()
// 输出: "unknown error"
```

### 构建 SDKError

```
// 在业务代码中构建带错误码的错误
err = &model.SDKError{
    Code:    errors.ErrCodeIMSendFailed.Code(),       // 4003
    CodeStr: errors.ErrCodeIMSendFailed.Message(),    // "IM send message failed"
    Message: "openim: send message: connection reset",
}

// 序列化后
json_str = json.Marshal(err)
// {"code": 4003, "code_str": "IM send message failed", "message": "openim: send message: connection reset"}
```

### 错误码判断

```
func handleError(err error) {
    if sdkErr, ok := err.(*model.SDKError); ok {
        switch sdkErr.Code {
        case errors.ErrCodeAuthFailed.Code():
            print("认证失败，请重新登录")
            navigate_to_login()
            
        case errors.ErrCodeTokenExpired.Code():
            print("Token 已过期")
            refresh_token()
            
        case errors.ErrCodeNetworkError.Code():
            print("网络错误，请检查网络连接")
            show_network_error()
            
        case errors.ErrCodeIMNotReady.Code():
            print("IM 未就绪，请稍后重试")
            
        default:
            print("未知错误:", sdkErr.Message)
        }
    }
}
```

### 错误码范围检查

```
func isErrorCategory(code int, category string) bool {
    switch category {
    case "core":
        return (code >= 1000 && code < 2000) || code == 9000
    case "auth":
        return code >= 2000 && code < 3000
    case "network":
        return code >= 3000 && code < 4000
    case "im":
        return code >= 4000 && code < 5000
    case "agent":
        return code >= 5000 && code < 6000
    case "config":
        return code >= 6000 && code < 7000
    }
    return false
}

// 使用示例
if isErrorCategory(err.Code, "im") {
    print("IM 相关错误")
}
```

---

## 错误码编号规范

```
错误码范围        模块分类            示例
─────────────────────────────────────────────
1000 - 1999      SDK Core           参数错误、未初始化
2000 - 2999      Authentication     认证失败、Token 问题
3000 - 3999      Network/Transport  网络错误、超时
4000 - 4999      IM (即时消息)      消息发送失败、IM 初始化
5000 - 5999      Agent/Business     Agent 不存在、会话不存在
6000 - 6999      Configuration      配置无效、配置缺失
9000             Unknown            未知错误
```

---

## 注意事项

1. **ErrCodeUnknown 的位置**: `ErrCodeUnknown` (9000) 虽然在 9000-9999 范围内定义，但与其他模块常量一起声明，方便使用
2. **未注册错误码**: 如果传入的 `ErrorCode` 未在 `codeMessages` 中注册，`Message()` 方法返回 "unknown error" 而非空字符串
3. **类型安全**: 使用 `ErrorCode` 类型而非直接使用 `int`，可以在编译期防止错误地使用普通整数作为错误码
4. **消息语言**: 所有默认消息均为英文，如果需要中文提示，需要在业务层进行翻译或映射
5. **错误码不可变性**: 错误码常量在编译时确定，运行时不可修改
6. **扩展性**: 每个错误码范围都预留了充足的空间（1000 个），方便后续添加新的错误码
7. **业务错误码**: `ErrCodeBusinessError` (5999) 是一个通用业务错误码，用于无法用现有错误码描述的业务异常情况
