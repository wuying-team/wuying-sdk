package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestResetKnownSuccessCodesKeepActualReceiptAndPartialRejection(t *testing.T) {
	for _, admin := range []bool{false, true} {
		for _, code := range []string{"Success", "success", "SUCCESS", " success", "success ", "200", "Unknown", "IncorrectDesktopStatus", ""} {
			t.Run(map[bool]string{false: "user", true: "admin"}[admin]+"/"+code, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					_ = r.ParseForm()
					if r.Form.Get("Action") != "RebuildDesktops" {
						t.Error("mutation method changed")
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "original-reset-request", "RebuildResults": []map[string]string{{"DesktopId": "a", "Code": code}, {"DesktopId": "b", "Code": "IncorrectDesktopStatus"}}})
				}))
				defer server.Close()
				c := operationClient(t, admin, server.URL)
				out, err := c.Reset(context.Background(), &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a", "b"}, ImageID: "original-image"})
				if code == "" {
					var b *model.BusinessError
					if !errors.As(err, &b) || b.Code != "PROTOCOL_ERROR" || b.Outcome != "unknown" || out != nil {
						t.Fatal("missing per-desktop code became accepted")
					}
					return
				}
				if err != nil || out == nil || out.RequestID != "original-reset-request" || len(out.Results) != 2 || out.Results[0].DesktopID != "a" || out.Results[0].Code != code || out.Results[0].Accepted != (code == "Success" || code == "success") || out.Results[1].Accepted || out.Results[1].Code != "IncorrectDesktopStatus" {
					t.Fatalf("original reset acceptance/identity/code changed: %+v %v", out, err)
				}
			})
		}
	}
}
