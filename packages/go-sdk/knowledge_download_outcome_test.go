package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/model"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func knowledgeOutcomeClient(t *testing.T, endpoint string) *Client {
	t.Helper()
	c, e := NewClient(ClientOptions{LoginToken: "SYNTHETIC_LOGIN_SECRET", SessionID: "SYNTHETIC_SESSION_SECRET", EndUserID: "synthetic-user"}, &config.UserConfig{DataPath: filepath.Join(t.TempDir(), "sdk.db"), AppStreamEndpoint: endpoint, SkillMgmtEndpoint: endpoint, ClientID: "go-user", MaxRetries: 5, Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}
func knowledgeRequest() model.DownloadKnowledgeFilesRequest {
	return model.DownloadKnowledgeFilesRequest{KnowledgeSpaceID: "original-space", UUID: "original-call-uuid", Files: []model.DownloadFileRef{{FileID: "original-file", FileName: "original.txt"}}}
}
func TestPublicKnowledgeDownloadOutcomeAndAcceptedTasks(t *testing.T) {
	for _, kind := range []string{"init503", "init503-request-secret", "init400", "init-internal400", "init-json", "init-null", "init-task-type", "init-task-secret", "init-dropped", "start400", "start503", "start-json", "start-missing-result", "start-invalid-url", "start-dropped", "second-init400", "timeout-init", "timeout-start", "success"} {
		t.Run(kind, func(t *testing.T) {
			var calls atomic.Int32
			var mu sync.Mutex
			var uuids []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n := calls.Add(1)
				_ = r.ParseForm()
				action := r.Form.Get("Action")
				mu.Lock()
				uuids = append(uuids, r.Form.Get("Uuid"))
				mu.Unlock()
				if r.Form.Get("ClientId") != "go-user" || r.Form.Get("KnowledgeSpaceId") != "original-space" {
					t.Error("original owner/request changed")
				}
				init := action == "AnonymousInitKnowledgeFileDownloadTasks"
				if init && kind == "init503-request-secret" {
					w.WriteHeader(503)
					io.WriteString(w, `{"Code":"ServiceUnavailable","RequestId":"SYNTHETIC_LOGIN_SECRET"}`)
					return
				}
				if init && kind == "init-dropped" || !init && kind == "start-dropped" {
					conn, _, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					_ = conn.Close()
					return
				}
				if (kind == "timeout-init" && init) || (kind == "timeout-start" && !init) {
					<-r.Context().Done()
					return
				}
				if (init && kind == "init503") || (!init && kind == "start503") {
					w.WriteHeader(503)
					io.WriteString(w, `{"Code":"ServiceUnavailable","RequestId":"original-503","Message":"PRIVATE_UPSTREAM_BODY"}`)
					return
				}
				if (init && (kind == "init400" || kind == "init-internal400")) || (!init && kind == "start400") || (kind == "second-init400" && n == 3) {
					code := "InvalidParameter"
					if kind == "init-internal400" {
						code = "InternalError"
					}
					w.WriteHeader(400)
					fmt.Fprintf(w, `{"Code":%q,"RequestId":"original-400","Message":"PRIVATE_UPSTREAM_BODY"}`, code)
					return
				}
				if (init && kind == "init-json") || (!init && kind == "start-json") {
					io.WriteString(w, "PRIVATE_INVALID_JSON")
					return
				}
				if init && kind == "init-null" {
					io.WriteString(w, "null")
					return
				}
				if init && kind == "init-task-type" {
					io.WriteString(w, `{"Tasks":["PRIVATE_INVALID_TASK"]}`)
					return
				}
				if init && kind == "init-task-secret" {
					io.WriteString(w, `{"Tasks":[{"TaskId":"SYNTHETIC_LOGIN_SECRET"}]}`)
					return
				}
				if init {
					io.WriteString(w, `{"RequestId":"original-init","Tasks":[{"TaskId":"original-task"}]}`)
					return
				}
				if kind == "start-missing-result" {
					io.WriteString(w, `{"TaskResults":[]}`)
					return
				}
				if kind == "start-invalid-url" {
					io.WriteString(w, `{"TaskResults":[{"TaskId":"original-task","Url":"https://user:PRIVATE_URL_SECRET@synthetic.invalid/"}]}`)
					return
				}
				io.WriteString(w, `{"RequestId":"original-start","TaskResults":[{"TaskId":"original-task","Url":"https://synthetic.invalid/file?Signature=PRIVATE_URL_SECRET"}]}`)
			}))
			defer server.Close()
			u, _ := url.Parse(server.URL)
			guard := endpointGuard(t, u.Host)
			c := knowledgeOutcomeClient(t, server.URL)
			manager, e := c.BuildAgentManager(context.Background())
			if e != nil {
				t.Fatal(e)
			}
			req := knowledgeRequest()
			if kind == "second-init400" {
				req.Files = append(req.Files, model.DownloadFileRef{FileID: "second-file"})
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			if strings.HasPrefix(kind, "timeout-") {
				cancel()
				ctx, cancel = context.WithTimeout(context.Background(), 100*time.Millisecond)
			}
			defer cancel()
			results, e := manager.DownloadKnowledgeFiles(ctx, req)
			if kind == "success" {
				if e != nil || len(results) != 1 || results[0].TaskID != "original-task" || calls.Load() != 2 {
					t.Fatal("original successful compound result changed", e)
				}
				return
			}
			var b *model.BusinessError
			if !errors.As(e, &b) {
				t.Fatalf("missing stable business error: %T", e)
			}
			want := "unknown"
			if kind == "init400" {
				want = "confirmed"
			}
			if b.Outcome != want {
				t.Fatalf("%s outcome=%s want=%s", kind, b.Outcome, want)
			}
			if strings.HasPrefix(kind, "start") || kind == "timeout-start" || kind == "second-init400" {
				var pending interface{ AcceptedTaskIDs() []string }
				if !errors.As(e, &pending) || len(pending.AcceptedTaskIDs()) != 1 || pending.AcceptedTaskIDs()[0] != "original-task" {
					t.Fatal("original accepted task lost")
				}
			}
			serialized, _ := json.Marshal(e)
			for _, secret := range []string{"PRIVATE_UPSTREAM_BODY", "PRIVATE_INVALID_JSON", "PRIVATE_URL_SECRET", "SYNTHETIC_LOGIN_SECRET", "SYNTHETIC_SESSION_SECRET"} {
				if strings.Contains(e.Error(), secret) || strings.Contains(string(serialized), secret) {
					t.Fatal("private error content leaked")
				}
			}
			max := int32(1)
			if strings.HasPrefix(kind, "start") || kind == "timeout-start" {
				max = 2
			}
			if kind == "second-init400" {
				max = 3
			}
			if calls.Load() != max || guard.blocked.Load() != 0 {
				t.Fatalf("unexpected retries/route: calls=%d max=%d", calls.Load(), max)
			}
			mu.Lock()
			ids := append([]string(nil), uuids...)
			mu.Unlock()
			for i, id := range ids {
				expected := "original-call-uuid-0"
				if i == 2 {
					expected = "original-call-uuid-1"
				}
				if id != expected {
					t.Fatal("original UUID changed across composite", id)
				}
			}
		})
	}
}
func TestPublicKnowledgeDownloadPreDispatchRemainsNotStarted(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer s.Close()
	c := knowledgeOutcomeClient(t, s.URL)
	m, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, e = m.DownloadKnowledgeFiles(ctx, knowledgeRequest())
	var b *model.BusinessError
	if !errors.As(e, &b) || b.Outcome != "not_started" || calls.Load() != 0 {
		t.Fatal("predispatch cancellation changed", e)
	}
}

type knowledgeCloseBody struct {
	io.ReadCloser
	closeClient func()
	once        sync.Once
}

func (b *knowledgeCloseBody) Read(p []byte) (int, error) {
	n, e := b.ReadCloser.Read(p)
	if e == io.EOF {
		b.once.Do(b.closeClient)
	}
	return n, e
}

type knowledgeCloseTransport struct {
	base        http.RoundTripper
	closeClient func()
}

func (t knowledgeCloseTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	response, e := t.base.RoundTrip(r)
	if e == nil {
		response.Body = &knowledgeCloseBody{ReadCloser: response.Body, closeClient: t.closeClient}
	}
	return response, e
}
func TestPublicKnowledgeDownloadPostResponseCloseKeepsOriginalTask(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = r.ParseForm()
		if r.Form.Get("Action") != "AnonymousInitKnowledgeFileDownloadTasks" {
			t.Error("Start was dispatched after client close")
		}
		io.WriteString(w, `{"Tasks":[{"TaskId":"original-accepted-before-close"}]}`)
	}))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	g := endpointGuard(t, u.Host)
	c := knowledgeOutcomeClient(t, s.URL)
	manager, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	http.DefaultTransport = knowledgeCloseTransport{base: g, closeClient: func() { _ = c.Close() }}
	t.Cleanup(func() { http.DefaultTransport = g })
	_, e = manager.DownloadKnowledgeFiles(context.Background(), knowledgeRequest())
	var b *model.BusinessError
	var pending interface{ AcceptedTaskIDs() []string }
	if !errors.As(e, &b) || b.Outcome != "unknown" || !errors.As(e, &pending) || len(pending.AcceptedTaskIDs()) != 1 || pending.AcceptedTaskIDs()[0] != "original-accepted-before-close" {
		t.Fatal("post-response close lost original task/outcome", e)
	}
	if calls.Load() != 1 {
		t.Fatal("post-close write replay", calls.Load())
	}
}

func TestPublicKnowledgeReadFailureClassificationUnchanged(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = r.ParseForm()
		if r.Form.Get("Action") != "AnonymousListKnowledgeFiles" {
			t.Error("read action changed")
		}
		w.WriteHeader(503)
		io.WriteString(w, `{"Code":"ServiceUnavailable","Message":"PRIVATE_READ_BODY"}`)
	}))
	defer s.Close()
	c := knowledgeOutcomeClient(t, s.URL)
	a, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	_, e = a.ListKnowledgeFiles(context.Background(), model.ListKnowledgeFilesRequest{KnowledgeSpaceID: "original-space"}, model.ListOptions{Limit: 1})
	var b *model.BusinessError
	if !errors.As(e, &b) || b.Code != "BUSINESS_REJECTED" || b.Outcome != "not_started" || calls.Load() != 1 {
		t.Fatal("unrelated readonly classification changed", e)
	}
}

func TestPublicKnowledgeDownloadPreservesOpaqueTaskIdentity(t *testing.T) {
	task := "opaque:任务/segment?x=" + strings.Repeat("o", 300)
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = r.ParseForm()
		if r.Form.Get("Action") == "AnonymousInitKnowledgeFileDownloadTasks" {
			_ = json.NewEncoder(w).Encode(map[string]any{"Tasks": []any{map[string]any{"TaskId": task}}})
			return
		}
		if r.Form.Get("TaskIds.1") != task {
			t.Error("opaque original task ID changed")
		}
		w.WriteHeader(503)
		io.WriteString(w, `{"Code":"ServiceUnavailable"}`)
	}))
	defer s.Close()
	c := knowledgeOutcomeClient(t, s.URL)
	a, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	_, e = a.DownloadKnowledgeFiles(context.Background(), knowledgeRequest())
	var pending interface{ AcceptedTaskIDs() []string }
	var b *model.BusinessError
	if !errors.As(e, &b) || b.Outcome != "unknown" || !errors.As(e, &pending) || len(pending.AcceptedTaskIDs()) != 1 || pending.AcceptedTaskIDs()[0] != task || calls.Load() != 2 {
		t.Fatal("opaque original task receipt lost", e)
	}
}
