package business

import (
	"context"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
	"time"
)

func TestInteractionOfferedOptionsAndUnknownWriteFence(t *testing.T) {
	s, target := fixture(t)
	s.directory[target.RuntimeID] = target
	s.directoryAt = time.Now()
	ctx := context.Background()
	root := conversationRow("1", "demo")
	turn := row("2", "turn", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "status": "active"})
	permission := row("3", "permission", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "permission_id": "perm_request", "kind": "permission", "agent_id": "agent", "lifecycle_status": "pending"})
	p := map[string]any{"conversation_id": "root", "run_id": "run", "agent_id": "agent", "sequence": "1", "visibility": "public", "frame_type": "CUSTOM", "body": map[string]any{"type": "CUSTOM", "name": "agent-gateway.interaction.requested.v1", "value": map[string]any{"id": "request", "kind": "permission", "title": "approval", "options": []string{"allow-once", "deny", "host:allow"}}}}
	raw, _ := json.Marshal(p)
	hub := Row{ID: "4", Source: "hub", DataType: "hub_frame", EntityKey: "approval", Payload: string(raw), RootConversationID: "root"}
	for _, r := range []Row{root, turn, permission, hub} {
		if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
			t.Fatal(e)
		}
	}
	view, e := s.View(ctx, "runtime")
	if e != nil || len(view.Interactions) != 1 {
		t.Fatal(view, e)
	}
	i := view.Interactions[0].Value
	if len(i.Options) != 2 || i.WriteVersion == "" {
		t.Fatal(i)
	}
	ref := ref("runtime", "root")
	calls := 0
	s.request = func(_ context.Context, _ *Target, method string, value any, id string) (any, error) {
		calls++
		params := value.(map[string]any)
		if method != "gateway.respondPermission" || params["permissionId"] != "perm_request" || params["conversationId"] != "root" || params["agentId"] != "agent" {
			t.Error(method, params)
		}
		return nil, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	if _, e = s.RespondInteraction(ctx, ref, "request", i.WriteVersion, "permission", "host:allow", nil); e == nil {
		t.Fatal("unoffered host decision dispatched")
	}
	for n := 0; n < 2; n++ {
		if _, e = s.RespondInteraction(ctx, ref, "request", i.WriteVersion, "permission", "allow-once", nil); e == nil {
			t.Fatal("unknown result lost")
		}
	}
	if calls != 1 {
		t.Fatal("uncertain approval replayed", calls)
	}
	if _, e = s.RespondInteraction(ctx, ref, "request", i.WriteVersion, "permission", "deny", nil); e == nil {
		t.Fatal("conflicting decision accepted")
	}
	if calls != 1 {
		t.Fatal("conflict dispatched")
	}
}
