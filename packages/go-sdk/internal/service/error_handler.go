package service

import (
	"errors"
	"net"
	"os"
	"strings"

	sdkerr "github.com/aliyun/wuying-sdk-go/internal/errors"
	"github.com/aliyun/wuying-sdk-go/model"
)

// ErrorHandler classifies transport/API errors into SDK error types.
type ErrorHandler struct{}

// NewErrorHandler creates a new ErrorHandler.
func NewErrorHandler() *ErrorHandler {
	return &ErrorHandler{}
}

// Classify converts a raw error into an appropriate SDK error type.
func (h *ErrorHandler) Classify(err error, operation string) error {
	if err == nil {
		return nil
	}

	// Check for transport API errors
	var apiErr *model.APIError
	if errors.As(err, &apiErr) {
		return h.classifyAPIError(apiErr, operation)
	}

	// Check for network errors
	var netErr *net.OpError
	if errors.As(err, &netErr) {
		return &model.NetworkError{
			SDKError: model.SDKError{
				Code:    sdkerr.ErrCodeNetworkError.Code(),
				CodeStr: sdkerr.ErrCodeNetworkError.Message(),
				Message: operation + ": " + netErr.Error(),
			},
			Cause: netErr,
		}
	}

	// Check for timeout
	if os.IsTimeout(err) || strings.Contains(err.Error(), "timeout") {
		return &model.TimeoutError{
			SDKError: model.SDKError{
				Code:    sdkerr.ErrCodeTimeout.Code(),
				CodeStr: sdkerr.ErrCodeTimeout.Message(),
				Message: operation + ": request timed out",
			},
			Cause: err,
		}
	}

	// Check for context cancellation
	if errors.Is(err, os.ErrDeadlineExceeded) {
		return &model.TimeoutError{
			SDKError: model.SDKError{
				Code:    sdkerr.ErrCodeTimeout.Code(),
				CodeStr: sdkerr.ErrCodeTimeout.Message(),
				Message: operation + ": deadline exceeded",
			},
			Cause: err,
		}
	}

	return &model.SDKError{
		Code:    sdkerr.ErrCodeUnknown.Code(),
		CodeStr: sdkerr.ErrCodeUnknown.Message(),
		Message: operation + ": " + err.Error(),
	}
}

func (h *ErrorHandler) classifyAPIError(apiErr *model.APIError, operation string) error {
	switch {
	case apiErr.StatusCode == 401 || apiErr.StatusCode == 403:
		return &model.AuthError{
			SDKError: model.SDKError{
				Code:      sdkerr.ErrCodeAuthFailed.Code(),
				CodeStr:   sdkerr.ErrCodeAuthFailed.Message(),
				Message:   operation + ": " + apiErr.Message,
				RequestID: apiErr.RequestID,
			},
		}
	case apiErr.StatusCode == 429:
		return &model.RateLimitError{
			SDKError: model.SDKError{
				Code:      sdkerr.ErrCodeRateLimited.Code(),
				CodeStr:   sdkerr.ErrCodeRateLimited.Message(),
				Message:   operation + ": " + apiErr.Message,
				RequestID: apiErr.RequestID,
			},
		}
	case apiErr.StatusCode >= 500:
		return &model.ServerError{
			SDKError: model.SDKError{
				Code:      sdkerr.ErrCodeServerError.Code(),
				CodeStr:   sdkerr.ErrCodeServerError.Message(),
				Message:   operation + ": " + apiErr.Message,
				RequestID: apiErr.RequestID,
			},
			StatusCode: apiErr.StatusCode,
		}
	default:
		return &model.CloudBusinessError{
			SDKError: model.SDKError{
				Code:      sdkerr.ErrCodeBusinessError.Code(),
				CodeStr:   sdkerr.ErrCodeBusinessError.Message(),
				Message:   operation + ": " + apiErr.Message,
				RequestID: apiErr.RequestID,
			},
			ErrorCode: apiErr.Code,
		}
	}
}
