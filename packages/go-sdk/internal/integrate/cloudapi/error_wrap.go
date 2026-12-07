package cloudapi

import (
	"errors"

	sdkerr "github.com/aliyun/wuying-sdk-go/internal/errors"
	"github.com/aliyun/wuying-sdk-go/model"
)

// wrapAPIError extracts *model.APIError from the error chain and returns it directly.
// This prevents %w wrapping from masking the full API error details.
func wrapAPIError(action string, err error) error {
	if apiErr := (*model.APIError)(nil); errors.As(err, &apiErr) {
		return apiErr
	}
	return &model.SDKError{
		Code:    sdkerr.ErrCodeNetworkError.Code(),
		CodeStr: sdkerr.ErrCodeNetworkError.Message(),
		Message: "appstream: " + action + ": " + err.Error(),
	}
}

// wrapDecodeError returns a structured decode error with action context.
func wrapDecodeError(action string, err error) error {
	return &model.SDKError{
		Code:    sdkerr.ErrCodeInternal.Code(),
		CodeStr: sdkerr.ErrCodeInternal.Message(),
		Message: "appstream: " + action + ": decode response: " + err.Error(),
	}
}
