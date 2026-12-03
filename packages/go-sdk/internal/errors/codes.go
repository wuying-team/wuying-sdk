package errors

// ErrorCode defines a numeric error code for the SDK.
// Codes are grouped by category:
//   - 1000-1999: SDK Core errors
//   - 2000-2999: Authentication errors
//   - 3000-3999: Network/Transport errors
//   - 4000-4999: IM (Instant Messaging) errors
//   - 5000-5999: Agent/Business errors
//   - 6000-6999: Configuration errors
//   - 9000-9999: Unknown/Generic errors
type ErrorCode int

// SDK Core errors (1000-1999)
const (
	ErrCodeUnknown            ErrorCode = 9000 // 未知错误
	ErrCodeInternal           ErrorCode = 1000 // 内部错误
	ErrCodeInvalidParameter   ErrorCode = 1001 // 参数无效
	ErrCodeNotInitialized     ErrorCode = 1002 // 未初始化
	ErrCodeClosed             ErrorCode = 1003 // 已关闭
	ErrCodeAlreadyInitialized ErrorCode = 1004 // 重复初始化
)

// Authentication errors (2000-2999)
const (
	ErrCodeAuthFailed       ErrorCode = 2000 // 认证失败
	ErrCodeTokenExpired     ErrorCode = 2001 // Token 过期
	ErrCodeTokenInvalid     ErrorCode = 2002 // Token 无效
	ErrCodePermissionDenied ErrorCode = 2003 // 权限不足
	ErrCodeCredentialError  ErrorCode = 2004 // 凭证错误
)

// Network/Transport errors (3000-3999)
const (
	ErrCodeNetworkError ErrorCode = 3000 // 网络错误
	ErrCodeTimeout      ErrorCode = 3001 // 请求超时
	ErrCodeRateLimited  ErrorCode = 3002 // 请求频率受限
	ErrCodeServerError  ErrorCode = 3003 // 服务端错误
)

// IM errors (4000-4999)
const (
	ErrCodeIMInitFailed    ErrorCode = 4000 // IM 初始化失败
	ErrCodeIMLoginFailed   ErrorCode = 4001 // IM 登录失败
	ErrCodeIMReLoginFailed ErrorCode = 4002 // IM 重新登录失败
	ErrCodeIMSendFailed    ErrorCode = 4003 // IM 发送消息失败
	ErrCodeIMTokenFailed   ErrorCode = 4004 // IM Token 获取失败
	ErrCodeIMNotReady      ErrorCode = 4005 // IM 未就绪
	ErrCodeIMDBClosed      ErrorCode = 4006 // IM 数据库已关闭
)

// Agent/Business errors (5000-5999)
const (
	ErrCodeAgentNotFound   ErrorCode = 5000 // Agent 不存在
	ErrCodeSessionNotFound ErrorCode = 5001 // 会话不存在
	ErrCodeGroupNotFound   ErrorCode = 5002 // 群组不存在
	ErrCodeBusinessError   ErrorCode = 5999 // 业务错误
)

// Configuration errors (6000-6999)
const (
	ErrCodeConfigInvalid ErrorCode = 6000 // 配置无效
	ErrCodeConfigMissing ErrorCode = 6001 // 配置缺失
)

// codeMessages maps error codes to uppercase enum-style names for cross-platform use.
// These values are used as the CodeStr field in SDKError.
var codeMessages = map[ErrorCode]string{
	// SDK Core
	ErrCodeUnknown:            "UNKNOWN",
	ErrCodeInternal:           "INTERNAL",
	ErrCodeInvalidParameter:   "INVALID_PARAMETER",
	ErrCodeNotInitialized:     "NOT_INITIALIZED",
	ErrCodeClosed:             "CLOSED",
	ErrCodeAlreadyInitialized: "ALREADY_INITIALIZED",

	// Authentication
	ErrCodeAuthFailed:       "AUTH_FAILED",
	ErrCodeTokenExpired:     "TOKEN_EXPIRED",
	ErrCodeTokenInvalid:     "TOKEN_INVALID",
	ErrCodePermissionDenied: "PERMISSION_DENIED",
	ErrCodeCredentialError:  "CREDENTIAL_ERROR",

	// Network/Transport
	ErrCodeNetworkError: "NETWORK_ERROR",
	ErrCodeTimeout:      "TIMEOUT",
	ErrCodeRateLimited:  "RATE_LIMITED",
	ErrCodeServerError:  "SERVER_ERROR",

	// IM
	ErrCodeIMInitFailed:    "IM_INIT_FAILED",
	ErrCodeIMLoginFailed:   "IM_LOGIN_FAILED",
	ErrCodeIMReLoginFailed: "IM_RELOGIN_FAILED",
	ErrCodeIMSendFailed:    "IM_SEND_FAILED",
	ErrCodeIMTokenFailed:   "IM_TOKEN_FAILED",
	ErrCodeIMNotReady:      "IM_NOT_READY",
	ErrCodeIMDBClosed:      "IM_DB_CLOSED",

	// Agent/Business
	ErrCodeAgentNotFound:   "AGENT_NOT_FOUND",
	ErrCodeSessionNotFound: "SESSION_NOT_FOUND",
	ErrCodeGroupNotFound:   "GROUP_NOT_FOUND",
	ErrCodeBusinessError:   "BUSINESS_ERROR",

	// Configuration
	ErrCodeConfigInvalid: "CONFIG_INVALID",
	ErrCodeConfigMissing: "CONFIG_MISSING",
}

// Message returns the uppercase enum-style name for the error code.
// Used as the CodeStr field in SDKError for cross-platform use.
func (c ErrorCode) Message() string {
	if msg, ok := codeMessages[c]; ok {
		return msg
	}
	return "UNKNOWN"
}

// Code returns the numeric value of the error code.
func (c ErrorCode) Code() int {
	return int(c)
}
