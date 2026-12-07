package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

func operationClient(t *testing.T, admin bool, endpoint string) *Client {
	t.Helper()
	o := ClientOptions{LoginToken: "fixture-login", SessionID: "fixture-session", EndUserID: "user", LoginRegionID: "login-region"}
	if admin {
		o = ClientOptions{AccessKeyID: "fixture-ak", AccessKeySecret: "fixture-sk"}
	}
	c, err := NewClient(o, &config.UserConfig{SalesEndpoint: endpoint, Logger: config.DiscardLogger, DataPath: filepath.Join(t.TempDir(), "user.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}
func TestDesktopOperationModesAndPartialReset(t *testing.T) {
	for _, admin := range []bool{false, true} {
		t.Run(map[bool]string{true: "admin", false: "user"}[admin], func(t *testing.T) {
			var mu sync.Mutex
			requests := []url.Values{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				mu.Lock()
				requests = append(requests, r.Form)
				mu.Unlock()
				if r.Form.Get("Action") == "RebuildDesktops" {
					_ = json.NewEncoder(w).Encode(map[string]interface{}{"RequestId": "reset-r", "RebuildResults": []map[string]string{{"DesktopId": "a", "Code": "Success"}, {"DesktopId": "b", "Code": "IncorrectDesktopStatus", "Message": "private body"}}})
				} else {
					_ = json.NewEncoder(w).Encode(map[string]string{"RequestId": "operation-r"})
				}
			}))
			defer server.Close()
			c := operationClient(t, admin, server.URL)
			ctx := context.Background()
			base := func() *model.DesktopOperationRequest {
				return &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a", "b"}}
			}
			r := base()
			if !admin {
				r.ClientToken = "request-1"
			}
			if _, err := c.Start(ctx, r); err != nil {
				t.Fatal(err)
			}
			f := false
			r = base()
			r.OSUpdate = &f
			if admin {
				r.StoppedMode = "KeepCharging"
			}
			if _, err := c.Stop(ctx, r); err != nil {
				t.Fatal(err)
			}
			if _, err := c.Reboot(ctx, base()); err != nil {
				t.Fatal(err)
			}
			r = base()
			r.ImageID = "image"
			r.OperateType = "replace"
			receipt, err := c.Reset(ctx, r)
			if err != nil || len(receipt.Results) != 2 || !receipt.Results[0].Accepted || receipt.Results[1].Accepted {
				t.Fatalf("incorrect reset acceptance: %+v %v", receipt, err)
			}
			_, err = c.Delete(ctx, base())
			if admin && err != nil {
				t.Fatal(err)
			}
			if !admin {
				var e *model.BusinessError
				if !errors.As(err, &e) || e.Code != "UNSUPPORTED" {
					t.Fatal("user delete must fail closed")
				}
			}
			mu.Lock()
			defer mu.Unlock()
			want := 4
			if admin {
				want = 5
			}
			if len(requests) != want {
				t.Fatalf("requests=%d", len(requests))
			}
			tokens := map[string]bool{}
			for _, p := range requests {
				if !admin {
					token := p.Get("ClientToken")
					if token == "" || tokens[token] {
						t.Error("missing or reused user idempotency token")
					}
					tokens[token] = true
				}
				version := "2020-10-02"
				if admin {
					version = "2020-09-30"
				}
				if p.Get("Version") != version || p.Get("RegionId") != "cn-hangzhou" || p.Get("DesktopId.1") != "a" || p.Get("DesktopId.2") != "b" || p.Has("LoginRegionId") {
					t.Error("incorrect routing/target")
				}
				if admin {
					values := map[string]string{}
					for k, v := range p {
						if k != "Signature" {
							values[k] = v[0]
						}
					}
					if p.Get("Signature") != cloudapi.SignRPC("POST", values, "fixture-sk") || p.Has("LoginToken") {
						t.Error("incorrect administrator auth")
					}
				} else if p.Get("LoginToken") != "fixture-login" || p.Get("SessionId") != "fixture-session" || p.Get("ClientId") != "sdk-client" || p.Has("AccessKeyId") || p.Has("Signature") {
					t.Error("incorrect user auth")
				}
			}
			if requests[1].Get("OsUpdate") != "false" {
				t.Error("explicit false lost")
			}
		})
	}
}
func TestDesktopOperationRejectsScopeAndNeverRetries(t *testing.T) {
	for _, admin := range []bool{false, true} {
		t.Run(map[bool]string{true: "admin", false: "user"}[admin], func(t *testing.T) {
			var mu sync.Mutex
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				calls++
				mu.Unlock()
				w.WriteHeader(504)
				_ = json.NewEncoder(w).Encode(map[string]string{"Code": "Timeout", "Message": "fixture-login fixture-sk"})
			}))
			defer server.Close()
			c := operationClient(t, admin, server.URL)
			for _, r := range []*model.DesktopOperationRequest{{RegionID: "cn-hangzhou"}, {RegionID: "cn-hangzhou", DesktopIDs: []string{"a", "a"}}, {RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}, ImageID: "unsupported"}} {
				if _, err := c.Start(context.Background(), r); err == nil {
					t.Fatal("invalid request accepted")
				}
			}
			if _, err := c.Reset(context.Background(), &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}, ImageID: "   "}); err == nil {
				t.Fatal("reset with blank image accepted")
			}
			_, err := c.Start(context.Background(), &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}})
			var e *model.BusinessError
			if !errors.As(err, &e) || e.Outcome != "unknown" {
				t.Fatal("intermediary failure is not a confirmed rejection")
			}
			mu.Lock()
			if calls != 1 {
				t.Error("write was retried or invalid request submitted")
			}
			mu.Unlock()
			_ = c.Close()
			_, err = c.Start(context.Background(), &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}})
			if !errors.As(err, &e) || e.Code != "CLIENT_CLOSED" {
				t.Fatal("closed client allowed operation")
			}
		})
	}
}

func TestDesktopResetAdministratorImageOmission(t *testing.T) {
	for _, admin := range []bool{false, true} {
		t.Run(fmt.Sprintf("admin=%t", admin), func(t *testing.T) {
			calls := make(chan url.Values, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				calls <- r.Form
				_ = json.NewEncoder(w).Encode(map[string]interface{}{"RequestId": "r", "RebuildResults": []map[string]string{{"DesktopId": "a", "Code": "Success"}}})
			}))
			defer server.Close()
			c := operationClient(t, admin, server.URL)
			result, err := c.Reset(context.Background(), &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}})
			if !admin {
				var e *model.BusinessError
				if !errors.As(err, &e) || e.Code != "INVALID_ARGUMENT" || len(calls) != 0 {
					t.Fatalf("user image requirement: %v", err)
				}
				return
			}
			if err != nil || result == nil || len(result.Results) != 1 || !result.Results[0].Accepted {
				t.Fatalf("admin reset: %+v %v", result, err)
			}
			p := <-calls
			if p.Get("Action") != "RebuildDesktops" || p.Has("ImageId") || p.Has("OperateType") {
				t.Fatal("SDK replaced service defaults")
			}
		})
	}
}
func TestDesktopResetReceiptMustCoverEveryTarget(t *testing.T) {
	if _, err := desktopReceipt([]byte(`{"RequestId":"r","RebuildResults":[{"DesktopId":"a","Code":"Success"}]}`), "reset", []string{"a", "b"}); err == nil {
		t.Fatal("missing target accepted")
	}
	if _, err := desktopReceipt([]byte(`{"RequestId":"r","RebuildResults":[{"DesktopId":"a","Code":"Success"},{"DesktopId":"a","Code":"Success"}]}`), "reset", []string{"a", "b"}); err == nil {
		t.Fatal("duplicate target accepted")
	}
}

func TestDesktopOperationInFlightCancellation(t *testing.T) {
	for _, admin := range []bool{false, true} {
		for _, closeClient := range []bool{false, true} {
			t.Run(fmt.Sprintf("admin=%t/close=%t", admin, closeClient), func(t *testing.T) {
				reached := make(chan struct{})
				disconnected := make(chan struct{})
				release := make(chan struct{})
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					_, _ = io.Copy(io.Discard, r.Body)
					close(reached)
					select {
					case <-r.Context().Done():
						close(disconnected)
					case <-release:
					}
				}))
				defer server.Close()
				defer close(release)
				c := operationClient(t, admin, server.URL)
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				done := make(chan error, 1)
				go func() {
					_, err := c.Start(ctx, &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}})
					done <- err
				}()
				select {
				case <-reached:
				case <-time.After(5 * time.Second):
					t.Fatal("request not submitted")
				}
				if closeClient {
					_ = c.Close()
				} else {
					cancel()
				}
				select {
				case err := <-done:
					var e *model.BusinessError
					if !errors.As(err, &e) || e.Outcome != "unknown" {
						t.Fatalf("in-flight write outcome: %v", err)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("operation did not cancel")
				}
				select {
				case <-disconnected:
				case <-time.After(5 * time.Second):
					t.Fatal("HTTP request remained active")
				}
			})
		}
	}
}
