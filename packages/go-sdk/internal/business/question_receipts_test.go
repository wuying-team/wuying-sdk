package business

import (
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
	"testing"
)

func prepareQuestionFixture(t *testing.T) (*Service, *Target, m.QuestionRequest, m.QuestionResponseRef) {
	s, target := webService(t)
	target.Agents = []any{map[string]any{"id": "worker", "type": "acp"}}
	ctx := context.Background()
	for _, r := range []Row{conversationRow("1", "demo"), row("2", "turn", map[string]any{"op": "upsert", "conversation_id": "child", "root_conversation_id": "root", "turn_id": "turn", "agent_id": "worker", "status": "active"}), row("3", "permission", map[string]any{"op": "upsert", "conversation_id": "child", "root_conversation_id": "root", "turn_id": "turn", "permission_id": "question", "kind": "question", "agent_id": "acp", "lifecycle_status": "pending"})} {
		if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
			t.Fatal(e)
		}
	}
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		if method != "gateway.listPendingInteractions" {
			t.Fatal(method)
		}
		return []any{map[string]any{"id": "question", "conversationId": "child", "turnId": "turn", "interactionType": "question", "questions": []any{map[string]any{"id": "color", "question": "Color?", "options": []any{"Red", "Blue"}}}}}, nil
	}
	if _, e := s.RefreshInteractions(ctx, ref("runtime", "root")); e != nil {
		t.Fatal(e)
	}
	v, e := s.View(ctx, "runtime")
	if e != nil || len(v.Interactions) != 1 {
		t.Fatal(v, e)
	}
	q := v.Interactions[0].Value
	r := m.QuestionRequest{ConversationRef: ref("runtime", "root"), InteractionID: q.InteractionID, ExpectedVersion: q.WriteVersion}
	r.Answer.Answers = []m.QuestionAnswer{{QuestionID: q.Questions[0].QuestionID, OptionIDs: []string{q.Questions[0].Options[0].OptionID}}}
	receipt := m.QuestionResponseRef{ConversationRef: r.ConversationRef, InteractionID: r.InteractionID, OwnerConversationID: q.OwnerConversationID, TurnID: q.TurnID, ExpectedVersion: r.ExpectedVersion, ClientCommandID: "answer-once"}
	return s, target, r, receipt
}
func TestQuestionMutationPersistsIdentityWithoutAnswersAndSurvivesReload(t *testing.T) {
	s, target, r, q := prepareQuestionFixture(t)
	calls := 0
	s.request = func(_ context.Context, _ *Target, method string, p any, id string) (any, error) {
		calls++
		if method != "gateway.respondInteraction" || obj(p)["conversationId"] != "child" || obj(p)["_sdkInteractionID"] != nil {
			t.Fatal(method, p)
		}
		return map[string]any{"interactionId": "question", "status": "replied", "outcome": "replied"}, nil
	}
	first, e := s.RespondQuestionMutation(context.Background(), r, m.MutationOptions{MutationID: q.ClientCommandID})
	if e != nil || first.InteractionID != r.InteractionID || first.State != "applied" {
		t.Fatal(first, e)
	}
	second, e := s.RespondQuestionMutation(context.Background(), r, m.MutationOptions{MutationID: q.ClientCommandID})
	if e != nil || second.State != "applied" || calls != 1 {
		t.Fatal(second, e, calls)
	}
	var stored operationRecord
	if ok, e := s.Scope(target).get(context.Background(), "operation/"+q.ClientCommandID, &stored); e != nil || !ok {
		t.Fatal(ok, e)
	}
	raw, _ := json.Marshal(stored)
	if strings.Contains(string(raw), "Red") || strings.Contains(string(raw), "Color?") {
		t.Fatal("answer text leaked into receipt")
	}
	reloaded := NewService(nil, s.db, s.logger)
	defer reloaded.cancel()
	reloaded.state = s.state
	reloaded.directory = s.directory
	reloaded.targets = s.targets
	reloaded.directoryAt = s.directoryAt
	out, e := reloaded.QuestionResponseReceipt(context.Background(), q)
	if e != nil || out.Data.State != "succeeded" {
		t.Fatal(out, e)
	}
	q.TurnID = "foreign"
	_, e = reloaded.QuestionResponseReceipt(context.Background(), q)
	expectBusinessCode(t, e, "FORBIDDEN")
}
func TestQuestionUnknownReceiptQueriesOriginalWireAndNeverReplays(t *testing.T) {
	s, _, r, q := prepareQuestionFixture(t)
	calls := 0
	wire := ""
	s.request = func(_ context.Context, _ *Target, _ string, _ any, id string) (any, error) {
		calls++
		wire = id
		return nil, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	_, e := s.RespondQuestionMutation(context.Background(), r, m.MutationOptions{MutationID: q.ClientCommandID})
	expectBusinessCode(t, e, "OUTCOME_UNKNOWN")
	_, e = s.RespondQuestionMutation(context.Background(), r, m.MutationOptions{MutationID: q.ClientCommandID})
	expectBusinessCode(t, e, "OUTCOME_UNKNOWN")
	if calls != 1 {
		t.Fatal("unknown answer replayed", calls)
	}
	s.lookupRequest = func(_ context.Context, id string) (*sdk.RelayRequestState, error) {
		if id != wire {
			t.Fatal(id, wire)
		}
		raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": wire, "result": map[string]any{"interactionId": "question", "status": "replied", "outcome": "replied"}})
		state := &sdk.RelayRequestState{}
		outer, _ := json.Marshal(map[string]any{"Lookup": "found", "RequestID": wire, "Result": map[string]any{"RequestID": wire, "SenderUserID": "machine", "Status": "completed", "Data": json.RawMessage(raw)}})
		_ = json.Unmarshal(outer, state)
		return state, nil
	}
	receipt, e := s.QuestionResponseReceipt(context.Background(), q)
	if e != nil || receipt.Data.State != "succeeded" || calls != 1 {
		t.Fatal(receipt, e, calls)
	}
}
