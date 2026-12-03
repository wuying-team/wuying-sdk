package business

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func webService(t *testing.T) (*Service, *Target) {
	s, target := fixture(t)
	s.directory[target.RuntimeID] = target
	s.directoryAt = time.Now()
	return s, target
}
func expectBusinessCode(t *testing.T, e error, code string) {
	t.Helper()
	var b *m.BusinessError
	if !errors.As(e, &b) || b.Code != code {
		t.Fatalf("want %s got %v", code, e)
	}
}
func TestMutationPersistsResultAndRejectsChangedInputOrScope(t *testing.T) {
	s, target := webService(t)
	ctx := context.Background()
	r := ref("runtime", "root")
	calls := 0
	var wire string
	s.request = func(_ context.Context, _ *Target, method string, p any, id string) (any, error) {
		calls++
		wire = id
		if method != "gateway.addConversationMember" {
			t.Fatal(method)
		}
		return map[string]any{"id": obj(p)["memberId"]}, nil
	}
	params := map[string]any{"conversationId": "root", "memberId": "member", "agentId": "worker"}
	input := map[string]any{"agentId": "worker"}
	first, e := s.Mutate(ctx, r, "gateway.addConversationMember", params, "save-member", input)
	if e != nil {
		t.Fatal(e)
	}
	if wire == "save-member" || wire == "" {
		t.Fatal("public ID used without account scope")
	}
	second, e := s.Mutate(ctx, r, "gateway.addConversationMember", params, "save-member", input)
	if e != nil || obj(first)["id"] != obj(second)["id"] || calls != 1 {
		t.Fatal(first, second, e, calls)
	}
	_, e = s.Mutate(ctx, r, "gateway.addConversationMember", params, "save-member", map[string]any{"agentId": "different"})
	expectBusinessCode(t, e, "CONFLICT")
	receipt, e := s.CommandReceipt(ctx, m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ClientCommandID: "save-member", ConversationID: "root"})
	if e != nil || receipt.State != "succeeded" || obj(receipt.Result)["memberId"] != "member" {
		t.Fatal(receipt, e)
	}
	_, e = s.CommandReceipt(ctx, m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ClientCommandID: "save-member", ConversationID: "other"})
	expectBusinessCode(t, e, "FORBIDDEN")
	// A new Service instance has no process-local operation cache but reuses the durable database.
	reopened := NewService(nil, s.db, s.logger)
	defer reopened.cancel()
	reopened.state = s.state
	copy := *target
	reopened.targets[copy.RuntimeID] = &copy
	reopened.directory[copy.RuntimeID] = &copy
	reopened.directoryAt = time.Now()
	reopened.request = s.request
	if _, e = reopened.Mutate(ctx, r, "gateway.addConversationMember", params, "save-member", input); e != nil || calls != 1 {
		t.Fatal("reopen replay", e, calls)
	}
	// Another account using the same public ID has a different transport key and receipt scope.
	reopened.state = s.db.State("other-account")
	if _, e = reopened.Mutate(ctx, r, "gateway.addConversationMember", params, "save-member", input); e != nil || calls != 2 {
		t.Fatal("account scope", e, calls)
	}
}
func TestConcurrentMutationSingleFlightAndPendingReceipt(t *testing.T) {
	s, _ := webService(t)
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	s.request = func(context.Context, *Target, string, any, string) (any, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		<-release
		return map[string]any{}, nil
	}
	r := ref("runtime", "root")
	params := map[string]any{"conversationId": "root", "pinned": true}
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, e := s.Mutate(context.Background(), r, "gateway.updateSession", params, "pin", params)
			errs <- e
		}()
	}
	<-started
	receipt, e := s.CommandReceipt(context.Background(), m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ClientCommandID: "pin"})
	if e != nil || receipt.State != "pending" {
		t.Fatal(receipt, e)
	}
	close(release)
	wg.Wait()
	close(errs)
	for e := range errs {
		if e != nil {
			t.Fatal(e)
		}
	}
	if calls.Load() != 1 {
		t.Fatal(calls.Load())
	}
}
func TestUnknownMutationRecoversOriginalRelayResultWithoutResending(t *testing.T) {
	s, target := webService(t)
	r := ref("runtime", "root")
	calls := 0
	wire := ""
	s.request = func(_ context.Context, _ *Target, _ string, _ any, id string) (any, error) {
		calls++
		wire = id
		return nil, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	params := map[string]any{"memberId": "member"}
	_, e := s.Mutate(context.Background(), r, "gateway.addConversationMember", params, "lost", params)
	expectBusinessCode(t, e, "OUTCOME_UNKNOWN")
	_, e = s.Mutate(context.Background(), r, "gateway.addConversationMember", params, "lost", params)
	expectBusinessCode(t, e, "OUTCOME_UNKNOWN")
	if calls != 1 {
		t.Fatal("uncertain write replayed")
	}
	s.lookupRequest = func(_ context.Context, id string) (*sdk.RelayRequestState, error) {
		if id != wire {
			t.Fatal(id, wire)
		}
		body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": wire, "result": map[string]any{"id": "member"}})
		value, e := Remarshal[sdk.RelayRequestState](map[string]any{"RequestID": wire, "Lookup": "found", "Result": map[string]any{"RequestID": wire, "SenderUserID": target.Machine, "Status": "completed", "Data": json.RawMessage(body)}})
		return &value, e
	}
	receipt, e := s.CommandReceipt(context.Background(), m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ClientCommandID: "lost"})
	if e != nil || receipt.State != "succeeded" || obj(receipt.Result)["memberId"] != "member" || calls != 1 {
		t.Fatal(receipt, e, calls)
	}
	if _, e = s.Mutate(context.Background(), r, "gateway.addConversationMember", params, "lost", params); e != nil || calls != 1 {
		t.Fatal(e, calls)
	}
}
func TestMutationStorageFailureAndAuthorizationRotation(t *testing.T) {
	t.Run("storage-before-send", func(t *testing.T) {
		s, _ := webService(t)
		_ = s.db.Close()
		calls := 0
		s.request = func(context.Context, *Target, string, any, string) (any, error) { calls++; return nil, nil }
		_, e := s.Mutate(context.Background(), ref("runtime", "root"), "gateway.updateSession", map[string]any{}, "pin", map[string]any{})
		expectBusinessCode(t, e, "STORAGE_UNAVAILABLE")
		if calls != 0 {
			t.Fatal("write before intent persisted")
		}
	})
	t.Run("rotation", func(t *testing.T) {
		s, _ := webService(t)
		s.request = func(context.Context, *Target, string, any, string) (any, error) {
			s.mu.Lock()
			delete(s.directory, "runtime")
			s.mu.Unlock()
			return map[string]any{}, nil
		}
		_, e := s.Mutate(context.Background(), ref("runtime", "root"), "gateway.updateSession", map[string]any{}, "pin", map[string]any{})
		expectBusinessCode(t, e, "FORBIDDEN")
	})
}
func TestInteractionRecoveryUsesExactPendingOwnerAndCatalogAlias(t *testing.T) {
	s, target := webService(t)
	target.Agents = []any{map[string]any{"id": "worker", "type": "acp"}}
	ctx := context.Background()
	rows := []Row{conversationRow("1", "demo"), row("2", "turn", map[string]any{"op": "upsert", "conversation_id": "child", "root_conversation_id": "root", "turn_id": "turn", "agent_id": "worker", "status": "active"}), row("3", "permission", map[string]any{"op": "upsert", "conversation_id": "child", "root_conversation_id": "root", "turn_id": "turn", "permission_id": "question", "kind": "question", "agent_id": "acp", "lifecycle_status": "pending"})}
	for _, r := range rows {
		if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
			t.Fatal(e)
		}
	}
	s.request = func(_ context.Context, _ *Target, method string, params any, _ string) (any, error) {
		if method != "gateway.listPendingInteractions" || obj(params)["conversationId"] != "child" {
			t.Fatal(method, params)
		}
		return []any{map[string]any{"id": "foreign", "conversationId": "other", "interactionType": "question"}, map[string]any{"id": "question", "conversationId": "child", "turnId": "turn", "interactionType": "question", "questions": []any{map[string]any{"id": "color", "question": "Color?", "options": []any{"Red", "Blue"}}}}}, nil
	}
	out, e := s.RefreshInteractions(ctx, ref("runtime", "root"))
	if e != nil || out.Recovered != 1 {
		t.Fatal(out, e)
	}
	v, e := s.View(ctx, "runtime")
	if e != nil || len(v.Interactions) != 1 {
		t.Fatal(v, e)
	}
	q := v.Interactions[0].Value
	if q.AgentID != "worker" || q.OwnerConversationID != "child" || q.WriteVersion == "" || len(q.Questions) != 1 || q.Questions[0].MaxSelections == nil || *q.Questions[0].MaxSelections != 1 {
		t.Fatal(q)
	}
	deleted := row("4", "conversation", map[string]any{"op": "delete", "conversation_id": "root"})
	deleted.EntityKey = rows[0].EntityKey
	if e = s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: deleted}, nil); e != nil {
		t.Fatal(e)
	}
	v, e = s.View(ctx, "runtime")
	if e != nil || len(v.Interactions) != 0 {
		t.Fatal("recovered detail resurrected deleted scope", v.Interactions, e)
	}
}
func TestPrepareCommittedDraftAttachmentUsesReplicaOwnership(t *testing.T) {
	s, target := webService(t)
	ctx := context.Background()
	for _, r := range []Row{conversationRow("1", "demo"), row("2", "attachment", map[string]any{"op": "upsert", "conversation_id": "root", "attachment_id": "committed"})} {
		if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
			t.Fatal(e)
		}
	}
	calls := 0
	s.request = func(_ context.Context, _ *Target, method string, p any, _ string) (any, error) {
		calls++
		if method != "gateway.prepareAttachmentsForTurn" {
			t.Fatal("committed attachment was recommitted", method)
		}
		return []any{map[string]any{"type": "text", "text": "hello"}, map[string]any{"type": "inline_text", "attachmentId": "committed"}}, nil
	}
	r := m.SendRequest{ConversationRef: ref("runtime", "root"), Text: "hello", AttachmentIDs: []string{"committed"}}
	if _, e := s.PrepareAttachments(ctx, r); e != nil {
		t.Fatal(e)
	}
	r.ConversationID = "other"
	_, e := s.PrepareAttachments(ctx, r)
	expectBusinessCode(t, e, "NOT_FOUND")
	if calls != 1 {
		t.Fatal("cross-scope preparation dispatched")
	}
}
func TestPreparedMutationDoesNotRepeatAttachmentOrPreflight(t *testing.T) {
	s, _ := webService(t)
	prepared, calls := 0, 0
	r := ref("runtime", "root")
	s.request = func(_ context.Context, _ *Target, _ string, p any, id string) (any, error) {
		calls++
		if obj(p)["idempotencyKey"] != id || obj(p)["clientUserMessageId"] != id {
			t.Fatal("wire idempotency identity drift", p, id)
		}
		return map[string]any{"turnId": "turn", "messageId": "message"}, nil
	}
	prepare := func(context.Context) (any, error) {
		prepared++
		return map[string]any{"prompt": "secret prompt", "idempotencyKey": "ignored"}, nil
	}
	input := map[string]any{"text": "secret prompt"}
	for i := 0; i < 2; i++ {
		if _, e := s.Mutate(context.Background(), r, "gateway.sendMessage", prepare, "send-once", input); e != nil {
			t.Fatal(e)
		}
	}
	if prepared != 1 || calls != 1 {
		t.Fatal("preparation repeated", prepared, calls)
	}
	var record operationRecord
	_, e := s.Scope(s.targets["runtime"]).get(context.Background(), "operation/send-once", &record)
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(record)
	if string(raw) == "" || strings.Contains(string(raw), "secret prompt") {
		t.Fatal("operation retained message body")
	}
}
func TestDraftStageUsesDurableHandleAndStableUploadIdentity(t *testing.T) {
	s, _ := webService(t)
	keys := []string{}
	s.request = func(_ context.Context, _ *Target, method string, value any, _ string) (any, error) {
		p := obj(value)
		if method != "gateway.stageAttachmentRemote" || p["draftId"] != "draft" || p["conversationId"] != "" {
			t.Fatal(method, p)
		}
		keys = append(keys, text(p["idempotencyKey"]))
		return map[string]any{"staged": map[string]any{"draftId": "draft", "status": "ready", "attachment": map[string]any{"id": "file", "name": "file.txt", "mime": "text/plain", "size": 3, "kind": "text"}}, "transfer": map[string]any{"state": "ready"}}, nil
	}
	r := m.StageDraftAttachmentRequest{DraftRef: m.DraftRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, DraftID: "draft"}, Data: []byte("abc"), Name: "file.txt", UploadID: "upload"}
	for i := 0; i < 2; i++ {
		out, e := s.StageDraftAttachment(context.Background(), r)
		if e != nil || out.Mime != "text/plain" || out.AttachmentID != "file" {
			t.Fatal(out, e)
		}
	}
	if keys[0] != keys[1] || keys[0] == "upload" || len(s.uploads) != 0 {
		t.Fatal(keys, s.uploads)
	}
}
func TestMutationReceiptQuotaFailsClosedWithoutDroppingHistory(t *testing.T) {
	s, _ := webService(t)
	if e := s.state.save(context.Background(), "operation-count", 10000); e != nil {
		t.Fatal(e)
	}
	calls := 0
	s.request = func(context.Context, *Target, string, any, string) (any, error) {
		calls++
		return map[string]any{}, nil
	}
	_, e := s.Mutate(context.Background(), ref("runtime", "root"), "gateway.updateSession", map[string]any{}, "new", map[string]any{})
	expectBusinessCode(t, e, "STORAGE_UNAVAILABLE")
	if calls != 0 {
		t.Fatal("quota failure sent write")
	}
}
func TestExecutionCancelRetainsOneRuntimeGrant(t *testing.T) {
	for _, rotate := range []bool{false, true} {
		t.Run(fmt.Sprint(rotate), func(t *testing.T) {
			s, target := webService(t)
			ref := ref("runtime", "root")
			response := map[string]any{"conversation": map[string]any{"id": "root", "conversationRole": "group"}, "turns": []any{}, "coordinatorConversationId": "coord", "groupActiveChildren": []any{map[string]any{"parentConversationId": "root", "conversationRole": "child", "conversationId": "child", "turnId": "turn", "memberId": "member"}}}
			snapshot, e := ExecutionSnapshot(response, ref)
			if e != nil {
				t.Fatal(e)
			}
			calls := 0
			s.request = func(_ context.Context, grant *Target, method string, p any, _ string) (any, error) {
				calls++
				if grant != target {
					t.Fatal("new authorization grant consumed old execution")
				}
				if method == "gateway.getSession" {
					if rotate {
						s.mu.Lock()
						copy := *target
						copy.Installation = "new-installation"
						s.targets["runtime"] = &copy
						s.mu.Unlock()
					}
					return response, nil
				}
				if obj(p)["conversationId"] != "child" || obj(p)["turnId"] != "turn" {
					t.Fatal(p)
				}
				return map[string]any{"cancelled": true}, nil
			}
			req := m.CancelExecutionRequest{ConversationRef: ref, ExecutionID: snapshot.Executions[0].ExecutionID, ExpectedVersion: snapshot.Executions[0].Revision}
			out, e := s.CancelExecution(context.Background(), req)
			if rotate {
				expectBusinessCode(t, e, "FORBIDDEN")
				if calls != 1 {
					t.Fatal("cancel escaped stale grant")
				}
			} else if e != nil || calls != 2 || out.State != "cancelled" {
				t.Fatal(out, e, calls)
			}
		})
	}
}
