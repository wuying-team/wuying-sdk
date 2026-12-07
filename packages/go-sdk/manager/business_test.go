package manager

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"sync"
	"testing"
)

type fakeService struct {
	*business.Service
	mu      sync.Mutex
	changed chan struct{}
	calls   int
	method  string
	params  map[string]any
	callErr error
	view    business.View
}

func fake() *fakeService {
	return &fakeService{changed: make(chan struct{}), view: business.View{Configs: map[string]m.EffectiveConfig{}, Members: map[string][]m.Member{}, Items: map[string][]m.Item{}, Projection: m.Projection{Phase: "ready", Coverage: "partial", Generation: "install", ViewVersion: "1"}}}
}
func (s *fakeService) Check() error             { return nil }
func (s *fakeService) Changed() <-chan struct{} { s.mu.Lock(); defer s.mu.Unlock(); return s.changed }
func (s *fakeService) Call(_ context.Context, r m.ConversationRef, method string, p any) (any, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls++
	s.method = method
	s.params, _ = business.Remarshal[map[string]any](p)
	if s.callErr != nil {
		return nil, s.callErr
	}
	switch method {
	case "gateway.newSession":
		return map[string]any{"conversation": map[string]any{"id": r.ConversationID}}, nil
	case "gateway.sendMessage":
		return map[string]any{"turnId": "turn", "messageId": "native", "conversationMessage": map[string]any{"id": "bubble"}}, nil
	case "gateway.cancelConversationTurn":
		return map[string]any{"cancelled": true}, nil
	case "gateway.addConversationMember", "gateway.updateConversationMember", "gateway.removeConversationMember":
		return map[string]any{"id": s.params["memberId"]}, nil
	}
	return map[string]any{}, nil
}
func (s *fakeService) View(ctx context.Context, runtime string) (business.View, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil {
		return business.View{}, ctx.Err()
	}
	return s.view, nil
}
func (s *fakeService) AttachmentsAccepted(m.SendRequest) {}
func TestCommandWireAndNoReplayOnUnknown(t *testing.T) {
	s := fake()
	a := &ConversationManager{service: s}
	ctx := context.Background()
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	accepted, e := a.SendMessage(ctx, m.SendRequest{ConversationRef: r, Text: "hello", TargetMemberID: "member"})
	if e != nil {
		t.Fatal(e)
	}
	if accepted.MessageID != "bubble" || s.method != "gateway.sendMessage" || s.params["prompt"] != "hello" || s.params["idempotencyKey"] != s.params["clientUserMessageId"] {
		t.Fatal(accepted, s.params)
	}
	target := s.params["agentTarget"].(map[string]any)
	if target["memberId"] != "member" {
		t.Fatal(target)
	}
	s.callErr = m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	_, e = a.SendMessage(ctx, m.SendRequest{ConversationRef: r, Text: "do not replay"})
	var b *m.BusinessError
	if !errors.As(e, &b) || b.Outcome != "unknown" || s.calls != 2 {
		t.Fatalf("calls=%d err=%v", s.calls, e)
	}
}
func TestCreateSingleAndGroupValidateBeforeSending(t *testing.T) {
	s := fake()
	a := &ConversationManager{service: s}
	ctx := context.Background()
	runtime := m.RuntimeRef{RuntimeID: "runtime"}
	if _, e := a.CreateConversation(ctx, m.CreateRequest{RuntimeRef: runtime, Name: "bad", Mode: "group", Members: []m.CreateMember{{AgentID: "a", ClientMemberKey: "duplicate"}, {AgentID: "a", ClientMemberKey: "duplicate"}}}); e == nil {
		t.Fatal("duplicate client member keys accepted")
	}
	if s.calls != 0 {
		t.Fatal("invalid request dispatched")
	}
	ref, e := a.CreateConversation(ctx, m.CreateRequest{RuntimeRef: runtime, Name: "single", Mode: "single", AgentID: "a"})
	if e != nil || ref.ConversationID == "" || opaqueJSON(s.params["schemaVersion"]) != "1" || s.params["agentId"] != "a" {
		t.Fatal(ref, e, s.params)
	}
	ref, e = a.CreateConversation(ctx, m.CreateRequest{RuntimeRef: runtime, Name: "group", Mode: "group", CoordinatorAgentID: "a", Members: []m.CreateMember{{AgentID: "b", DisplayName: "B"}}})
	if e != nil || s.params["conversationMode"] != "group" {
		t.Fatal(ref, e, s.params)
	}
}
func TestPaginationScopeVersionAndInt64(t *testing.T) {
	values := []m.Message{{MessageID: "one", Position: "9007199254740993"}, {MessageID: "two", Position: "9007199254740994"}}
	first, e := paginate(values, "messages", "runtime/root", "v1", "", 1)
	if e != nil || first.NextCursor == nil {
		t.Fatal(first, e)
	}
	next, e := paginate(values, "messages", "runtime/root", "v1", *first.NextCursor, 1)
	if e != nil || next.Items[0].MessageID != "two" {
		t.Fatal(next, e)
	}
	if _, e = paginate(values, "messages", "other/root", "v1", *first.NextCursor, 1); e == nil {
		t.Fatal("cross-scope cursor accepted")
	}
	if _, e = paginate(values, "messages", "runtime/root", "v2", *first.NextCursor, 1); e == nil {
		t.Fatal("stale cursor accepted")
	}
}
func TestStreamSeparatesAcceptanceAndTerminalSendsOnce(t *testing.T) {
	s := fake()
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	s.view.Messages = []m.Message{{ConversationRef: r, MessageID: "bubble", TurnID: "turn", State: "completed", Blocks: []m.Block{{Kind: "text", Text: "answer"}}, Revision: "1"}}
	s.view.Turns = []m.Turn{{ConversationRef: r, TurnID: "turn", State: "completed", Revision: "2"}}
	a := &ConversationManager{service: s}
	stream := a.SendMessageStream(context.Background(), m.SendRequest{ConversationRef: r, Text: "hello"})
	defer stream.Close()
	accepted, e := stream.Accepted(context.Background())
	if e != nil || accepted.TurnID != "turn" {
		t.Fatal(accepted, e)
	}
	count := 0
	for {
		_, e = stream.Next(context.Background())
		if e == io.EOF {
			break
		}
		if e != nil {
			t.Fatal(e)
		}
		count++
	}
	turn, e := stream.Result(context.Background())
	if e != nil || turn.State != "completed" || s.calls != 1 || count != 2 {
		t.Fatal(turn, e, s.calls, count)
	}
}
func TestFailedTurnRejectsCompletion(t *testing.T) {
	s := fake()
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	s.view.Turns = []m.Turn{{ConversationRef: r, TurnID: "turn", State: "failed", Revision: "1"}}
	a := &ConversationManager{service: s}
	result, e := a.SendMessageAndWait(context.Background(), m.SendRequest{ConversationRef: r, Text: "hello"})
	if e == nil || result.Accepted.TurnID != "turn" || s.calls != 1 {
		t.Fatal(result, e, s.calls)
	}
}
func TestCASAndConfigOptionWire(t *testing.T) {
	s := fake()
	a := &ConversationManager{service: s}
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "r"}, ConversationID: "c"}
	preset := "ask"
	if _, e := a.UpdateConversationConfig(context.Background(), m.ConfigRequest{ConversationRef: r, Config: m.ConversationSettings{PermissionPreset: &preset}}); e == nil {
		t.Fatal("missing CAS accepted")
	}
	if _, e := a.UpdateConversationConfig(context.Background(), m.ConfigRequest{ConversationRef: r, ExpectedVersion: "cfg:abc", Config: m.ConversationSettings{PermissionPreset: &preset}}); e != nil {
		t.Fatal(e)
	}
	if s.method != "gateway.updateConversationConfig" || s.params["permissionPreset"] != "ask" || s.params["expectedVersion"] != "cfg:abc" {
		t.Fatal(s.params)
	}
	if _, e := a.SetConversationConfigOption(context.Background(), m.ConfigOptionRequest{ConversationRef: r, OptionID: "runtime.permissionPreset", Value: "full-access"}); e != nil {
		t.Fatal(e)
	}
	if s.method != "gateway.setConfigOption" {
		t.Fatal(s.method)
	}
}
