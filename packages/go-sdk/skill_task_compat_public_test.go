package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/manager"
	"github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestSkillInstallPublicAcceptedThenTaskReadCompatibility(t *testing.T) {
	for _, mode := range []string{"missing-ids", "read-forbidden", "install-forbidden"} {
		t.Run(mode, func(t *testing.T) {
			var mu sync.Mutex
			writes, batches, singles := 0, 0, 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				if r.Form.Get("LoginRegionId") != "cn-hangzhou" || r.Form.Get("LoginToken") != "synthetic-login" || r.Form.Get("SessionId") != "synthetic-session" {
					t.Error("original credential region lost")
				}
				mu.Lock()
				defer mu.Unlock()
				switch r.Form.Get("Action") {
				case "EntInstallSkills":
					writes++
					if mode == "install-forbidden" {
						w.WriteHeader(403)
						_, _ = w.Write([]byte(`{"Code":"Forbidden","RequestId":"original-install-rejected"}`))
						return
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "original-install-accepted", "OperationTasks": []map[string]string{{"TaskId": "original-task-A", "SkillId": "skill-A"}, {"TaskId": "original-task-B", "SkillId": "skill-B"}}})
				case "BatchGetOperationTask":
					batches++
					w.WriteHeader(400)
					code := "Missing.TaskIds"
					if mode == "read-forbidden" {
						code = "Forbidden"
					}
					_ = json.NewEncoder(w).Encode(map[string]string{"Code": code, "RequestId": "original-read-failed"})
				case "GetOperationTask":
					singles++
					id := r.Form.Get("TaskId")
					if id != "original-task-A" && id != "original-task-B" {
						t.Error("foreign task lookup")
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "original-single-read", "OperationTask": map[string]string{"TaskId": id, "OperationStatus": "SUCCESS"}})
				default:
					t.Error("unexpected mutation/endpoint")
				}
			}))
			defer server.Close()
			c, e := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user", LoginRegionID: "cn-hangzhou"}, &config.UserConfig{SkillMgmtEndpoint: server.URL, AppStreamEndpoint: server.URL, SalesEndpoint: server.URL, Logger: config.DiscardLogger, DataPath: filepath.Join(t.TempDir(), "sdk.db")})
			if e != nil {
				t.Fatal(e)
			}
			defer c.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
			defer cancel()
			m, e := c.BuildSkillManager(ctx)
			if e != nil {
				t.Fatal(e)
			}
			tasks, e := m.EntInstallSkills(ctx, &manager.EntInstallSkillsRequest{RuntimeId: "original-owned-cloud", SkillIDs: []string{"skill-A", "skill-B"}, AgentProvider: "AgenticComputer", AgentPlatform: "ENTERPRISE_AGENTIC_COMPUTER"})
			mu.Lock()
			defer mu.Unlock()
			if writes != 1 {
				t.Fatal("originating install was replayed")
			}
			if mode == "missing-ids" {
				if e != nil || len(tasks) != 2 || batches != 1 || singles != 2 {
					t.Fatal("public accepted install did not finish through exact read compatibility")
				}
				ids := map[string]bool{}
				for _, task := range tasks {
					ids[task.TaskId] = true
					if task.OperationStatus != "SUCCESS" {
						t.Fatal("not a real terminal task")
					}
				}
				if !ids["original-task-A"] || !ids["original-task-B"] {
					t.Fatal("original task identity lost")
				}
				return
			}
			var pending *model.OperationTaskWaitError
			if mode == "read-forbidden" {
				var readFailure *model.APIError
				if !errors.As(e, &readFailure) || readFailure.Code != "Forbidden" || readFailure.StatusCode != 400 || readFailure.RequestID != "original-read-failed" || readFailure.Action != "BatchGetOperationTask" {
					t.Fatal("original read phase/error coordinates lost")
				}
				var b *model.BusinessError
				if !errors.As(e, &pending) || !errors.As(e, &b) || b.Outcome != "unknown" || len(pending.AcceptedTaskIDs()) != 2 || singles != 0 || batches == 0 {
					t.Fatal("postaccepted read failure lied about install acceptance or lost IDs")
				}
				return
			}
			if e == nil || errors.As(e, &pending) || batches != 0 || singles != 0 {
				t.Fatal("write-before-acceptance failure was reclassified or polled")
			}
		})
	}
}
