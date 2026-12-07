package business

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/config"
	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestDirectoryAndRuntimeDataUseLoginWithoutOldIM(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.PostForm.Get("LoginToken") != "fixture-login" || r.PostForm.Get("SessionId") != "fixture-session" {
			t.Error("missing auth tuple")
		}
		switch r.Form.Get("Action") {
		case "ListAgentInstances":
			io.WriteString(w, `{"Data":[{"RuntimeId":"runtime","AliUid":"100","AgentImId":"machine","AgentInstanceName":"test"}],"TotalCount":1}`)
		case "GetRuntimeData":
			if r.URL.Query().Get("DataType") == "agent.list" {
				io.WriteString(w, `{"Data":{"RuntimeId":"runtime","DataType":"agent.list","SchemaVersion":"1","DataVersion":"1","Payload":"{\"schemaVersion\":\"1\",\"dataType\":\"agent.list\",\"agents\":[]}"}}`)
				return
			}

			if r.URL.Query().Get("RuntimeId") != "runtime" || r.PostForm.Get("RuntimeId") != "" || r.URL.Query().Get("LoginToken") != "" {
				t.Error("query/body contract violated")
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"Data": map[string]any{"RuntimeId": "runtime", "DataType": "agent.models", "SchemaVersion": "1", "DataVersion": "9007199254740993", "Payload": `{"schemaVersion":"1","dataType":"agent.models","models":[{"agentId":"agent","modelId":"x/model","provider":"provider","enabled":true}]}`}})
		default:
			t.Error("unexpected network action", r.Form.Get("Action"))
			http.Error(w, "unexpected", 500)
		}
	}))
	defer server.Close()
	cfg, e := config.MergeToInternal(&config.UserConfig{AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	cred := auth.NewAuthCodeCredential("")
	cred.SeedLogin("fixture-session", "user", "fixture-login", time.Now().Add(time.Hour))
	s := NewService(NewAuthentication(cred, cfg), testDB(t), slog.New(slog.NewTextHandler(io.Discard, nil)))
	defer s.cancel()
	// Isolate POP login/catalog assertions from the independent background presence reader.
	s.presenceStarted = true
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		if method != "gateway.listAgents" {
			t.Fatal(method)
		}
		return []any{}, nil
	}
	s.targets["runtime"] = &Target{RuntimeID: "runtime", Machine: "machine", Tenant: "100", Installation: "i", Session: "s"}
	runtimes, e := s.Runtimes(context.Background())
	if e != nil || len(runtimes.Data) != 1 {
		t.Fatal(runtimes, e)
	}
	if s.client != nil {
		t.Fatal("directory query initialized IM")
	}
	models, e := s.Models(context.Background(), m.AgentRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, AgentID: "agent"})
	if e != nil || len(models.Data) != 1 || models.Data[0].ModelID != "provider/x/model" || models.Data[0].Revision != "9007199254740993" {
		t.Fatal(models, e)
	}
	if _, e = s.Runtime(context.Background(), "not-authorized"); e == nil {
		t.Fatal("unknown Runtime admitted")
	}
}
func TestContextCloseCancelsInFlightRead(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		close(started)
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer server.Close()
	defer close(release)
	cfg, _ := config.MergeToInternal(&config.UserConfig{AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
	cred := auth.NewAuthCodeCredential("")
	cred.SeedLogin("s", "u", "t", time.Now().Add(time.Hour))
	s := NewService(NewAuthentication(cred, cfg), testDB(t), config.DiscardLogger)
	done := make(chan error, 1)
	go func() { _, e := s.Runtimes(context.Background()); done <- e }()
	<-started
	s.cancel()
	select {
	case e := <-done:
		if e == nil {
			t.Fatal("cancelled request succeeded")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("lifetime did not cancel HTTP")
	}
}

func TestDirectoryLoginFailureRetainsSafeCorrelation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		io.WriteString(w, `{"Code":"NOT_LOGIN","Message":"fixture-login secret","RequestId":"directory-request"}`)
	}))
	defer server.Close()
	cfg, _ := config.MergeToInternal(&config.UserConfig{AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
	cred := auth.NewAuthCodeCredential("")
	cred.SeedLogin("session", "user", "token", time.Now().Add(time.Hour))
	s := NewService(NewAuthentication(cred, cfg), testDB(t), config.DiscardLogger)
	defer s.Close()
	_, e := s.Runtimes(context.Background())
	var failure *m.BusinessError
	if !errors.As(e, &failure) || failure.Code != "UNAUTHENTICATED" || failure.TraceID != "directory-request" {
		t.Fatal(e)
	}
	if strings.Contains(e.Error(), "secret") {
		t.Fatal("cloud body leaked")
	}
}
func TestIMCredentialReadUsesSharedRegionAndClassifiesFailures(t *testing.T) {
	for _, stage := range []string{"credential", "gateway"} {
		t.Run(stage, func(t *testing.T) {
			var rejected atomic.Bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				if r.Form.Get("LoginRegionId") != "cn-beijing" || r.Form.Get("Action") != "ConsumerUserGetExtToken" || r.Form.Get("Version") != "2021-02-20" {
					t.Error("IM login transport differs from Node")
				}
				w.Header().Set("Content-Type", "application/json")
				if rejected.Load() {
					w.WriteHeader(400)
					io.WriteString(w, `{"Code":"NOT_LOGIN","RequestId":"login-request","Message":"secret"}`)
					return
				}
				io.WriteString(w, `{"TokenInfo":{"Token":"im-token","ImUserId":"human","ImWssEndpoint":"wss://im.example.invalid"}}`)
			}))
			defer server.Close()
			cfg, _ := config.MergeToInternal(&config.UserConfig{AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
			cred := auth.NewAuthCodeCredential("")
			cred.SeedLogin("session", "user", "token", time.Now().Add(time.Hour))
			cred.SetLoginRegionID("cn-beijing")
			a := NewAuthentication(cred, cfg)
			call := func() error {
				if stage == "gateway" {
					_, _, e := a.gateway(context.Background())
					return e
				}
				_, e := a.GetCredential(context.Background())
				return e
			}
			if e := call(); e != nil {
				t.Fatal(e)
			}
			rejected.Store(true)
			e := call()
			var b *m.BusinessError
			if !errors.As(e, &b) || b.Code != "UNAUTHENTICATED" || b.TraceID != "login-request" {
				t.Fatal(e)
			}
		})
	}
}

func TestActualReadHTTPFailureMatrix(t *testing.T) {
	cases := []struct {
		name       string
		status     int
		body, code string
		retry      bool
	}{
		{"not-login", 400, `{"Code":"NOT_LOGIN","RequestId":"read-request","Message":"credential-secret"}`, "UNAUTHENTICATED", false},
		{"unauthenticated", 401, `{"Code":"Denied","RequestId":"read-request"}`, "UNAUTHENTICATED", false},
		{"forbidden", 403, `{"Code":"Denied","RequestId":"read-request"}`, "FORBIDDEN", false},
		{"bad-request", 400, `{"Code":"InvalidParameter","RequestId":"read-request"}`, "BUSINESS_REJECTED", false},
		{"rate", 429, `{"Code":"Throttled","RequestId":"read-request"}`, "SYNC_NOT_READY", true},
		{"server", 503, `{"Code":"Unavailable","RequestId":"read-request"}`, "SYNC_NOT_READY", true},
		{"gateway-timeout", 504, `{"RequestId":"read-request"}`, "TIMEOUT", true},
		{"logical-not-login", 200, `{"Code":"NOT_LOGIN","RequestId":"read-request","Message":"credential-secret"}`, "UNAUTHENTICATED", false},
		{"false-success", 200, `{"Success":false,"Code":"BadRequest","RequestId":"read-request"}`, "BUSINESS_REJECTED", false},
		{"invalid-json", 200, `{"secret":`, "PROTOCOL_ERROR", false},
		{"invalid-ticket", 200, `{"TokenInfo":42}`, "PROTOCOL_ERROR", false},
		{"oversize", 200, `{"value":"` + strings.Repeat("x", 8*1024*1024) + `"}`, "PROTOCOL_ERROR", false},
	}
	for _, stage := range []string{"runtime", "credential", "gateway"} {
		for _, tc := range cases {
			if stage == "runtime" && tc.name == "invalid-ticket" {
				continue
			}
			t.Run(stage+"/"+tc.name, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					_ = r.ParseForm()
					if r.PostForm.Get("LoginToken") != "fixture" || r.URL.Query().Get("LoginToken") != "" {
						t.Error("credential boundary violated")
					}
					if stage == "runtime" && r.URL.Query().Get("Action") != "GetRuntimeData" {
						t.Error("RuntimeData transport not exercised")
					}
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.status)
					io.WriteString(w, tc.body)
				}))
				defer server.Close()
				cfg, _ := config.MergeToInternal(&config.UserConfig{AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
				cred := auth.NewAuthCodeCredential("")
				cred.SeedLogin("session", "user", "fixture", time.Now().Add(time.Hour))
				a := NewAuthentication(cred, cfg)
				var e error
				switch stage {
				case "runtime":
					_, e = a.call(context.Background(), "GetRuntimeData", map[string]string{"RuntimeId": "runtime", "DataType": "agent.list", "MaxSchemaVersion": "1"})
				case "credential":
					_, e = a.GetCredential(context.Background())
				case "gateway":
					_, _, e = a.gateway(context.Background())
				}
				var b *m.BusinessError
				if !errors.As(e, &b) || b.Code != tc.code || b.Retryable != tc.retry || b.Outcome != "not_started" {
					t.Fatal(e)
				}
				if tc.code != "PROTOCOL_ERROR" && b.TraceID != "read-request" {
					t.Fatal("HTTP correlation lost", e)
				}
				if strings.Contains(e.Error(), "secret") {
					t.Fatal("raw cloud response leaked")
				}
			})
		}
	}
}
func TestActualReadHTTPCancellationAndDeadline(t *testing.T) {
	for _, stage := range []string{"runtime", "credential", "gateway"} {
		for _, deadline := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/deadline=%t", stage, deadline), func(t *testing.T) {
				started := make(chan struct{})
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					io.Copy(io.Discard, r.Body)
					close(started)
					<-r.Context().Done()
				}))
				defer server.Close()
				cfg, _ := config.MergeToInternal(&config.UserConfig{AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
				cred := auth.NewAuthCodeCredential("")
				cred.SeedLogin("session", "user", "fixture", time.Now().Add(time.Hour))
				a := NewAuthentication(cred, cfg)
				ctx, cancel := context.WithCancel(context.Background())
				if deadline {
					cancel()
					ctx, cancel = context.WithTimeout(context.Background(), 250*time.Millisecond)
				}
				defer cancel()
				done := make(chan error, 1)
				go func() {
					var e error
					switch stage {
					case "runtime":
						_, e = a.call(ctx, "GetRuntimeData", map[string]string{"RuntimeId": "runtime", "DataType": "agent.list", "MaxSchemaVersion": "1"})
					case "credential":
						_, e = a.GetCredential(ctx)
					case "gateway":
						_, _, e = a.gateway(ctx)
					}
					done <- e
				}()
				select {
				case <-started:
				case <-time.After(time.Second):
					t.Fatal("HTTP call did not start")
				}
				if !deadline {
					cancel()
				}
				var e error
				select {
				case e = <-done:
				case <-time.After(2 * time.Second):
					t.Fatal("read cancellation not released")
				}
				expected := "CANCELLED"
				if deadline {
					expected = "TIMEOUT"
				}
				var b *m.BusinessError
				if !errors.As(e, &b) || b.Code != expected {
					t.Fatal(e)
				}
			})
		}
	}
}
