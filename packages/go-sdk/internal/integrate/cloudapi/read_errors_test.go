package cloudapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"testing"

	"github.com/aliyun/wuying-sdk-go/model"
)

func TestReadErrorPreservesReasonWithoutCloudBody(t *testing.T) {
	cases := []struct {
		name  string
		err   error
		code  string
		retry bool
	}{
		{"not-login", &model.APIError{StatusCode: 400, Code: "NOT_LOGIN", Message: "credential-secret", RequestID: "cloud-request", Endpoint: "https://example.invalid/?token=secret", RawBody: []byte("secret")}, "UNAUTHENTICATED", false},
		{"401", &model.APIError{StatusCode: 401}, "UNAUTHENTICATED", false},
		{"403", &model.APIError{StatusCode: 403}, "FORBIDDEN", false},
		{"400", &model.APIError{StatusCode: 400, Code: "InvalidParameter"}, "BUSINESS_REJECTED", false},
		{"429", &model.APIError{StatusCode: 429}, "SYNC_NOT_READY", true},
		{"503", &model.APIError{StatusCode: 503}, "SYNC_NOT_READY", true},
		{"504", &model.APIError{StatusCode: 504}, "TIMEOUT", true},
		{"deadline", fmt.Errorf("request failed: %w", context.DeadlineExceeded), "TIMEOUT", true},
		{"cancel", context.Canceled, "CANCELLED", false},
		{"network", &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("credential-secret")}, "SYNC_NOT_READY", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := ReadError(tc.err)
			business, ok := err.(*model.BusinessError)
			if !ok || business.Code != tc.code || business.Retryable != tc.retry || business.Outcome != "not_started" {
				t.Fatal(err)
			}
			raw, _ := json.Marshal(business)
			if strings.Contains(string(raw), "secret") {
				t.Fatal("raw error leaked")
			}
			if tc.name == "not-login" && business.TraceID != "cloud-request" {
				t.Fatal("correlation lost")
			}
		})
	}
	original := model.NewBusinessError("CONFLICT", "confirmed")
	if ReadError(original) != original || ReadError(nil) != nil {
		t.Fatal("existing contract changed")
	}
	err := ReadError(&model.APIError{StatusCode: 400, RequestID: "bad credential value"}).(*model.BusinessError)
	if err.TraceID != "" {
		t.Fatal("unsafe request ID exported")
	}
}
