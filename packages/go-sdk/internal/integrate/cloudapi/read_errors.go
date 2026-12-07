package cloudapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"regexp"

	"github.com/aliyun/wuying-sdk-go/model"
)

var diagnosticID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

// ReadError normalizes a control-plane read failure without exposing the cloud
// response, endpoint or credentials. It must not classify mutations as not_started.
func ReadError(err error) error {
	if err == nil {
		return nil
	}
	var existing *model.BusinessError
	if errors.As(err, &existing) {
		return err
	}
	result := model.NewBusinessError("SYNC_NOT_READY", "not_started")
	result.Retryable = true
	switch {
	case errors.Is(err, context.Canceled):
		result.Code = "CANCELLED"
		result.Retryable = false
	case errors.Is(err, context.DeadlineExceeded):
		result.Code = "TIMEOUT"
	default:
		var api *model.APIError
		var network net.Error
		if errors.As(err, &api) {
			switch {
			case api.Code == "NOT_LOGIN" || api.StatusCode == 401:
				result.Code = "UNAUTHENTICATED"
				result.Retryable = false
			case api.StatusCode == 403:
				result.Code = "FORBIDDEN"
				result.Retryable = false
			case api.StatusCode == 408 || api.StatusCode == 504:
				result.Code = "TIMEOUT"
			case api.StatusCode == 429 || api.StatusCode >= 500:
				result.Code = "SYNC_NOT_READY"
			default:
				result.Code = "BUSINESS_REJECTED"
				result.Retryable = false
			}
			if diagnosticID.MatchString(api.RequestID) {
				result.TraceID = api.RequestID
			}
		} else if errors.As(err, &network) && network.Timeout() {
			result.Code = "TIMEOUT"
		}
	}
	return result
}

const maxReadBody = 8 * 1024 * 1024

func readProtocolError() error { return model.NewBusinessError("PROTOCOL_ERROR", "not_started") }

// validateReadBody preserves application-level failures returned with HTTP 200.
// It is used only by RuntimeData and login-ticket reads, never mutating APIs.
func validateReadBody(action, version, endpoint string, body []byte, status int) error {
	trimmed := bytes.TrimSpace(body)
	if len(body) > maxReadBody || len(trimmed) == 0 || trimmed[0] != '{' {
		return readProtocolError()
	}
	var meta struct {
		Code    any
		Success *bool
	}
	if json.Unmarshal(body, &meta) != nil {
		return readProtocolError()
	}
	if meta.Success != nil && !*meta.Success || meta.Code != nil && fmt.Sprint(meta.Code) != "Success" && fmt.Sprint(meta.Code) != "200" {
		return parseAPIError(action, version, endpoint, body, status)
	}
	return nil
}
