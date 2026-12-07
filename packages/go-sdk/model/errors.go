package model

import (
	"fmt"

	sdkerr "github.com/aliyun/wuying-sdk-go/internal/errors"
)

// SDKError is the base error type for all SDK errors.
type SDKError struct {
	Code      int    `json:"code"`     // Numeric error code
	CodeStr   string `json:"code_str"` // String error code (deprecated, kept for compatibility)
	Message   string `json:"message"`
	RequestID string `json:"request_id,omitempty"`
}

func (e *SDKError) Error() string {
	if e.RequestID != "" {
		return fmt.Sprintf("wuying: [%d] %s: %s (request_id: %s)", e.Code, e.CodeStr, e.Message, e.RequestID)
	}
	return fmt.Sprintf("wuying: [%d] %s: %s", e.Code, e.CodeStr, e.Message)
}

// GetCode returns the numeric error code.
func (e *SDKError) GetCode() int {
	return e.Code
}

// NetworkError represents a network connectivity issue.
type NetworkError struct {
	SDKError
	Cause error
}

func (e *NetworkError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: %s: %v", e.Code, e.CodeStr, e.Message, e.Cause)
}

func (e *NetworkError) Unwrap() error { return e.Cause }

// TimeoutError represents a request timeout.
type TimeoutError struct {
	SDKError
	Cause error
}

func (e *TimeoutError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: %s", e.Code, e.CodeStr, e.Message)
}

func (e *TimeoutError) Unwrap() error { return e.Cause }

// AuthError represents an authentication or authorization failure.
type AuthError struct {
	SDKError
}

func (e *AuthError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: %s", e.Code, e.CodeStr, e.Message)
}

// PermissionError represents insufficient permissions.
type PermissionError struct {
	SDKError
	Required string
	Current  string
}

func (e *PermissionError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: %s (required: %s, current: %s)", e.Code, e.CodeStr, e.Message, e.Required, e.Current)
}

// BusinessError represents a business logic error from the API.
type CloudBusinessError struct {
	SDKError
	ErrorCode string `json:"error_code"`
}

func (e *CloudBusinessError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: [%s] %s", e.Code, e.CodeStr, e.ErrorCode, e.Message)
}

// RateLimitError represents a rate limiting response.
type RateLimitError struct {
	SDKError
	RetryAfterMs int64
}

func (e *RateLimitError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: %s (retry after %dms)", e.Code, e.CodeStr, e.Message, e.RetryAfterMs)
}

// ServerError represents a server-side error (5xx).
type ServerError struct {
	SDKError
	StatusCode int
}

func (e *ServerError) Error() string {
	return fmt.Sprintf("wuying: [%d] %s: [%d] %s", e.Code, e.CodeStr, e.StatusCode, e.Message)
}

// APIError represents an error response from a remote API with full context.
type APIError struct {
	StatusCode int
	Action     string // API action name (e.g., "GetAuthCode", "ListAgentInstance")
	Version    string // API version (e.g., "2021-02-18")
	Endpoint   string // Target endpoint URL
	Code       string `json:"Code"`
	Message    string `json:"Message"`
	RequestID  string `json:"RequestId"`
	RawBody    []byte // Original response body for detailed error information
}

func (e *APIError) Error() string {
	base := fmt.Sprintf("api error [%d] %s: %s", e.StatusCode, e.Code, e.Message)
	if e.Action != "" {
		base = fmt.Sprintf("api error [%d] %s: %s (action: %s)", e.StatusCode, e.Code, e.Message, e.Action)
	}
	if e.RequestID != "" {
		base += fmt.Sprintf(" (request_id: %s)", e.RequestID)
	}
	if e.Endpoint != "" {
		base += fmt.Sprintf(" (endpoint: %s)", e.Endpoint)
	}
	return base
}

// --- Helper functions for creating SDK errors ---

// NewSDKError creates a new SDKError with the given code and message.
func NewSDKError(code sdkerr.ErrorCode, message string) *SDKError {
	return &SDKError{
		Code:    code.Code(),
		CodeStr: code.Message(),
		Message: message,
	}
}

// NewSDKErrorWithRequestID creates a new SDKError with request ID.
func NewSDKErrorWithRequestID(code sdkerr.ErrorCode, message, requestID string) *SDKError {
	return &SDKError{
		Code:      code.Code(),
		CodeStr:   code.Message(),
		Message:   message,
		RequestID: requestID,
	}
}

// WrapError wraps an error with an SDK error code and message.
func WrapError(code sdkerr.ErrorCode, message string, err error) *SDKError {
	return &SDKError{
		Code:    code.Code(),
		CodeStr: code.Message(),
		Message: message + ": " + err.Error(),
	}
}
