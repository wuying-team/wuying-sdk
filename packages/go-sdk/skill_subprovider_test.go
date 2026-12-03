package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/manager"
	"github.com/aliyun/wuying-sdk-go/model"
)

// All credentials and network endpoints in these public-Client wire tests are synthetic loopback fixtures.
func skillWireClient(t *testing.T, inspect func(url.Values)) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Error("invalid loopback form")
			return
		}
		inspect(r.Form)
		response := map[string]interface{}{"RequestId": "local-request"}
		switch r.Form.Get("Action") {
		case "ListInstalledSkills":
			response["InstalledSkills"] = []map[string]interface{}{{"SkillId": "local-skill", "SkillName": "local-name", "Version": "1", "UserEnabled": true, "AdminEnabled": true}}
		case "ListAgentAuthedSkills":
			response["Skills"] = []map[string]interface{}{{"SkillId": "local-skill", "SkillName": "local-name", "Version": "1", "IdentityResourceId": "ecd-local", "UserEnabled": true, "AdminEnabled": true}}
			response["TotalCount"] = 1
		case "SetSkillEnabled":
			response["Data"] = map[string]interface{}{"TaskIds": []string{"local-task"}}
		case "EntInstallSkills", "EntUninstallSkills":
			response["OperationTasks"] = []map[string]string{{"SkillId": "local-skill", "TaskId": "local-task"}}
		case "BatchGetOperationTask":
			response["OperationTasks"] = []map[string]string{{"TaskId": "local-task", "SkillId": "local-skill", "OperationStatus": "SUCCESS"}}
		default:
			t.Errorf("unexpected loopback action %q", r.Form.Get("Action"))
		}
		_ = json.NewEncoder(w).Encode(response)
	}))
	t.Cleanup(server.Close)
	client, err := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user"}, &config.UserConfig{AppStreamEndpoint: server.URL, SalesEndpoint: server.URL, SkillMgmtEndpoint: server.URL, Logger: config.DiscardLogger, DataPath: filepath.Join(t.TempDir(), "sdk.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func callSkillWire(t *testing.T, client *Client, operation string, provider *string) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	skills, err := client.BuildSkillManager(ctx)
	if err != nil {
		return err
	}
	values := map[string]interface{}{"runtime_id": "ecd-local"}
	if provider != nil {
		values["sub_agent_provider"] = *provider
	}
	values["agent_provider"] = "AgenticComputer"
	values["agent_platform"] = "ENTERPRISE_AGENTIC_COMPUTER"
	values["skill_names"] = []string{"local-name"}
	values["enabled"] = false
	values["skill_ids"] = []string{"local-skill"}
	values["skill_infos"] = []map[string]string{{"skill_id": "local-skill", "skill_name": "local-name"}}
	raw, _ := json.Marshal(values)
	switch operation {
	case "ListInstalledSkills":
		var req manager.ListInstalledSkillsRequest
		_ = json.Unmarshal(raw, &req)
		page, e := skills.ListInstalledSkills(ctx, &req)
		if e == nil && len(page.Items) != 1 {
			return fmt.Errorf("installed fixture missing")
		}
		return e
	case "ListAgentAuthedSkills":
		var req manager.ListAgentAuthedSkillsRequest
		_ = json.Unmarshal(raw, &req)
		page, e := skills.ListAgentAuthedSkills(ctx, &req)
		if e == nil && len(page.Items) != 1 {
			return fmt.Errorf("authorized fixture missing")
		}
		return e
	case "SetSkillEnabled":
		var req manager.SetSkillEnabledRequest
		_ = json.Unmarshal(raw, &req)
		tasks, e := skills.SetSkillEnabled(ctx, &req)
		if e == nil && (len(tasks) != 1 || tasks[0].OperationStatus != "SUCCESS") {
			return fmt.Errorf("original task completion missing")
		}
		return e
	case "EntInstallSkills":
		var req manager.EntInstallSkillsRequest
		_ = json.Unmarshal(raw, &req)
		tasks, e := skills.EntInstallSkills(ctx, &req)
		if e == nil && (len(tasks) != 1 || tasks[0].OperationStatus != "SUCCESS") {
			return fmt.Errorf("original task completion missing")
		}
		return e
	case "EntUninstallSkills":
		var req manager.EntUninstallSkillsRequest
		_ = json.Unmarshal(raw, &req)
		tasks, e := skills.EntUninstallSkills(ctx, &req)
		if e == nil && (len(tasks) != 1 || tasks[0].OperationStatus != "SUCCESS") {
			return fmt.Errorf("original task completion missing")
		}
		return e
	}
	panic("unreviewed test operation")
}

func TestSkillSubAgentProviderPublicWireAndOmittedCompatibility(t *testing.T) {
	for _, operation := range []string{"ListInstalledSkills", "ListAgentAuthedSkills", "SetSkillEnabled", "EntInstallSkills", "EntUninstallSkills"} {
		for _, provider := range []string{"<omitted>", "MindAgent", "OpenClaw"} {
			t.Run(operation+"/"+provider, func(t *testing.T) {
				var mu sync.Mutex
				var original []url.Values
				client := skillWireClient(t, func(form url.Values) { mu.Lock(); defer mu.Unlock(); original = append(original, form) })
				var selected *string
				if provider != "<omitted>" {
					selected = &provider
				}
				if err := callSkillWire(t, client, operation, selected); err != nil {
					t.Fatal(err)
				}
				mu.Lock()
				defer mu.Unlock()
				writes, polls := 0, 0
				for _, form := range original {
					if form.Get("Action") == "BatchGetOperationTask" {
						polls++
						continue
					}
					writes++
					if form.Get("Action") != operation {
						t.Fatal("original method changed")
					}
					if selected == nil {
						if form.Has("SubAgentProvider") {
							t.Error("omitted provider must remain absent")
						}
					} else if form.Get("SubAgentProvider") != provider {
						t.Error("explicit provider omitted or changed")
					}
					target := "DesktopId"
					if operation == "ListAgentAuthedSkills" || strings.HasPrefix(operation, "Ent") {
						target = "IdentityId"
						if form.Get("AgentProvider") != "AgenticComputer" || form.Get("AgentPlatform") != "ENTERPRISE_AGENTIC_COMPUTER" {
							t.Error("original provider/platform lost")
						}
					}
					if form.Get(target) != "ecd-local" {
						t.Error("original owner target changed")
					}
					if form.Get("Version") != "2025-07-30" {
						t.Error("API version changed")
					}
				}
				if writes != 1 {
					t.Fatalf("business call count %d", writes)
				}
				if operation == "SetSkillEnabled" || strings.HasPrefix(operation, "Ent") {
					if polls < 1 {
						t.Error("existing task-poller owner not exercised")
					}
				}
			})
		}
	}
}

func TestSkillSubAgentProviderInvalidInputNeverTouchesWire(t *testing.T) {
	for _, operation := range []string{"ListInstalledSkills", "ListAgentAuthedSkills", "SetSkillEnabled", "EntInstallSkills", "EntUninstallSkills"} {
		for _, provider := range []string{"", " MindAgent", "MindAgent ", "Mind_Agent", "x1", "x/y", strings.Repeat("a", 65)} {
			t.Run(operation+"/"+fmt.Sprint(len(provider))+provider, func(t *testing.T) {
				var count atomic.Int32
				client := skillWireClient(t, func(url.Values) { count.Add(1) })
				err := callSkillWire(t, client, operation, &provider)
				var business *model.BusinessError
				if !errors.As(err, &business) || business.Code != "INVALID_ARGUMENT" || business.Outcome != "not_started" {
					t.Error("invalid provider must be INVALID_ARGUMENT/not_started")
				}
				if count.Load() != 0 {
					t.Errorf("invalid request dispatched %d calls", count.Load())
				}
			})
		}
	}
}
