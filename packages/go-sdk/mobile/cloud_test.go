package mobile

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/manager"
	m "github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCloudWireDTOs(t *testing.T) {
	var request *manager.EntUninstallSkillsRequest
	if e := decodeCloudRequest([]byte(`{"runtimeId":"desktop","skillInfos":[{"skillId":"s","skillName":"x"}],"agentProvider":"p","agentPlatform":"platform"}`), &request); e != nil || request.RuntimeId != "desktop" || request.SkillInfos[0].SkillID != "s" || request.AgentProvider != "p" {
		t.Fatal(request, e)
	}
	for _, input := range []string{`{"runtime_id":"x"}`, `{"runtimeId":"r","unknown":true}`, `{"runtimeId":4}`} {
		var r *manager.EntInstallSkillsRequest
		if e := decodeCloudRequest([]byte(input), &r); e == nil {
			t.Fatal("invalid cloud input accepted", input)
		}
	}
	for _, input := range []string{`{"skillNames":["x"]}`, `{"skillNames":["x"],"enabled":null}`} {
		var r *manager.SetSkillEnabledRequest
		if e := decodeCloudRequest([]byte(input), &r); e == nil {
			t.Fatal("missing bool may disable skills", input)
		}
	}
	raw, _ := json.Marshal(cloudValue(&m.InstalledSkill{SkillId: "s", SupportOSList: []m.SkillTag{{TagId: "os"}}}))
	if strings.Contains(string(raw), "skill_id") || !strings.Contains(string(raw), "supportOSList") {
		t.Fatal(string(raw))
	}
}
func TestCloudCreditDefaultAndExplicitFalse(t *testing.T) {
	var mu sync.Mutex
	var fills []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if r.Form.Get("Action") != "AnonymousDescribeCreditPackageAgents" {
			t.Error("unexpected IM or cloud operation", r.Form.Get("Action"))
		}
		mu.Lock()
		fills = append(fills, r.Form.Get("FillAgent"))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Agents":[{"AgentId":"a","UsedCredit":"1","TotalCredit":"2","ExpiredTime":"3"}]}`))
	}))
	defer server.Close()
	cfg, _ := json.Marshal(map[string]any{"loginToken": "fixture-token", "sessionId": "fixture-session", "endUserId": "fixture-user", "loginRegionId": "cn-beijing", "dataPath": filepath.Join(t.TempDir(), "sdk.db"), "salesEndpoint": server.URL})
	init := NewClient(string(cfg))
	if init.Error != nil {
		t.Fatal(init.Error)
	}
	defer init.Client.Close()
	for _, request := range []string{`{"agentType":"desktop","agentIds":["a"]}`, `{"agentType":"desktop","agentIds":["a"],"fillAgent":false}`} {
		events := make(events, 3)
		op := init.Client.Start("credit.describeCreditPackageAgents", `{"request":`+request+`}`, 10000, events)
		if op.StartError() != nil {
			t.Fatal(op.StartError())
		}
		e := receive(t, events)
		if e["error"] != nil {
			t.Fatal(e)
		}
		data := e["data"].(map[string]any)["items"].([]any)[0].(map[string]any)
		if data["agentId"] != "a" {
			t.Fatal(e)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if !reflect.DeepEqual(fills, []string{"true", ""}) {
		t.Fatal(fills)
	}
}
func TestCreditInvalidScopeFailsBeforeNetwork(t *testing.T) {
	credit := manager.NewCreditManager(nil)
	for _, r := range []*manager.DescribeCreditPackageAgentsRequest{nil, {}, {AgentType: "desktop", AgentIds: []string{" "}}} {
		_, e := credit.DescribeCreditPackageAgents(context.Background(), r)
		var b *m.BusinessError
		if e == nil {
			t.Fatal(r)
		} else if v, ok := e.(*m.BusinessError); !ok || v.Code != "INVALID_ARGUMENT" {
			t.Fatal(b, e)
		}
	}
}
func TestCloudErrorsDoNotLeakAndWritesStayUnknown(t *testing.T) {
	e := cloudFailure(context.DeadlineExceeded, true)
	b, ok := e.(*m.BusinessError)
	if !ok || b.Outcome != "unknown" || b.Code != "TIMEOUT" {
		t.Fatal(e)
	}
}

// Exercise the actual generated dispatch, managers, services and RPC transport together.
func TestCloudManagersThroughMobile(t *testing.T) {
	var mu sync.Mutex
	var calls []map[string]string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		call := map[string]string{}
		for k := range r.Form {
			call[k] = r.Form.Get(k)
		}
		if strings.Contains(call["Action"], "Skill") || call["Action"] == "ListCategories" || call["Action"] == "BatchGetOperationTask" {
			if call["LoginRegionId"] != "cn-beijing" {
				t.Error("skill login region was not shared")
			}
		}
		if call["LoginToken"] != "fixture-token" || call["SessionId"] != "fixture-session" {
			t.Error("cloud credential was not shared")
		}
		delete(call, "LoginToken")
		delete(call, "SessionId")
		mu.Lock()
		calls = append(calls, call)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		body := `{}`
		switch call["Action"] {
		case "ListCategories":
			body = `{"Categories":[{"CategoryId":"cat","CategoryName":"tools"}]}`
		case "ListInstalledSkills":
			body = `{"InstalledSkills":[{"SkillId":"s","SupportOSList":[{"TagId":"os"}]}]}`
		case "ListAgentAuthedSkills":
			body = `{"Skills":[{"SkillId":"s","SupportOSList":["Android"]}],"TotalCount":1}`
		case "SetSkillEnabled":
			body = `{"Data":{"TaskIds":["task"]}}`
		case "EntInstallSkills", "EntUninstallSkills":
			body = `{"OperationTasks":[{"TaskId":"task","SkillId":"s"}]}`
		case "BatchGetOperationTask":
			body = `{"OperationTasks":[{"TaskId":"task","SkillId":"s","OperationStatus":"SUCCESS"}]}`
		case "ApproveFotaUpdate":
			// A successful approval requires its original safe service receipt.
			body = `{"RequestId":"fota-original-request"}`
		case "ListAgentInstances":
			body = `{"TotalCount":2,"Data":[{"AgentInstanceId":"MATCH-id","AgentInstanceName":"agent","AgentInstanceStatus":"Running","RegionId":"cn-shanghai","RuntimeResourceInfo":{"ResourceId":"desktop"}},{"AgentInstanceId":"other","AgentInstanceName":"other","AgentInstanceStatus":"Creating"}]}`
		case "DescribeDesktops":
			body = `{"Desktops":[{"DesktopId":"desktop","FotaUpdate":{"NewDcdVersion":"2","CurrentAppVersion":"1"}}]}`
		case "DescribeUserResourceFeatures":
			body = `{"Data":[{"ResourceFeatures":[{"FeatureList":[{"FeatureId":"bad"},{"FeatureId":"good","FeatureName":"terminal","Icon":"icon"}]}]}]}`
		case "GenerateSceneUrl":
			if call["Scene"] == "bad" {
				w.WriteHeader(400)
				body = `{"Code":"BadFeature","Message":"fixture"}`
			} else {
				body = `{"RequestId":"scene-request","Url":"https://fixture.invalid/scene"}`
			}
		case "GenerateSceneKey":
			body = `{"RequestId":"scene-key-request","BaseUrl":"scene.fixture.invalid","Key":"opaque-scene-key"}`
		case "AnonymousDescribeCreditPackageAgents":
			body = `{"Agents":[{"AgentId":"a","UsedCredit":"1"}]}`
		case "AnonymousDescribeCreditUsageInfo":
			body = `{"UsageInfoList":[{"UsageInfoKey":"a","UsageInfo":{"PeriodTotalCredit":200000,"PeriodUsedCredit":100000}}]}`
		default:
			t.Error("unexpected operation", call["Action"])
		}
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	cfg, _ := json.Marshal(map[string]any{"loginToken": "fixture-token", "sessionId": "fixture-session", "endUserId": "fixture-user", "loginRegionId": "cn-beijing", "dataPath": filepath.Join(t.TempDir(), "sdk.db"), "appStreamEndpoint": server.URL, "skillMgmtEndpoint": server.URL, "salesEndpoint": server.URL})
	init := NewClient(string(cfg))
	if init.Error != nil {
		t.Fatal(init.Error)
	}
	defer init.Client.Close()
	cases := []struct {
		method, request string
		action          string
		fields          map[string]string
	}{
		{"skill.listCategories", `{}`, "ListCategories", nil},
		{"skill.listInstalledSkills", `{"desktopID":"desktop","categoryID":"cat","skillName":"name"}`, "ListInstalledSkills", map[string]string{"DesktopId": "desktop", "CategoryId": "cat", "SkillName": "name"}},
		{"skill.listAgentAuthedSkills", `{"runtimeId":"desktop","agentProvider":"p","agentPlatform":"platform"}`, "ListAgentAuthedSkills", map[string]string{"IdentityId": "desktop", "AgentProvider": "p", "AgentPlatform": "platform"}},
		{"skill.setSkillEnabled", `{"runtimeId":"desktop","skillNames":["name"],"enabled":false}`, "SetSkillEnabled", map[string]string{"DesktopId": "desktop", "Enabled": "false", "SkillNames.1": "name"}},
		{"skill.entInstallSkills", `{"runtimeId":"desktop","skillIds":["s"],"agentProvider":"p","agentPlatform":"platform"}`, "EntInstallSkills", map[string]string{"IdentityId": "desktop", "SkillIds.1": "s", "AgentProvider": "p", "AgentPlatform": "platform"}},
		{"skill.entUninstallSkills", `{"runtimeId":"desktop","skillInfos":[{"skillId":"s","skillName":"name"}],"agentProvider":"p","agentPlatform":"platform"}`, "EntUninstallSkills", map[string]string{"IdentityId": "desktop", "SkillInfos.1.SkillId": "s", "SkillInfos.1.SkillName": "name", "AgentProvider": "p", "AgentPlatform": "platform"}},
		{"runtime.approveFotaUpdate", `{"resourceId":"desktop","appVersion":"2"}`, "ApproveFotaUpdate", map[string]string{"DesktopId": "desktop", "AppVersion": "2", "RegionId": "cn-shanghai"}},
		{"runtime.generateSceneUrl", `{"desktopId":"desktop"}`, "GenerateSceneUrl", map[string]string{"DesktopId": "desktop", "Scene": "good", "ClientType": "Web"}},
		{"runtime.generateSceneKey", `{"desktopId":"desktop","regionId":"cn-shanghai","scene":"8426"}`, "GenerateSceneKey", map[string]string{"DesktopId": "desktop", "RegionId": "cn-shanghai", "LoginRegionId": "cn-beijing", "Scene": "8426"}},
		{"runtime.describeCreditPackageAgents", `{}`, "AnonymousDescribeCreditPackageAgents", map[string]string{"FillAgent": ""}},
		{"runtime.describeCreditUsageInfo", `{}`, "AnonymousDescribeCreditUsageInfo", nil},
		{"credit.describeCreditPackageAgents", `{"agentType":"desktop","agentIds":["a"]}`, "AnonymousDescribeCreditPackageAgents", map[string]string{"FillAgent": "true", "AgentIds.1": "a"}},
		{"credit.describeCreditUsageInfo", `{"usageType":"Agent","agentIds":["a"],"fillAgent":true}`, "AnonymousDescribeCreditUsageInfo", map[string]string{"UsageType": "Agent", "InstanceIds.1": "a", "FillInstance": "true"}},
	}
	for _, tc := range cases {
		t.Run(tc.method, func(t *testing.T) {
			mu.Lock()
			start := len(calls)
			mu.Unlock()
			events := make(events, 4)
			op := init.Client.Start(tc.method, `{"request":`+tc.request+`}`, 10000, events)
			if op.StartError() != nil {
				t.Fatal(op.StartError())
			}
			event := receive(t, events)
			if event["error"] != nil {
				t.Fatal(event)
			}
			mu.Lock()
			recorded := append([]map[string]string(nil), calls[start:]...)
			mu.Unlock()
			var found map[string]string
			for _, call := range recorded {
				if call["Action"] == tc.action {
					found = call
				}
			}
			if found == nil {
				t.Fatalf("missing cloud action %s", tc.action)
			}
			for k, v := range tc.fields {
				if found[k] != v {
					t.Fatalf("%s got %q want %q", k, found[k], v)
				}
			}
			data := event["data"]
			switch tc.method {
			case "runtime.approveFotaUpdate":
				dispatches := 0
				for _, call := range recorded {
					if call["Action"] == "ApproveFotaUpdate" {
						dispatches++
					}
				}
				if data != nil || dispatches != 1 || event["kind"] != "result" || event["terminal"] != true {
					t.Fatal("approval must return void after one original dispatch", data, dispatches)
				}
			case "skill.setSkillEnabled", "skill.entInstallSkills", "skill.entUninstallSkills":
				if data.([]any)[0].(map[string]any)["operationStatus"] != "SUCCESS" {
					t.Fatal(data)
				}
			case "runtime.generateSceneUrl":
				out := data.(map[string]any)
				items := out["items"].([]any)
				if len(out) != 1 || len(items) != 1 || items[0].(map[string]any)["feature"].(map[string]any)["icon"] != "icon" {
					t.Fatal(data)
				}
			case "credit.describeCreditUsageInfo":
				usage := data.(map[string]any)["usageInfoList"].([]any)[0].(map[string]any)["usageInfo"].(map[string]any)
				if usage["periodTotalCredit"] != float64(2) || usage["periodUsedCredit"] != float64(1) {
					t.Fatal(data)
				}
			}
		})
	}
}

func TestCloudInvalidRequestsFailBeforeCredentials(t *testing.T) {
	init := NewClient(`{"authCode":"not-redeemed","dataPath":"` + filepath.Join(t.TempDir(), "sdk.db") + `"}`)
	if init.Error != nil {
		t.Fatal(init.Error)
	}
	defer init.Client.Close()
	for _, method := range []string{"skill.listInstalledSkills", "skill.setSkillEnabled", "skill.listAgentAuthedSkills", "skill.entInstallSkills", "skill.entUninstallSkills", "runtime.approveFotaUpdate", "runtime.generateSceneUrl", "credit.describeCreditPackageAgents", "credit.describeCreditUsageInfo"} {
		t.Run(method, func(t *testing.T) {
			events := make(events, 2)
			op := init.Client.Start(method, `{"request":{}}`, 1000, events)
			if op.StartError() != nil {
				t.Fatal(op.StartError())
			}
			event := receive(t, events)
			failure, ok := event["error"].(map[string]any)
			if !ok || failure["code"] != "INVALID_ARGUMENT" || failure["outcome"] != "not_started" {
				t.Fatal(event)
			}
		})
	}
}

func TestCloudErrorCorrelationAndRedaction(t *testing.T) {
	original := &m.BusinessError{Code: "DENIED", Outcome: "rejected", TraceID: "trace"}
	if cloudFailure(original, true) != original {
		t.Fatal("business error changed")
	}
	error := cloudFailure(&m.AuthError{SDKError: m.SDKError{RequestID: "cloud-request", Message: "secret-fixture"}}, true)
	encoded, _ := json.Marshal(failure(error))
	if strings.Contains(string(encoded), "secret-fixture") || !strings.Contains(string(encoded), "cloud-request") {
		t.Fatal(string(encoded))
	}
}

func TestRetainedCloudAuthenticationFailuresMatch(t *testing.T) {
	for _, status := range []int{401, 403} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				_, _ = w.Write([]byte(`{"Code":"Denied","Message":"secret-fixture","RequestId":"request-denied"}`))
			}))
			defer server.Close()
			cfg, _ := json.Marshal(map[string]any{"loginToken": "fixture-token", "sessionId": "fixture-session", "endUserId": "fixture-user", "dataPath": filepath.Join(t.TempDir(), "sdk.db"), "appStreamEndpoint": server.URL, "skillMgmtEndpoint": server.URL, "salesEndpoint": server.URL})
			init := NewClient(string(cfg))
			if init.Error != nil {
				t.Fatal(init.Error)
			}
			defer init.Client.Close()
			for _, method := range []string{"runtime.approveFotaUpdate", "skill.listCategories"} {
				request := `{}`
				if method == "runtime.approveFotaUpdate" {
					request = `{"resourceId":"desktop","appVersion":"2"}`
				}
				events := make(events, 2)
				op := init.Client.Start(method, `{"request":`+request+`}`, 1000, events)
				if op.StartError() != nil {
					t.Fatal(op.StartError())
				}
				event := receive(t, events)
				err, ok := event["error"].(map[string]any)
				wantCode, wantOutcome := "UNAUTHENTICATED", "not_started"
				if method == "runtime.approveFotaUpdate" {
					// HTTP authentication status alone cannot confirm an irreversible write
					// was rejected: Denied is outside the FOTA explicit-rejection allowlist.
					wantCode, wantOutcome = "OUTCOME_UNKNOWN", "unknown"
				}
				if !ok || event["kind"] != "error" || event["terminal"] != true || err["code"] != wantCode || err["outcome"] != wantOutcome || err["traceId"] != "request-denied" || err["retryable"] != false {
					t.Fatal(method, event)
				}
				encoded, _ := json.Marshal(event)
				if strings.Contains(string(encoded), "secret-fixture") {
					t.Fatal("raw cloud message leaked")
				}
			}
		})
	}
}

func TestRuntimeDirectoryFailureAndCancellationAreNotSuccessfulLists(t *testing.T) {
	for _, timeout := range []bool{false, true} {
		t.Run(fmt.Sprint(timeout), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				w.Header().Set("Content-Type", "application/json")
				if r.Form.Get("Action") != "ListAgentInstances" {
					t.Error("unexpected operation")
				}
				if timeout {
					<-r.Context().Done()
					return
				}
				w.WriteHeader(401)
				_, _ = w.Write([]byte(`{"Code":"Denied","Message":"fixture"}`))
			}))
			defer server.Close()
			cfg, _ := json.Marshal(map[string]any{"loginToken": "fixture-token", "sessionId": "fixture-session", "endUserId": "fixture-user", "dataPath": filepath.Join(t.TempDir(), "sdk.db"), "appStreamEndpoint": server.URL, "salesEndpoint": server.URL})
			init := NewClient(string(cfg))
			if init.Error != nil {
				t.Fatal(init.Error)
			}
			defer init.Client.Close()
			ctx := context.Background()
			if timeout {
				var cancel context.CancelFunc
				ctx, cancel = context.WithTimeout(ctx, 100*time.Millisecond)
				defer cancel()
			}
			result, err := init.Client.runtimes.ListRuntimes(ctx)
			if err == nil || len(result.Items) != 0 {
				t.Fatal("failed enrichment returned success", result, err)
			}
			if timeout {
				var business *m.BusinessError
				if !errors.As(err, &business) || business.Code != "TIMEOUT" {
					t.Fatal(err)
				}
			}
		})
	}
}
