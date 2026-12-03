package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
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

func TestSkillMutationTaskGroup(t *testing.T) {
	for _, action := range []string{"install", "uninstall", "enabled"} {
		t.Run(action, func(t *testing.T) {
			for _, mode := range []string{"blank", "blank-with-skipped", "whitespace", "missing", "null-id", "null-row", "non-string", "object-id", "all-valid", "empty", "skipped", "missing-group", "null-group", "lowercase-invalid", "camel-valid", "conflicting-container", "conflicting-id", "duplicate-key", "unicode-invalid"} {
				t.Run(mode, func(t *testing.T) {
					var mu sync.Mutex
					writes, reads := 0, 0
					server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						_ = r.ParseForm()
						mu.Lock()
						defer mu.Unlock()
						api := r.Form.Get("Action")
						if api == "BatchGetOperationTask" {
							reads++
							tasks := []map[string]string{}
							for i := 1; ; i++ {
								key := fmt.Sprintf("TaskIds.%d", i)
								if _, ok := r.Form[key]; !ok {
									break
								}
								tasks = append(tasks, map[string]string{"TaskId": r.Form.Get(key), "OperationStatus": "SUCCESS"})
							}
							_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "original-read", "OperationTasks": tasks})
							return
						}
						if api == "GetOperationTask" {
							reads++
							t.Error("unexpected fallback read")
							return
						}
						expected := map[string]string{"install": "EntInstallSkills", "uninstall": "EntUninstallSkills", "enabled": "SetSkillEnabled"}[action]
						if api != expected {
							t.Error("unexpected API")
							return
						}
						writes++
						var bad any = ""
						switch mode {
						case "whitespace":
							bad = " \t"
						case "missing":
							bad = map[string]any{}
						case "null-id":
							bad = nil
						case "null-row":
							bad = nil
						case "non-string":
							bad = 17
						case "object-id":
							bad = map[string]string{"unexpected": "not-an-id"}
						}
						out := map[string]any{"RequestId": "original-write"}
						valid := mode == "all-valid"
						empty := mode == "empty" || mode == "skipped" || mode == "missing-group" || mode == "null-group"
						if action == "enabled" {
							ids := []any{"original-task-A", bad}
							if valid {
								ids = []any{"original-task-A", "original-task-B"}
							}
							if empty {
								ids = []any{}
							}
							data := map[string]any{"TaskIds": ids}
							if mode == "missing-group" {
								delete(data, "TaskIds")
							}
							if mode == "null-group" {
								data["TaskIds"] = nil
							}
							out["Data"] = data
						} else {
							row := any(map[string]any{"TaskId": bad, "SkillId": "skill-B"})
							if mode == "missing" {
								row = map[string]any{"SkillId": "skill-B"}
							}
							if mode == "null-row" {
								row = nil
							}
							tasks := []any{map[string]any{"TaskId": "original-task-A", "SkillId": "skill-A"}, row}
							if valid {
								tasks[1] = map[string]string{"TaskId": "original-task-B", "SkillId": "skill-B"}
							}
							if empty {
								tasks = []any{}
							}
							out["OperationTasks"] = tasks
							if mode == "skipped" || mode == "blank-with-skipped" {
								out["SkippedSkillIds"] = []string{"skill-B"}
							}
							if mode == "missing-group" {
								delete(out, "OperationTasks")
							}
							if mode == "null-group" {
								out["OperationTasks"] = nil
							}
						}

						aliases := map[string]string{}
						if action == "enabled" {
							aliases["lowercase-invalid"] = `{"data":{"taskIds":["original-task-A",""]}}`
							aliases["camel-valid"] = `{"data":{"taskIds":["original-task-A","original-task-B"]}}`
							aliases["conflicting-container"] = `{"Data":{"TaskIds":["original-task-A","original-task-B"]},"data":{"TaskIds":["original-task-A",""]}}`
							aliases["conflicting-id"] = `{"Data":{"TaskIds":["original-task-A","original-task-B"],"taskIds":["original-task-A",""]}}`
							aliases["duplicate-key"] = `{"Data":{"TaskIds":["original-task-A",null],"TaskIds":["original-task-A","original-task-B"]}}`
							aliases["unicode-invalid"] = `{"data":{"tas\u212Aids":["original-task-A",""]}}`
						} else {
							aliases["lowercase-invalid"] = `{"operationTasks":[{"taskId":"original-task-A"},{"taskId":""}]}`
							aliases["camel-valid"] = `{"operationTasks":[{"taskId":"original-task-A"},{"taskId":"original-task-B"}]}`
							aliases["conflicting-container"] = `{"OperationTasks":[{"TaskId":"original-task-A"},{"TaskId":"original-task-B"}],"operationTasks":[{"TaskId":"original-task-A"},{"TaskId":""}]}`
							aliases["conflicting-id"] = `{"OperationTasks":[{"TaskId":"original-task-A"},{"TaskId":"original-task-B","taskId":""}]}`
							aliases["duplicate-key"] = `{"OperationTasks":[{"TaskId":"original-task-A"},{"TaskId":null,"TaskId":"original-task-B"}]}`
							aliases["unicode-invalid"] = `{"operationta\u017Fks":[{"taskId":"original-task-A"},{"taskId":""}]}`
						}
						if raw, ok := aliases[mode]; ok {
							_, _ = w.Write([]byte(raw))
							return
						}
						_ = json.NewEncoder(w).Encode(out)
					}))
					defer server.Close()
					c, e := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user", LoginRegionID: "cn-hangzhou"}, &config.UserConfig{SkillMgmtEndpoint: server.URL, AppStreamEndpoint: server.URL, SalesEndpoint: server.URL, Logger: config.DiscardLogger, MaxRetries: 3, DataPath: filepath.Join(t.TempDir(), "sdk.db")})
					if e != nil {
						t.Fatal(e)
					}
					defer c.Close()
					ctx, cancel := context.WithTimeout(context.Background(), 3500*time.Millisecond)
					defer cancel()
					m, e := c.BuildSkillManager(ctx)
					if e != nil {
						t.Fatal(e)
					}
					var tasks []*model.OperationTask
					switch action {
					case "install":
						tasks, e = m.EntInstallSkills(ctx, &manager.EntInstallSkillsRequest{RuntimeId: "original-owned-cloud", SkillIDs: []string{"skill-A", "skill-B"}})
					case "uninstall":
						tasks, e = m.EntUninstallSkills(ctx, &manager.EntUninstallSkillsRequest{RuntimeId: "original-owned-cloud", SkillInfos: []model.UninstallSkillInfo{{SkillID: "skill-A"}, {SkillID: "skill-B"}}})
					case "enabled":
						tasks, e = m.SetSkillEnabled(ctx, &manager.SetSkillEnabledRequest{RuntimeId: "original-owned-cloud", SkillNames: []string{"skill-A", "skill-B"}, Enabled: false})
					}
					mu.Lock()
					defer mu.Unlock()
					if writes != 1 {
						t.Fatalf("original mutation replayed: %d", writes)
					}
					if mode == "all-valid" || mode == "camel-valid" {
						if e != nil || len(tasks) != 2 || reads != 1 {
							t.Fatalf("valid original group changed: err=%T tasks=%d reads=%d", e, len(tasks), reads)
						}
						return
					}
					if mode == "empty" || mode == "skipped" || mode == "missing-group" || mode == "null-group" {
						if e != nil || len(tasks) != 0 || reads != 0 {
							t.Fatalf("genuine no-op behavior changed: err=%T tasks=%d reads=%d", e, len(tasks), reads)
						}
						return
					}
					var business *model.BusinessError
					if !errors.As(e, &business) || business.Code != "PROTOCOL_ERROR" || business.Outcome != "unknown" || business.Retryable {
						t.Fatalf("malformed original group must be PROTOCOL_ERROR/unknown, got %T: %v", e, e)
					}
					if len(tasks) != 0 || reads != 0 {
						t.Fatalf("malformed group polled or returned a valid subset: tasks=%d reads=%d", len(tasks), reads)
					}
					var accepted interface{ AcceptedTaskIDs() []string }
					if errors.As(e, &accepted) && len(accepted.AcceptedTaskIDs()) > 0 {
						t.Fatal("malformed group exposed a valid subset as complete accepted IDs")
					}
				})
			}
		})
	}
}

func TestSkillMalformedGroupPreservesPreDispatchValidation(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		t.Error("pre-dispatch invalid input reached network")
	}))
	defer server.Close()
	c, e := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user", LoginRegionID: "cn-hangzhou"}, &config.UserConfig{SkillMgmtEndpoint: server.URL, AppStreamEndpoint: server.URL, SalesEndpoint: server.URL, Logger: config.DiscardLogger, DataPath: filepath.Join(t.TempDir(), "sdk.db")})
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	m, e := c.BuildSkillManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	for _, op := range []func() error{func() error { _, err := m.EntInstallSkills(context.Background(), nil); return err }, func() error { _, err := m.EntUninstallSkills(context.Background(), nil); return err }, func() error { _, err := m.SetSkillEnabled(context.Background(), nil); return err }} {
		var b *model.BusinessError
		if err := op(); !errors.As(err, &b) || b.Code != "INVALID_ARGUMENT" || b.Outcome != "not_started" {
			t.Fatalf("pre-dispatch classification changed: %v", err)
		}
	}
	if calls != 0 {
		t.Fatal("invalid input dispatched")
	}
}
