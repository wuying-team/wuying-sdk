package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/aliyun/wuying-sdk-go/manager"
	"github.com/aliyun/wuying-sdk-go/model"
)

func TestSceneKeyUsesOriginalUserAndResourceRegionOnce(t *testing.T) {
	var calls atomic.Int32
	forms := make(chan url.Values, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = r.ParseForm()
		forms <- r.Form
		_ = json.NewEncoder(w).Encode(map[string]string{"RequestId": "scene-request", "BaseUrl": "scene.fixture.invalid/service", "Key": "opaque/key+value=", "ExpireTime": "2026-12-01T12:00:00Z"})
	}))
	defer server.Close()
	c := operationClient(t, false, server.URL)
	mgr, err := c.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	value, err := mgr.GenerateSceneKey(context.Background(), &manager.GenerateSceneKeyRequest{DesktopId: "desktop", RegionID: "cn-beijing"})
	if err != nil {
		t.Fatal(err)
	}
	p := <-forms
	if calls.Load() != 1 || p.Get("Action") != "GenerateSceneKey" || p.Get("Version") != "2020-10-02" || p.Get("RegionId") != "cn-beijing" || p.Get("LoginRegionId") != "login-region" || p.Get("Scene") != "AgentGateway" || p.Get("LoginToken") != "fixture-login" || p.Get("SessionId") != "fixture-session" || p.Get("ClientId") == "" || p.Has("Signature") || p.Has("AccessKeyId") {
		t.Fatal("scene key did not use the original user credential and target coordinates")
	}
	if value.RequestID != "scene-request" || value.BaseURL != "https://scene.fixture.invalid/service" || value.Key != "opaque/key+value=" || strings.Contains(value.BaseURL, value.Key) {
		t.Fatal("invalid scene key projection")
	}
	_, err = mgr.GenerateSceneKey(context.Background(), &manager.GenerateSceneKeyRequest{DesktopId: "desktop", RegionID: "cn-beijing", Scene: "8426"})
	if err != nil || (<-forms).Get("Scene") != "8426" {
		t.Fatal("explicit port scene was not preserved", err)
	}
}

func TestSceneKeyFailureDoesNotReplayOrExposeSecrets(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"server failure", `{"Message":"fixture-login private-key"}`, 503},
		{"redirect", `{}`, 302},
		{"rate limited", `{"RequestId":"r","Code":"Forbidden"}`, 429},
		{"unrecognized rejection", `{"RequestId":"r","Code":"Unrecognized"}`, 400},
		{"missing original receipt", `{"Code":"Forbidden"}`, 403},
		{"reflected rejection receipt", `{"RequestId":"fixture-login","Code":"Forbidden"}`, 403},
		{"success status with error", `{"RequestId":"r","Code":"Forbidden"}`, 200},
		{"false success", `{"RequestId":"r","Success":false}`, 200},
		{"nonboolean success", `{"RequestId":"r","Success":"true"}`, 200},
		{"URL control character", `{"RequestId":"r","BaseUrl":"https://scene.invalid\n","Key":"private-key"}`, 200},
		{"invalid UTF8", "{\"RequestId\":\"r\",\"BaseUrl\":\"https://scene.invalid\",\"Key\":\"\xff\"}", 200},
		{"invalid URL", `{"RequestId":"r","BaseUrl":"http://insecure.invalid","Key":"private-key"}`, 200},
		{"reflected login", `{"RequestId":"r","BaseUrl":"https://scene.invalid","Key":"fixture-login"}`, 200},
		{"invalid expiry", `{"RequestId":"r","BaseUrl":"https://scene.invalid","Key":"private-key","ExpireTime":"tomorrow"}`, 200},
		{"malformed", `not-json private-key`, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Location", "/redirect")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer s.Close()
			c := operationClient(t, false, s.URL)
			mgr, err := c.BuildRuntimeManager(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			_, err = mgr.GenerateSceneKey(context.Background(), &manager.GenerateSceneKeyRequest{DesktopId: "desktop", RegionID: "cn-beijing"})
			var b *model.BusinessError
			if !errors.As(err, &b) || b.Outcome != "unknown" || b.Retryable || calls.Load() != 1 || strings.Contains(err.Error(), "private-key") || strings.Contains(err.Error(), "fixture-login") {
				t.Fatal("issuance failure lost unknown/no-retry/redaction", err, calls.Load())
			}
		})
	}
}

func TestSceneKeyExplicitRejectionRequiresOriginalReceipt(t *testing.T) {
	for _, tc := range []struct{ upstream, code string }{{"Service.NotSupport", "UNSUPPORTED"}, {"InvalidParameter", "BUSINESS_REJECTED"}, {"Forbidden", "BUSINESS_REJECTED"}} {
		t.Run(tc.upstream, func(t *testing.T) {
			var calls atomic.Int32
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.WriteHeader(400)
				_ = json.NewEncoder(w).Encode(map[string]string{"RequestId": "original-receipt", "Code": tc.upstream, "Message": "private-key fixture-login"})
			}))
			defer s.Close()
			c := operationClient(t, false, s.URL)
			mgr, err := c.BuildRuntimeManager(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			_, err = mgr.GenerateSceneKey(context.Background(), &manager.GenerateSceneKeyRequest{DesktopId: "desktop", RegionID: "cn-beijing"})
			var b *model.BusinessError
			if !errors.As(err, &b) || b.Code != tc.code || b.Outcome != "confirmed" || b.Retryable || calls.Load() != 1 || strings.Contains(err.Error(), "private-key") {
				t.Fatal(err, calls.Load())
			}
		})
	}
}

func TestSceneKeyInvalidClosedCancelledAndAdministratorDoNotDispatch(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); _, _ = w.Write([]byte(`{}`)) }))
	defer s.Close()
	c := operationClient(t, false, s.URL)
	mgr, err := c.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	valid := &manager.GenerateSceneKeyRequest{DesktopId: "desktop", RegionID: "cn-beijing"}
	for _, req := range []*manager.GenerateSceneKeyRequest{nil, {}, {DesktopId: "desktop"}, {DesktopId: "desktop", RegionID: "invalid/region"}, {DesktopId: "desktop", RegionID: "cn-beijing", Scene: "bad\nscene"}} {
		if _, err := mgr.GenerateSceneKey(context.Background(), req); err == nil {
			t.Fatal("invalid input accepted")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := mgr.GenerateSceneKey(ctx, valid); err == nil {
		t.Fatal("cancelled issuance accepted")
	}
	admin := operationClient(t, true, s.URL)
	adminMgr, err := admin.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := adminMgr.GenerateSceneKey(context.Background(), valid); err == nil {
		t.Fatal("administrator issuance accepted")
	}
	_ = c.Close()
	if _, err := mgr.GenerateSceneKey(context.Background(), valid); err == nil {
		t.Fatal("closed client issuance accepted")
	}
	if calls.Load() != 0 {
		t.Fatal("pre-dispatch rejection reached the network", calls.Load())
	}
}
