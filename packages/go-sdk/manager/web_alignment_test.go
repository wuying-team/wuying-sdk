package manager

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"reflect"
	"sync"
	"testing"
	"time"
)

func (s *fakeService) AccountViews(context.Context) ([]business.View, error) {
	return []business.View{s.view}, nil
}

type webFake struct {
	*fakeService
	reads     map[string]any
	readErr   error
	receipts  m.CommandReceipt
	mutations int
}

func (s *webFake) RemoteRead(_ context.Context, _ m.ConversationRef, kind string, _ map[string]any) (any, error) {
	return s.reads[kind], s.readErr
}
func (s *webFake) Mutate(ctx context.Context, r m.ConversationRef, method string, p any, _ string, _ any) (any, error) {
	s.mutations++
	if prepare, ok := p.(func(context.Context) (any, error)); ok {
		v, e := prepare(ctx)
		if e != nil {
			return nil, e
		}
		p = v
	}
	return s.Call(ctx, r, method, p)
}
func (s *webFake) CommandReceipt(context.Context, m.CommandReceiptRef) (m.CommandReceipt, error) {
	return s.receipts, nil
}
func webFixture() *webFake { return &webFake{fakeService: fake(), reads: map[string]any{}} }
func requireCode(t *testing.T, e error, code string) {
	t.Helper()
	var b *m.BusinessError
	if !errors.As(e, &b) || b.Code != code {
		t.Fatalf("want %s, got %v", code, e)
	}
}
func TestJSGroupingFixtures(t *testing.T) {
	b, e := os.ReadFile("../internal/business/testdata/web_alignment.json")
	if e != nil {
		t.Fatal(e)
	}
	var data struct {
		Cases []struct {
			Name, Kind    string
			Conversations []m.Conversation
			Projection    m.Projection
			Query         json.RawMessage
			Expected      json.RawMessage
		}
	}
	if e = json.Unmarshal(b, &data); e != nil {
		t.Fatal(e)
	}
	for _, c := range data.Cases {
		if c.Kind != "groups" {
			continue
		}
		t.Run(c.Name, func(t *testing.T) {
			s := fake()
			s.view.Conversations = c.Conversations
			s.view.Projection = c.Projection
			a := &ConversationManager{service: s}
			var r m.ConversationGroupQuery
			if e = json.Unmarshal(c.Query, &r); e != nil {
				t.Fatal(e)
			}
			out, e := a.ListConversationGroups(context.Background(), r)
			if e != nil {
				t.Fatal(e)
			}
			out.Projection=nil
            raw, _ := json.Marshal(out)
			var got, want any
			_ = json.Unmarshal(raw, &got)
			_ = json.Unmarshal(c.Expected, &want)
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("JS mismatch\nwant %s\ngot %s", c.Expected, raw)
			}
		})
	}
}
func TestStructuredInputUsesExactActiveMembersAndEscapesLiteralTags(t *testing.T) {
	s := fake()
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "group"}
	s.view.Conversations = []m.Conversation{{ConversationRef: r, Mode: "group"}}
	s.view.Members["group"] = []m.Member{{MemberID: "one", Status: "active"}, {MemberID: "two", Status: "active"}}
	a := &ConversationManager{service: s}
	req := m.SendRequest{ConversationRef: r, Text: "Hi <literal>", InputParts: []m.InputPart{{Kind: "memberMention", MemberID: "two"}, {Kind: "text", Text: "Hi <literal>"}, {Kind: "memberMention", MemberID: "one"}}}
	if _, e := a.SendMessage(context.Background(), req); e != nil {
		t.Fatal(e)
	}
	if s.params["prompt"] != `<member-mention member-id="two"/>Hi &lt;literal&gt;<member-mention member-id="one"/>` {
		t.Fatal(s.params)
	}
	req.InputParts[0].MemberID = "missing"
	_, e := a.SendMessage(context.Background(), req)
	requireCode(t, e, "CONFLICT")
	if s.calls != 1 {
		t.Fatal("invalid mention dispatched")
	}
	req.InputParts = nil
	req.Text = "raw"
	req.Mentions = []m.MemberMention{{MemberID: "one"}, {MemberID: "two"}}
	if _, e = a.SendMessage(context.Background(), req); e != nil {
		t.Fatal(e)
	}
	if s.params["prompt"] != `<member-mention member-id="one"/> <member-mention member-id="two"/> raw` {
		t.Fatal(s.params)
	}
}
func TestExactExecutionCancellationUsesRefreshedOwnerAndRevision(t *testing.T) {
	s := webFixture()
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "group"}
	s.reads["executions"] = m.ActiveExecutionSnapshot{Executions: []m.ActiveExecution{{ConversationRef: r, ExecutionID: "opaque", OwnerConversationID: "child", TurnID: "turn", Revision: "7", Cancel: m.Capability{Supported: true}}}, Complete: true}
	a := &ConversationManager{service: s}
	req := m.CancelExecutionRequest{ConversationRef: r, ExecutionID: "opaque", ExpectedVersion: "old"}
	_, e := a.CancelExecution(context.Background(), req)
	requireCode(t, e, "CONFLICT")
	if s.calls != 0 {
		t.Fatal("stale execution dispatched")
	}
	req.ExpectedVersion = "7"
	out, e := a.CancelExecution(context.Background(), req)
	if e != nil || out.State != "cancelled" || s.params["conversationId"] != "child" || s.params["turnId"] != "turn" {
		t.Fatal(out, e, s.params)
	}
}
func TestMemberResponsibilityAndScheduledArchivePreflight(t *testing.T) {
	s := fake()
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "group"}
	s.view.Members["group"] = []m.Member{{MemberID: "m", Capabilities: &m.MemberCapabilities{EditResponsibility: m.Capability{Supported: true}}}}
	a := &ConversationManager{service: s}
	req := m.MemberRequest{ConversationRef: r, MemberID: "m", ExpectedVersion: "7", Responsibility: &m.ResponsibilityPatch{Mode: "inherit"}}
	if _, e := a.UpdateMember(context.Background(), req); e != nil {
		t.Fatal(e)
	}
	if s.params["agentCard"].(map[string]any)["description"] != "" {
		t.Fatal(s.params)
	}
	s.view.Members["group"][0].Capabilities.EditResponsibility.Supported = false
	_, e := a.UpdateMember(context.Background(), req)
	requireCode(t, e, "UNSUPPORTED")
	s.view.Conversations = []m.Conversation{{ConversationRef: r, Header: &m.ConversationHeaderMetadata{Actions: m.HeaderActions{Archive: m.Capability{ReasonCode: "SCHEDULED_CONVERSATION"}}}}}
	_, e = a.ArchiveConversation(context.Background(), r)
	requireCode(t, e, "UNSUPPORTED")
	if s.calls != 1 {
		t.Fatal("unsupported operation dispatched")
	}
}
func TestDraftSnapshotAndPreviewRejectCrossScope(t *testing.T) {
	s := webFixture()
	a := &AttachmentManager{service: s}
	r := m.DraftRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, DraftID: "draft"}
	s.reads["draft.list"] = map[string]any{"draftId": "other", "items": []any{}, "remoteUploadSupported": true}
	_, e := a.ListDraftAttachments(context.Background(), r)
	requireCode(t, e, "PROTOCOL_ERROR")
	s.reads["draft.list"] = map[string]any{"draftId": "draft", "remoteUploadSupported": false, "items": []any{map[string]any{"draftId": "draft", "createdAt": "10", "attachment": map[string]any{"id": "file", "kind": "text", "name": "file.txt", "size": "3"}}}}
	out, e := a.ListDraftAttachments(context.Background(), r)
	if e != nil || len(out.Items) != 1 || out.RemoteUpload.Supported || out.Items[0].Mime != "application/octet-stream" {
		t.Fatal(out, e)
	}
	s.reads["draft.preview"] = map[string]any{"attachmentId": "file", "kind": "image", "dataUrl": "data:text/html;base64,abc"}
	preview, e := a.GetDraftAttachmentPreview(context.Background(), m.DraftPreviewRequest{DraftRef: r, AttachmentID: "file"})
	if e != nil || preview.Data.DataURL != "" {
		t.Fatal(preview, e)
	}
	s.reads["draft.preview"] = map[string]any{"attachmentId": "foreign", "kind": "image"}
	_, e = a.GetDraftAttachmentPreview(context.Background(), m.DraftPreviewRequest{DraftRef: r, AttachmentID: "file"})
	requireCode(t, e, "PROTOCOL_ERROR")
}
func TestReceiptObservationStopsAtTerminal(t *testing.T) {
	s := webFixture()
	s.receipts = m.CommandReceipt{State: "succeeded"}
	a := &ConversationManager{service: s}
	var mu sync.Mutex
	calls := 0
	done := make(chan struct{}, 1)
	sub, e := a.SubscribeCommandReceipt(context.Background(), m.CommandReceiptRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ClientCommandID: "command"}, m.SubscriptionListener[m.CommandReceipt]{OnSnapshot: func(m.Snapshot[m.CommandReceipt]) { mu.Lock(); calls++; mu.Unlock(); done <- struct{}{} }, OnError: func(e error) { t.Error(e) }})
	if e != nil {
		t.Fatal(e)
	}
	defer sub.Unsubscribe()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("missing receipt")
	}
	s.mu.Lock()
	close(s.changed)
	s.changed = make(chan struct{})
	s.mu.Unlock()
	time.Sleep(20 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if calls != 1 {
		t.Fatal(calls)
	}
}
func TestCreateConversationBindsPublicAndWireIdentities(t *testing.T) {
	s := fake()
	a := &ConversationManager{service: s}
	thinking := "high"
	r := m.CreateRequest{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, Mode: "single", Name: "demo", AgentID: "worker", SubAgentID: "expert", WorkspaceID: "workspace", Config: &m.ConversationSettings{ThinkingLevel: &thinking}}
	out, e := a.CreateConversation(context.Background(), r)
	if e != nil || out.ConversationID != s.params["conversationId"] || s.params["subAgentId"] != "expert" || s.params["workspaceSelection"].(map[string]any)["workspaceRef"] != "workspace" {
		t.Fatal(out, e, s.params)
	}
	if out.MappingState != "" {
		t.Fatal("single mode acquired group mapping")
	}
	configs := s.params["config"].([]any)
	if configs[0].(map[string]any)["optionId"] != "runtime.thinkingLevel" {
		t.Fatal(configs)
	}
}

func (s *webFake) CancelExecution(ctx context.Context, r m.CancelExecutionRequest) (m.StateResult, error) {
	v, _ := s.reads["executions"].(m.ActiveExecutionSnapshot)
	for _, x := range v.Executions {
		if x.ExecutionID == r.ExecutionID && x.Revision == r.ExpectedVersion && x.Cancel.Supported {
			raw, e := s.Call(ctx, r.ConversationRef, "gateway.cancelConversationTurn", map[string]any{"conversationId": x.OwnerConversationID, "turnId": x.TurnID})
			if e != nil {
				return m.StateResult{}, e
			}
			if raw.(map[string]any)["cancelled"] == true {
				return m.StateResult{State: "cancelled"}, nil
			}
		}
	}
	return m.StateResult{}, m.NewBusinessError("CONFLICT", "not_started")
}
