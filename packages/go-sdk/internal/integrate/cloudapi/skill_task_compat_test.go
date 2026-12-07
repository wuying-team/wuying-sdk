package cloudapi

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestSkillTaskMissingIDsExactReadCompatibility(t *testing.T) {
	var mu sync.Mutex
	var actions, singles []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		action := r.Form.Get("Action")
		if r.Method != "POST" || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded") {
			t.Error("original RPC encoding changed")
		}
		if r.Form.Get("LoginToken") != "synthetic-login" || r.Form.Get("SessionId") != "synthetic-session" || r.Form.Get("LoginRegionId") != "cn-hangzhou" {
			t.Error("original credential/region scope changed")
		}
		mu.Lock()
		actions = append(actions, action)
		mu.Unlock()
		switch action {
		case "BatchGetOperationTask":
			if r.Form.Get("TaskIds.1") != "task-A" || r.Form.Get("TaskIds.2") != "task-B" || r.Form.Get("TaskIds.3") != "task-A" || r.Form.Has("TaskIds") {
				t.Error("flattened original IDs changed")
			}
			w.WriteHeader(400)
			_ = json.NewEncoder(w).Encode(map[string]string{"Code": "Missing.TaskIds", "RequestId": "batch-original"})
		case "GetOperationTask":
			id := r.Form.Get("TaskId")
			mu.Lock()
			singles = append(singles, id)
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "single-original", "OperationTask": map[string]string{"TaskId": id, "OperationStatus": "SUCCESS"}})
		default:
			t.Error("compatibility issued a mutation or unexpected API")
		}
	}))
	defer server.Close()
	c := NewAnonymousClient(server.URL, time.Second)
	out, err := c.BatchGetOperationTask(context.Background(), &BatchGetOperationTaskReq{LoginToken: "synthetic-login", SessionId: "synthetic-session", LoginRegionId: "cn-hangzhou", TaskIds: []string{"task-A", "task-B", "task-A"}})
	if err != nil {
		t.Fatalf("exact Missing.TaskIds read must converge: %v", err)
	}
	if out == nil || out.RequestId != "" || len(out.OperationTasks) != 2 || out.OperationTasks[0].TaskId != "task-A" || out.OperationTasks[1].TaskId != "task-B" {
		t.Fatal("actual single-task result identity/order changed or fabricated batch receipt")
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(actions, ",") != "BatchGetOperationTask,GetOperationTask,GetOperationTask" || strings.Join(singles, ",") != "task-A,task-B" {
		t.Fatal("unexpected retry/deduplication")
	}
}

func TestSkillTaskCompatibilityRejectsOtherFailuresAndInvalidIDs(t *testing.T) {
	tooMany := make([]string, 101)
	for i := range tooMany {
		tooMany[i] = "task-A"
	}
	cases := []struct {
		name   string
		status int
		code   string
		ids    []string
	}{
		{"other-400", 400, "InvalidParameter", []string{"task-A"}}, {"different-code-case", 400, "missing.TaskIds", []string{"task-A"}}, {"401", 401, "Missing.TaskIds", []string{"task-A"}}, {"403", 403, "Missing.TaskIds", []string{"task-A"}}, {"500", 500, "Missing.TaskIds", []string{"task-A"}},
		{"empty", 400, "Missing.TaskIds", nil}, {"blank", 400, "Missing.TaskIds", []string{" "}}, {"mixed-blank", 400, "Missing.TaskIds", []string{"task-A", ""}}, {"too-many", 400, "Missing.TaskIds", tooMany},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				calls++
				if r.Form.Get("Action") != "BatchGetOperationTask" {
					t.Error("broad fallback escaped exact guard")
				}
				w.WriteHeader(tc.status)
				_ = json.NewEncoder(w).Encode(map[string]string{"Code": tc.code, "RequestId": "original-error"})
			}))
			defer server.Close()
			_, err := NewAnonymousClient(server.URL, time.Second).BatchGetOperationTask(context.Background(), &BatchGetOperationTaskReq{LoginToken: "synthetic", SessionId: "synthetic", TaskIds: tc.ids})
			var api *model.APIError
			if !errors.As(err, &api) || api.Code != tc.code || api.StatusCode != tc.status || calls != 1 {
				t.Fatal("original failure/coordinates lost or unexpected dispatch")
			}
		})
	}
}

func TestSkillTaskCompatibilityRejectsForeignOrMissingTask(t *testing.T) {
	for _, body := range []string{`{"OperationTask":{"TaskId":"foreign","OperationStatus":"SUCCESS"}}`, `{"OperationTask":null}`, `{"OperationTask":{"TaskId":"","OperationStatus":"SUCCESS"}}`} {
		t.Run(body, func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = r.ParseForm()
				calls++
				if r.Form.Get("Action") == "BatchGetOperationTask" {
					w.WriteHeader(400)
					_, _ = w.Write([]byte(`{"Code":"Missing.TaskIds"}`))
					return
				}
				_, _ = w.Write([]byte(body))
			}))
			defer server.Close()
			out, err := NewAnonymousClient(server.URL, time.Second).BatchGetOperationTask(context.Background(), &BatchGetOperationTaskReq{LoginToken: "synthetic", SessionId: "synthetic", TaskIds: []string{"original"}})
			if err == nil || out != nil || calls != 2 {
				t.Fatal("foreign/missing task adopted or synthesized")
			}
		})
	}
}
