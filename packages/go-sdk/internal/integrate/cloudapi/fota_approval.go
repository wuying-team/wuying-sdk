package cloudapi

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/aliyun/wuying-sdk-go/model"
)

// FOTA has no caller replay token. Device UUID is not an idempotency key.
func fotaTransportFailure(ctx context.Context, dispatched bool) *model.BusinessError {
	code, outcome := "OUTCOME_UNKNOWN", "unknown"
	if !dispatched {
		code, outcome = "CANCELLED", "not_started"
	}
	if ctx == nil {
		code = "INVALID_ARGUMENT"
	} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		code = "TIMEOUT"
	} else if errors.Is(ctx.Err(), context.Canceled) {
		code = "CANCELLED"
	}
	return model.NewBusinessError(code, outcome)
}

func validateFotaReply(body []byte, status int, params map[string]string) error {
	unknown := model.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	var meta struct {
		Code      string
		Success   *bool
		RequestId string
	}
	if len(body) > maxReadBody || !utf8.Valid(body) || json.Unmarshal(body, &meta) != nil {
		unknown.Code = "PROTOCOL_ERROR"
		return unknown
	}
	// Bounded service metadata must not carry the imported credential tuple.
	if len(meta.RequestId) > 0 && len(meta.RequestId) <= 512 && strings.IndexFunc(meta.RequestId, unicode.IsControl) < 0 {
		safe := true
		for key, value := range params {
			k := strings.ToLower(key)
			if value != "" && (strings.Contains(k, "token") || strings.Contains(k, "session") || strings.Contains(k, "secret") || strings.Contains(k, "password")) && strings.Contains(meta.RequestId, value) {
				safe = false
			}
		}
		if safe {
			unknown.TraceID = meta.RequestId
		}
	}
	if status >= 400 && status < 500 && status != 408 && status != 429 && unknown.TraceID != "" {
		switch meta.Code {
		case "InvalidParameter", "MissingParameter", "Forbidden", "Unauthorized", "NOT_LOGIN":
			unknown.Code, unknown.Outcome = "BUSINESS_REJECTED", "confirmed"
			return unknown
		}
	}
	if status < 200 || status >= 300 || meta.Success != nil && !*meta.Success || meta.Code != "" && meta.Code != "Success" && meta.Code != "200" {
		return unknown
	}
	if unknown.TraceID == "" {
		unknown.Code = "PROTOCOL_ERROR"
		return unknown
	}
	return nil
}
