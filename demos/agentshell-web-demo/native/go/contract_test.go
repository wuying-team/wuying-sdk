package business

import (
	"context"
	"encoding/json"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strconv"
	"testing"
)

func TestNativeQuestionDeadlineDelegatesToGateway(t *testing.T) {
	for _, tc := range []struct {
		name, kind, state string
		stale, sent       bool
	}{
		{"pending question", "question", "pending", false, true},
		{"pre-epoch question", "question", "pending", false, false},
		{"expired approval", "permission", "pending", false, false},
		{"stale question", "question", "pending", true, false},
		{"resolved question", "question", "resolved", false, false},
		{"expired question", "question", "expired", false, false},
		{"unknown question", "question", "unknown", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, target := webService(t)
			ctx := context.Background()
			props := map[string]any{"id": "request", "kind": tc.kind, "expiresAtMs": 1, "questions": []any{map[string]any{"id": "q", "question": "Fixture?", "options": []string{"A"}}}, "options": []string{"allow-once"}}
			if tc.name == "pre-epoch question" {
				props["expiresAtMs"] = "1960-01-01T00:00:00Z"
			}
			payload := map[string]any{"conversation_id": "root", "run_id": "run", "agent_id": "agent", "sequence": "1", "visibility": "public", "frame_type": "CUSTOM", "body": map[string]any{"type": "CUSTOM", "name": "interaction.requested", "value": props}}
			raw, _ := json.Marshal(payload)
			for _, r := range []Row{conversationRow("1", "fixture"), row("2", "turn", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "status": "active"}), row("3", "permission", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "permission_id": "request", "kind": tc.kind, "agent_id": "agent", "lifecycle_status": tc.state}), {ID: "4", Source: "hub", DataType: "hub_frame", EntityKey: "request", Payload: string(raw), RootConversationID: "root"}} {
				if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
					t.Fatal(e)
				}
			}
			view, e := s.View(ctx, "runtime")
			if e != nil || len(view.Interactions) != 1 {
				t.Fatal(view, e)
			}
			i := view.Interactions[0].Value
			version := i.WriteVersion
			if tc.stale {
				version = "stale"
			}
			calls := 0
			s.request = func(_ context.Context, _ *Target, method string, p any, _ string) (any, error) {
				calls++
				if method != "gateway.respondInteraction" || obj(p)["questionId"] != "request" || obj(p)["turnId"] != "run" {
					t.Fatal(method, p)
				}
				return map[string]any{"interactionId": "request", "status": "replied"}, nil
			}
			answer := &m.QuestionRequest{}
			answer.Answer.Answers = []m.QuestionAnswer{{QuestionID: "q", OptionIDs: []string{"A"}}}
			_, e = s.RespondInteraction(ctx, ref("runtime", "root"), "request", version, tc.kind, "allow-once", answer)
			if tc.sent {
				if e != nil || calls != 1 {
					t.Fatal(e, calls)
				}
			} else {
				expectBusinessCode(t, e, "CONFLICT")
				if calls != 0 {
					t.Fatal("blocked response dispatched")
				}
			}
		})
	}
}

func TestNativeInteractionCarriesInlineDisplayWithoutPendingRPC(t *testing.T) {
	s, target := webService(t)
	ctx := context.Background()
	props := map[string]any{"id": "request", "kind": "permission", "title": "exec_command", "command": "Write-Output FIXTURE", "options": []string{"allow-once", "deny"}, "metadata": map[string]any{"privateGrant": "discard", "request": map[string]any{"intent": map[string]any{"toolName": "exec_command", "arguments": map[string]any{"cmd": "Write-Output FIXTURE"}}}}}
	payload := map[string]any{"conversation_id": "root", "run_id": "run", "agent_id": "agent", "sequence": "1", "visibility": "public", "frame_type": "CUSTOM", "body": map[string]any{"type": "CUSTOM", "name": "interaction.requested", "value": props}}
	encoded, _ := json.Marshal(payload)
	for _, r := range []Row{conversationRow("1", "fixture"), row("2", "turn", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "status": "active"}), row("3", "permission", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "permission_id": "request", "kind": "permission", "agent_id": "agent", "lifecycle_status": "pending"}), {ID: "4", Source: "hub", DataType: "hub_frame", EntityKey: "request", Payload: string(encoded), RootConversationID: "root"}} {
		if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
			t.Fatal(e)
		}
	}
	view, e := s.View(ctx, "runtime")
	if e != nil || len(view.Interactions) != 1 {
		t.Fatal(view, e)
	}
	d := view.Interactions[0].Value.DisplayDetails
	if d["id"] != "request" || d["conversationId"] != "root" || d["turnId"] != "run" || d["command"] != "Write-Output FIXTURE" || obj(d["metadata"])["privateGrant"] != nil {
		t.Fatal("inline display identity or whitelist lost")
	}
}

func TestNativePendingApprovalDisplayUsesOnlyOwnerRequestSections(t *testing.T) {
	input := map[string]any{"id": "p", "conversationId": "owner", "turnId": "turn", "interactionType": "approval", "command": "Write-Output FIXTURE", "approvalArguments": map[string]any{"cmd": "Write-Output FIXTURE"}, "privateGrant": "discard", "lookup": map[string]any{"privateGrant": "discard", "request": map[string]any{"privateGrant": "discard", "intent": map[string]any{"toolName": "exec_command", "arguments": map[string]any{"cmd": "Write-Output FIXTURE"}, "sessionScope": map[string]any{"description": map[string]any{"zh": "same scope"}, "privateGrant": "discard"}}, "evaluation": map[string]any{"risk": "medium", "privateGrant": "discard"}}}}
	obj(input["lookup"])["review"] = map[string]any{"decision": "ask"}
	result := array(nativePublicRead("pendingInteractionSnapshot", []any{input}, nil))
	if len(result) != 1 {
		t.Fatal(result)
	}
	r := obj(result[0])
	if obj(r["approvalReview"])["decision"] != "ask" {
		t.Fatal("lookup review lost")
	}
	if r["command"] != "Write-Output FIXTURE" || r["lookup"] != nil || r["privateGrant"] != nil {
		t.Fatal("missing or private display field")
	}
	request := obj(r["approvalRequest"])
	if request["privateGrant"] != nil || obj(request["evaluation"])["privateGrant"] != nil || obj(obj(request["intent"])["sessionScope"])["privateGrant"] != nil {
		t.Fatal("private approval request field leaked")
	}
	if obj(request["intent"])["toolName"] != "exec_command" || obj(request["evaluation"])["risk"] != "medium" {
		t.Fatal("owner display sections lost")
	}
	normalized := nativeInlineApproval(map[string]any{"approvalRequest": request, "metadata": "{\"command\":\"Write-Output FIXTURE\",\"privateGrant\":\"discard\"}"}, "p", "owner", "turn")
	if obj(obj(normalized["approvalRequest"])["intent"])["toolName"] != "exec_command" || obj(normalized["metadata"])["command"] != "Write-Output FIXTURE" || obj(normalized["metadata"])["privateGrant"] != nil {
		t.Fatal("normalized or encoded inline display lost")
	}
}

func TestNativeReadOwnerRejectsForeignAndAliasConflict(t *testing.T) {
	r := m.NativeContractRequest{ConversationRef: ref("runtime", "a"), Kind: "conversationHistorySnapshot", Params: map[string]any{"includeArtifacts": false, "includeFileSnapshots": false}}
	good := map[string]any{"session": map[string]any{"conversation": map[string]any{"id": "a"}, "turns": []any{map[string]any{"id": "t", "conversationId": "a"}}}}
	if e := nativeReadOwner(r, good); e != nil {
		t.Fatal(e)
	}
	obj(obj(good["session"])["conversation"])["id"] = "foreign"
	expectBusinessCode(t, nativeReadOwner(r, good), "PROTOCOL_ERROR")
	obj(obj(good["session"])["conversation"])["id"] = "a"
	obj(array(obj(good["session"])["turns"])[0])["ConversationID"] = "foreign"
	expectBusinessCode(t, nativeReadOwner(r, good), "PROTOCOL_ERROR")
	r.Kind = "pendingInteractionSnapshot"
	expectBusinessCode(t, nativeReadOwner(r, []any{map[string]any{"id": "p", "conversationId": "b", "turnId": "t", "interactionType": "approval"}}), "PROTOCOL_ERROR")
	r.Kind = "nativeAttachmentPreview"
	r.Params["attachmentId"] = "a"
	expectBusinessCode(t, nativeReadOwner(r, map[string]any{"attachmentId": "b", "text": "foreign-body"}), "PROTOCOL_ERROR")
}
func TestNativePublicResourceDropsOwnerPrivateFields(t *testing.T) {
	r := m.NativeContractRequest{Kind: "workspaceFiles", Params: map[string]any{"operation": "tree"}}
	v, e := nativePublicResource(r, map[string]any{"workspace": "w", "truncated": false, "privateToken": "no", "entries": []any{map[string]any{"name": "file", "kind": "file", "relativePath": "file", "privateToken": "no"}}})
	if e != nil || obj(v)["privateToken"] != nil || obj(array(obj(v)["entries"])[0])["privateToken"] != nil {
		t.Fatal(v, e)
	}
}
func TestNativeReceiptRejectsForeignBeforeSuccess(t *testing.T) {
	s, target := webService(t)
	s.request = func(context.Context, *Target, string, any, string) (any, error) {
		return map[string]any{"conversationId": "foreign", "deleted": true}, nil
	}
	r := m.NativeContractRequest{ConversationRef: ref(target.RuntimeID, "root"), Kind: "conversation.delete", Params: map[string]any{"conversationId": "root"}}
	_, e := s.NativeContractMutate(context.Background(), r, &m.MutationOptions{MutationID: "delete-own"})
	expectBusinessCode(t, e, "PROTOCOL_ERROR")
}
func TestNativeCallerSendIdentityAndReceipt(t *testing.T) {
	s, target := webService(t)
	r := ref(target.RuntimeID, "root")
	s.request = func(_ context.Context, _ *Target, _ string, p any, _ string) (any, error) {
		if obj(p)["clientUserMessageId"] != "caller-message" || obj(p)["turnId"] != "caller-turn" {
			t.Fatal("caller identity lost")
		}
		return map[string]any{"turnId": "caller-turn", "messageId": "answer"}, nil
	}
	v, e := s.Mutate(context.Background(), r, "gateway.sendMessage", map[string]any{"conversationId": "root", "turnId": "caller-turn", "prompt": []any{}}, "send-own", map[string]any{"clientMessageId": "caller-message"})
	if e != nil || obj(v)["clientMessageId"] != "caller-message" {
		t.Fatal(v, e)
	}
	_, e = compactOperationResult(operationRecord{Method: "gateway.sendMessage", TurnID: "caller-turn"}, map[string]any{"turnId": "foreign-turn", "messageId": "answer"})
	expectBusinessCode(t, e, "PROTOCOL_ERROR")
}
func TestNativeUnscopedHistoryRespectsTransportFilter(t *testing.T) {
	s, _, h := historyService(t)
	s.historyTransport = &nativeStrictHistory{historyFixture: h}
	if _, e := s.ResolveConversationRead(context.Background(), m.ConversationReadQuery{ConversationID: "root"}); e != nil {
		t.Fatal(e)
	}
}

type nativeStrictHistory struct{ *historyFixture }

// Identical invariant to the actual transport; the previous fake omitted it.

func (h *nativeStrictHistory) ListVirtualGroupsV1(c context.Context, owner, instance, conversation, cursor string, limit int) (*sdk.VirtualGroupPageV1, error) {
	if owner == "" && conversation != "" {
		return nil, failure("INVALID_ARGUMENT")
	}
	return h.historyFixture.ListVirtualGroupsV1(c, owner, instance, conversation, cursor, limit)
}
func TestNativeItemRedactionOverridesOldSummaryOnlyExactSpan(t *testing.T) {
	bubble := map[string]any{"op": "upsert", "conversation_id": "root", "source_conversation_id": "child", "id": "message", "member_id": "assistant", "turn_id": "turn", "start_item_id": "item", "end_item_id": "item", "execution_status": "completed", "revision": 1, "summary_output_json": map[string]any{"text": "old", "artifacts": []any{map[string]any{"path": "secret.txt", "source_conversation_id": "child"}}}}
	item := map[string]any{"op": "upsert", "conversation_id": "child", "turn_id": "turn", "msg_id": "item", "position": 1, "kind": "assistant_message", "status": "completed", "data_json": map[string]any{"contentRedacted": true}}
	rows := []ArchivedRow{projectTestRow("1", "conversation_message", "root", bubble), projectTestRow("2", "turn_item", "root", item)}
	v, e := Project("runtime", rows)
	if e != nil || len(v.Messages) != 1 || len(v.Messages[0].Blocks) != 0 || v.Messages[0].CommittedSummary["contentRedacted"] != true {
		t.Fatal(v.Messages, e)
	}
	item["turn_id"] = "another"
	rows[1] = projectTestRow("2", "turn_item", "root", item)
	v, e = Project("runtime", rows)
	if e != nil || len(v.Messages[0].Blocks) == 0 {
		t.Fatal("redacted wrong turn", v.Messages, e)
	}
}

type nativeSyncFixture struct {
	attempts int
	failure  error
	state    sdk.GroupSyncState
}

func (f *nativeSyncFixture) SyncGroup(context.Context, string) error {
	f.attempts++
	if f.attempts == 1 {
		return f.failure
	}
	return nil
}
func (f *nativeSyncFixture) GetGroupSyncState(string) (sdk.GroupSyncState, bool) {
	return f.state, true
}
func TestNativeSyncRetriesOnlyExplicitRevisionRace(t *testing.T) {
	f := &nativeSyncFixture{failure: &sdk.AGMessageError{Code: sdk.CodeStaleMemberRevision}, state: sdk.GroupSyncState{State: "ready", MembershipGeneration: 2}}
	s, e := nativeSynchronize(context.Background(), f, "group")
	if e != nil || s.State != "ready" || f.attempts != 2 {
		t.Fatal(s, e, f.attempts)
	}
	f = &nativeSyncFixture{failure: &sdk.AGMessageError{Code: sdk.CodeNotVirtualGroupMember}, state: sdk.GroupSyncState{State: "ready"}}
	_, e = nativeSynchronize(context.Background(), f, "group")
	if e == nil || f.attempts != 1 {
		t.Fatal("retried unauthorized read", e)
	}
	f = &nativeSyncFixture{state: sdk.GroupSyncState{State: "syncing"}}
	_, e = nativeSynchronize(context.Background(), f, "group")
	expectBusinessCode(t, e, "SYNC_NOT_READY")
}

func TestNativeResourceRejectsNestedObjectInScalar(t *testing.T) {
	r := m.NativeContractRequest{Kind: "workspaceFiles", Params: map[string]any{"operation": "tree"}}
	for _, p := range []map[string]any{{"workspace": map[string]any{"privateToken": "secret"}, "truncated": false, "entries": []any{}}, {"workspace": "w", "truncated": false, "entries": []any{map[string]any{"name": map[string]any{"privateToken": "secret"}, "kind": "file", "relativePath": "x"}}}} {
		v, e := nativePublicResource(r, p)
		if e == nil || v != nil {
			t.Fatal("private subtree returned", v, e)
		}
	}
}
func TestNativeDetailRedactionClearsOldArtifacts(t *testing.T) {
	msg := m.Message{ConversationRef: ref("runtime", "root"), MessageID: "bubble", TurnID: "turn", Blocks: []m.Block{{Kind: "text", Text: "old-private"}}, CommittedSummary: map[string]any{"artifacts": []any{map[string]any{"path": "old-private.txt"}}}}
	v, e := BuildPresentation(msg, map[string]any{"messageId": "bubble", "turnId": "turn", "conversationId": "child", "items": []any{map[string]any{"id": "item", "turnId": "turn", "conversationId": "child", "position": "1", "kind": "assistant_message", "status": "completed", "visibility": "customer_visible", "data": map[string]any{"contentRedacted": true}}}}, true, false)
	if e != nil || v.Message.CommittedSummary["contentRedacted"] != true || len(v.Message.Blocks) != 0 {
		t.Fatal(v, e)
	}
}
func TestNativeLateHubCannotRefillExactRedactedStreamingBubble(t *testing.T) {
	bubble := projectTestRow("1", "conversation_message", "root", map[string]any{"conversation_id": "root", "source_conversation_id": "child", "id": "bubble", "turn_id": "turn", "member_id": "assistant", "start_item_id": "child:msg_wire", "end_item_id": "child:msg_wire", "execution_status": "running", "summary_output_json": map[string]any{"text": "old-private"}})
	item := projectTestRow("2", "turn_item", "root", map[string]any{"conversation_id": "child", "turn_id": "turn", "msg_id": "child:msg_wire", "position": "1", "kind": "assistant_message", "status": "completed", "data_json": map[string]any{"id": "msg_wire", "contentRedacted": true}})
	for _, hubID := range []string{"wire", "msg_wire"} {
		rows := []ArchivedRow{bubble, item}
		for i, typ := range []string{"TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END"} {
			raw, _ := json.Marshal(map[string]any{"conversation_id": "child", "presentation_conversation_id": "root", "run_id": "turn", "visibility": "public", "frame_type": typ, "sequence": i + 1, "message_id": hubID, "body": map[string]any{"type": typ, "runId": "turn", "messageId": hubID, "delta": "old-private", "role": "assistant"}})
			rows = append(rows, ArchivedRow{Row: Row{ID: json.Number(strconv.Itoa(i + 3)), Source: "hub", DataType: "hub_frame", EntityKey: strconv.Itoa(i + 3), RootConversationID: "root", TurnID: "turn", Payload: string(raw)}})
		}
		v, e := Project("runtime", rows)
		if e != nil || len(v.Messages) != 1 || len(v.Messages[0].Blocks) != 0 || len(v.Activities) != 0 {
			t.Fatal(v.Messages, v.Activities, e)
		}

		hidden := nativeHiddenHub([]entry{{row: bubble.Row, p: looseObject(bubble.Row.Payload)}, {row: item.Row, p: looseObject(item.Row.Payload)}}, v)
		if hidden[nativeHubKey("root", "child", "turn", "other")] || hidden[nativeHubKey("other-root", "child", "turn", hubID)] || hidden[nativeHubKey("root", "child", "other-turn", hubID)] {
			t.Fatal("unrelated message suppressed")
		}
	}
}

func TestNativeReadinessRetryNeverRetriesBusinessWriteOrAuthorization(t *testing.T) {
	checks, refreshes := 0, 0
	e := nativeRetryReadiness(context.Background(), func() error {
		checks++
		if checks == 1 {
			return failure("SYNC_NOT_READY")
		}
		return nil
	}, func() error { refreshes++; return nil })
	if e != nil || checks != 2 || refreshes != 1 {
		t.Fatal(e, checks, refreshes)
	}
	for _, code := range []string{"FORBIDDEN", "PROTOCOL_ERROR", "OUTCOME_UNKNOWN", "BUSINESS_REJECTED"} {
		checks = 0
		e = nativeRetryReadiness(context.Background(), func() error { checks++; return failure(code) }, func() error { t.Fatal("refreshed after non-readiness failure"); return nil })
		if e == nil || checks != 1 {
			t.Fatal(code, e, checks)
		}
	}
}

func TestNativeAttachmentTimestampMatchesGatewayOwner(t *testing.T) {
	for _, stamp := range []any{"2026-11-08T07:20:33.123456789Z", "2026-11-08T15:20:33+08:00", "0", json.Number("1")} {
		raw, _ := json.Marshal(map[string]any{"op": "upsert", "conversation_id": "root", "attachment_id": "a", "created_at": stamp, "updated_at": stamp})
		p, e := payload(Row{Source: "store", DataType: "attachment", EntityKey: "a", Payload: string(raw)})
		if e != nil {
			t.Fatal(e)
		}
		a, _ := json.Marshal(stamp)
		b, _ := json.Marshal(p["created_at"])
		if string(a) != string(b) {
			t.Fatal("timestamp changed")
		}
	}
	for _, stamp := range []any{"2026-02-31T07:20:33Z", "yesterday", map[string]any{"private": "no"}, "2026-11-08T07:20:33Z\n"} {
		if nativeAttachmentTime(stamp) == nil {
			t.Fatal("invalid attachment timestamp accepted")
		}
	}
	raw, _ := json.Marshal(map[string]any{"op": "upsert", "conversation_id": "root", "created_at": "2026-11-08T07:20:33Z"})
	if _, e := payload(Row{Source: "store", DataType: "conversation", EntityKey: "root", Payload: string(raw)}); e == nil {
		t.Fatal("other owner timestamp contract weakened")
	}
}

func TestNativeNewConversationDirectoryPublicationWaitIsReadOnlyAndFenced(t *testing.T) {
	n := 0
	v, e := nativeWaitConversation(context.Background(), func() (m.GroupSyncState, error) {
		n++
		if n == 1 {
			return m.GroupSyncState{}, failure("NOT_FOUND")
		}
		return m.GroupSyncState{State: "ready"}, nil
	})
	if e != nil || n != 2 || v.State != "ready" {
		t.Fatal(v, e, n)
	}
	for _, code := range []string{"FORBIDDEN", "CONFLICT", "PROTOCOL_ERROR", "OUTCOME_UNKNOWN"} {
		n = 0
		_, e := nativeWaitConversation(context.Background(), func() (m.GroupSyncState, error) { n++; return m.GroupSyncState{}, failure(code) })
		if e == nil || n != 1 {
			t.Fatal(code, e, n)
		}
	}
	c, cancel := context.WithCancel(context.Background())
	cancel()
	_, e = nativeWaitConversation(c, func() (m.GroupSyncState, error) { t.Fatal("read after cancellation"); return m.GroupSyncState{}, nil })
	if e == nil {
		t.Fatal("cancellation lost")
	}
}

func TestNativeReadBindingWaitUsesConfirmedDirectoryResult(t *testing.T) {
	calls := 0
	v, e := nativeWaitRead(context.Background(), func() (m.ConversationReadBinding, error) {
		calls++
		if calls == 1 {
			return m.ConversationReadBinding{}, failure("NOT_FOUND")
		}
		return m.ConversationReadBinding{ConversationReadQuery: m.ConversationReadQuery{RuntimeID: "runtime"}, GroupID: "group"}, nil
	})
	if e != nil || calls != 2 || v.RuntimeID != "runtime" || v.GroupID != "group" {
		t.Fatal(v, e, calls)
	}
}

func TestNativeCanonicalUserAttachmentSurvivesFullProjector(t *testing.T) {
	bubble := projectTestRow("1", "conversation_message", "root", map[string]any{"conversation_id": "root", "source_conversation_id": "root", "id": "bubble", "turn_id": "turn", "member_id": "__user__", "start_item_id": "root:user", "end_item_id": "root:user", "message_sequence": "1", "execution_status": "completed", "summary_output_json": map[string]any{"text": "hello"}})
	item := projectTestRow("2", "user_message", "root", map[string]any{"conversation_id": "root", "root_conversation_id": "root", "turn_id": "turn", "msg_id": "root:user", "position": "1", "kind": "user_message", "status": "completed", "data_json": map[string]any{"messageId": "control", "text": "hello", "inputParts": []any{map[string]any{"type": "text", "text": "hello"}, map[string]any{"type": "attachment", "attachmentId": "a", "name": "fixture.txt", "mime": "text/plain"}}}})
	v, e := Project("runtime", []ArchivedRow{bubble, item})
	if e != nil || len(v.Messages) != 1 || len(v.Messages[0].InputBlocks) != 2 || v.Messages[0].InputBlocks[1].AttachmentID != "a" {
		t.Fatal(v.Messages, e)
	}
}

func TestNativeCommitDraftKeepsFormalMetadataInSameUploadOwner(t *testing.T) {
	s, target := webService(t)
	s.uploads = map[string]*upload{"draft-a": {Runtime: target.RuntimeID, Installation: target.Installation, Session: target.Session, Draft: "draft", Ref: map[string]any{"id": "draft-a", "name": "fixture.txt", "kind": "text", "mime": "text/plain", "size": json.Number("5")}}}
	r := m.DraftAttachmentRequest{DraftRef: m.DraftRef{RuntimeRef: m.RuntimeRef{RuntimeID: target.RuntimeID}, DraftID: "draft"}, ConversationID: "root", AttachmentIDs: []string{"draft-a"}}
	row := map[string]any{"id": "formal-a", "name": "fixture.txt", "kind": "text", "mime": "text/plain", "size": json.Number("5")}
	bad := nativePick(row, "id name kind mime size")
	bad["name"] = "foreign.txt"
	if e := s.nativeKeepCommitted(target, r, []any{bad}); e == nil || s.uploads["formal-a"] != nil || s.uploads["draft-a"] == nil {
		t.Fatal("bad receipt changed upload owner", e)
	}
	if e := s.nativeKeepCommitted(target, r, []any{row}); e != nil {
		t.Fatal(e)
	}
	u := s.uploads["formal-a"]
	if u == nil || !u.Committed || u.Conversation != "root" || u.Ref["name"] != "fixture.txt" || s.uploads["draft-a"] != nil {
		t.Fatal("formal metadata lost", u)
	}
}

func TestNativeCommitDraftFencesRPCGenerationAndUncommittedCollisions(t *testing.T) {
	s, target := webService(t)
	r := m.DraftAttachmentRequest{DraftRef: m.DraftRef{RuntimeRef: m.RuntimeRef{RuntimeID: target.RuntimeID}, DraftID: "draft"}, ConversationID: "root", AttachmentIDs: []string{"draft-a"}}
	row := map[string]any{"id": "formal-a", "name": "fixture.txt", "kind": "text", "mime": "text/plain", "size": json.Number("5")}
	foreign := &upload{Runtime: "foreign", Draft: "other", Ref: map[string]any{"id": "formal-a"}}
	s.uploads = map[string]*upload{"formal-a": foreign}
	if e := s.nativeKeepCommitted(target, r, []any{row}); e == nil || s.uploads["formal-a"] != foreign {
		t.Fatal("foreign uncommitted upload overwritten", e)
	}
	s.uploads = map[string]*upload{}
	calls := 0
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		calls++
		copy := *target
		s.targets[target.RuntimeID] = &copy
		return []any{row}, nil
	}
	_, e := s.NativeCommitDraft(context.Background(), r)
	var b *m.BusinessError
	if calls != 1 || !errors.As(e, &b) || b.Outcome != "unknown" || len(s.uploads) != 0 {
		t.Fatal("late receipt crossed target generation", e, calls)
	}
}
