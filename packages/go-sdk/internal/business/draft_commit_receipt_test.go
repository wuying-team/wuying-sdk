package business

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	m "github.com/aliyun/wuying-sdk-go/model"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Actual Service RPC/prepare/operation path, with controlled RPC port and the real replica DB.
// No Client HTTP/WS or cloud positive is claimed; the public manager reaches this same Call path.
func TestExplicitDraftCommitCanPrepareBeforeReplicaAttachmentArrives(t *testing.T) {
	s, target := webService(t)
	ctx := context.Background()
	r := ref("runtime", "root")
	if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("1", "owned")}, nil); e != nil {
		t.Fatal(e)
	}
	counts := map[string]int{}
	s.request = func(_ context.Context, _ *Target, method string, p any, _ string) (any, error) {
		counts[method]++
		switch method {
		case "gateway.stageAttachmentRemote":
			return map[string]any{"staged": map[string]any{"draftId": "draft", "status": "ready", "attachment": map[string]any{"id": "staged", "name": "file.txt", "mime": "text/plain", "kind": "text", "size": 3}}, "transfer": map[string]any{"state": "ready"}}, nil
		case "gateway.commitDraftAttachments":
			return []any{map[string]any{"id": "formal", "name": "file.txt", "mime": "text/plain", "kind": "text", "size": 3}}, nil
		case "gateway.prepareAttachmentsForTurn":
			parts := obj(p)["parts"].([]map[string]any)
			if parts[1]["attachmentId"] != "formal" || parts[1]["name"] != "file.txt" {
				t.Fatal("formal original receipt not consumed")
			}
			return []any{map[string]any{"type": "text", "text": "hello"}, map[string]any{"type": "inline_text", "attachmentId": "formal"}}, nil
		case "gateway.sendMessage":
			return map[string]any{"turnId": "original-turn", "clientMessageId": "native-input", "messageId": "original-input"}, nil
		default:
			t.Fatal("unexpected RPC", method)
			return nil, nil
		}
	}
	staged, e := s.StageDraftAttachment(ctx, m.StageDraftAttachmentRequest{DraftRef: m.DraftRef{RuntimeRef: r.RuntimeRef, DraftID: "draft"}, Data: []byte("abc"), Name: "file.txt", Mime: "text/plain", UploadID: "original-upload"})
	if e != nil {
		t.Fatal(e)
	}
	if staged.AttachmentID != "staged" {
		t.Fatal(staged)
	}
	if _, e = s.Call(ctx, r, "gateway.commitDraftAttachments", map[string]any{"conversationId": "root", "draftId": "draft", "attachmentIds": []string{"staged"}}); e != nil {
		t.Fatal(e)
	}
	request := m.SendRequest{ConversationRef: r, Text: "hello", AttachmentIDs: []string{"formal"}}
	prepare := func(c context.Context) (any, error) {
		parts, e := s.PrepareAttachments(c, request)
		if e != nil {
			return nil, e
		}
		parts["conversationId"] = "root"
		return parts, nil
	}
	if _, e = s.Mutate(ctx, r, "gateway.sendMessage", prepare, "original-caller", request); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Mutate(ctx, r, "gateway.sendMessage", prepare, "original-caller", request); e != nil {
		t.Fatal(e)
	}
	if counts["gateway.stageAttachmentRemote"] != 1 || counts["gateway.commitDraftAttachments"] != 1 || counts["gateway.prepareAttachmentsForTurn"] != 1 || counts["gateway.sendMessage"] != 1 {
		t.Fatal(counts)
	}
}

func TestExplicitDraftCommitReceiptNeverGrantsForeignOrRetiredScope(t *testing.T) {
	for _, variant := range []string{"foreign-conversation", "changed-installation", "changed-session", "after-acceptance"} {
		t.Run(variant, func(t *testing.T) {
			s, target := webService(t)
			r := ref("runtime", "root")
			calls := 0
			s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
				calls++
				if method != "gateway.commitDraftAttachments" {
					t.Fatal("ownership failure must not dispatch", method)
				}
				return []any{map[string]any{"id": "formal", "kind": "text"}}, nil
			}
			if _, e := s.Call(context.Background(), r, "gateway.commitDraftAttachments", map[string]any{"conversationId": "root", "draftId": "draft", "attachmentIds": []string{"staged"}}); e != nil {
				t.Fatal(e)
			}
			if variant == "foreign-conversation" {
				r.ConversationID = "foreign"
			}
			if variant == "after-acceptance" {
				s.AttachmentsAccepted(m.SendRequest{ConversationRef: r, AttachmentIDs: []string{"formal"}})
			}
			if variant == "changed-installation" || variant == "changed-session" {
				next := *target
				if variant == "changed-installation" {
					next.Installation = "next-installation"
				} else {
					next.Session = "next-session"
				}
				s.targets["runtime"] = &next
				s.directory["runtime"] = &next
			}
			_, e := s.PrepareAttachments(context.Background(), m.SendRequest{ConversationRef: r, Text: "hello", AttachmentIDs: []string{"formal"}})
			expectBusinessCode(t, e, "NOT_FOUND")
			if calls != 1 {
				t.Fatal("replayed commit or foreign prepare", calls)
			}
		})
	}
}
func TestExplicitDraftCommitRejectsWholeMalformedGroupWithoutPartialBinding(t *testing.T) {
	valid := func(id string) map[string]any {
		return map[string]any{"id": id, "kind": "text", "name": "file.txt", "mime": "text/plain", "size": 3}
	}
	for _, variant := range []string{"nil", "missing", "duplicate", "partial", "boolean-size", "negative-size", "wrong-count", "wrong-conversation", "numeric-id"} {
		t.Run(variant, func(t *testing.T) {
			s, _ := webService(t)
			r := ref("runtime", "root")
			params := map[string]any{"conversationId": "root", "draftId": "draft", "attachmentIds": []string{"staged"}}
			var result any = []any{valid("formal")}
			switch variant {
			case "nil":
				result = nil
			case "missing":
				result = []any{map[string]any{"id": "formal"}}
			case "duplicate":
				params["attachmentIds"] = []string{"a", "b"}
				result = []any{valid("formal"), valid("formal")}
			case "partial":
				params["attachmentIds"] = []string{"a", "b"}
				result = []any{valid("formal"), valid("")}
			case "boolean-size":
				v := valid("formal")
				v["size"] = true
				result = []any{v}
			case "negative-size":
				v := valid("formal")
				v["size"] = -1
				result = []any{v}
			case "wrong-count":
				params["attachmentIds"] = []string{"a", "b"}
			case "numeric-id":
				v := valid("formal")
				v["id"] = 7
				result = []any{v}
			case "wrong-conversation":
				params["conversationId"] = "foreign"
			}
			calls := 0
			s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
				calls++
				if method != "gateway.commitDraftAttachments" {
					t.Fatal(method)
				}
				return result, nil
			}
			_, e := s.Call(context.Background(), r, "gateway.commitDraftAttachments", params)
			var b *m.BusinessError
			if !errors.As(e, &b) || b.Code != "PROTOCOL_ERROR" || b.Outcome != "unknown" || b.TraceID == "" {
				t.Fatal(e)
			}
			if len(s.uploads) != 0 || calls != 1 {
				t.Fatal("partial binding or replay", len(s.uploads), calls)
			}
		})
	}
}
func TestExplicitDraftCommitFailureOrLateTargetDoesNotRegisterReceipt(t *testing.T) {
	for _, variant := range []string{"unknown", "confirmed-rejection", "retired-target", "cancelled-context"} {
		t.Run(variant, func(t *testing.T) {
			s, target := webService(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			calls := 0
			s.request = func(_ context.Context, _ *Target, _ string, _ any, _ string) (any, error) {
				calls++
				if variant == "cancelled-context" {
					cancel()
					return []any{map[string]any{"id": "formal", "kind": "text"}}, nil
				}
				if variant == "retired-target" {
					next := *target
					next.Session = "next"
					s.targets["runtime"] = &next
					s.directory["runtime"] = &next
					return []any{map[string]any{"id": "formal", "kind": "text"}}, nil
				}
				if variant == "unknown" {
					return nil, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
				}
				return nil, m.NewBusinessError("BUSINESS_REJECTED", "confirmed")
			}
			_, e := s.Call(ctx, ref("runtime", "root"), "gateway.commitDraftAttachments", map[string]any{"conversationId": "root", "draftId": "draft", "attachmentIds": []string{"staged"}})
			var businessError *m.BusinessError
			if !errors.As(e, &businessError) || (variant != "confirmed-rejection" && businessError.Outcome != "unknown") || calls != 1 || len(s.uploads) != 0 {
				t.Fatal(e, calls, len(s.uploads))
			}
		})
	}
}
func TestExplicitDraftCommitBindingBudgetAndOriginalStagedReplacement(t *testing.T) {
	for _, replace := range []bool{false, true} {
		t.Run(fmt.Sprint(replace), func(t *testing.T) {
			s, target := webService(t)
			s.uploads = map[string]*upload{}
			for i := 0; i < 128; i++ {
				id := fmt.Sprintf("staged-%d", i)
				s.uploads[id] = &upload{Runtime: "runtime", Installation: target.Installation, Session: target.Session, Conversation: "root", Draft: "draft", Ref: map[string]any{"id": id}}
			}
			s.request = func(_ context.Context, _ *Target, _ string, _ any, _ string) (any, error) {
				return []any{map[string]any{"id": "formal", "kind": "text"}}, nil
			}
			id := "unrelated-staged"
			if replace {
				id = "staged-0"
			}
			_, e := s.Call(context.Background(), ref("runtime", "root"), "gateway.commitDraftAttachments", map[string]any{"conversationId": "root", "draftId": "draft", "attachmentIds": []string{id}})
			if replace {
				if e != nil || s.uploads["formal"] == nil || !s.uploads["formal"].Committed || s.uploads[id] != nil || len(s.uploads) != 128 {
					t.Fatal(e, len(s.uploads))
				}
			} else {
				var b *m.BusinessError
				if !errors.As(e, &b) || b.Outcome != "unknown" || s.uploads["formal"] != nil || len(s.uploads) != 128 {
					t.Fatal(e, len(s.uploads))
				}
			}
		})
	}
}

func TestOriginalAutomaticAttachmentCommitUsesItsExistingLockedBinding(t *testing.T) {
	s, target := webService(t)
	ctx := context.Background()
	r := ref("runtime", "root")
	counts := map[string]int{}
	if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("1", "owned")}, nil); e != nil {
		t.Fatal(e)
	}
	s.request = func(_ context.Context, _ *Target, method string, p any, _ string) (any, error) {
		counts[method]++
		switch method {
		case "gateway.stageAttachmentRemote":
			return map[string]any{"staged": map[string]any{"draftId": obj(p)["draftId"], "status": "ready", "attachment": map[string]any{"id": "staged", "name": "file.txt", "mime": "text/plain", "kind": "text", "size": json.Number("3")}}, "transfer": map[string]any{"state": "ready"}}, nil
		case "gateway.commitDraftAttachments":
			return []any{map[string]any{"id": "formal", "name": "file.txt", "mime": "text/plain", "kind": "text", "size": json.Number("3")}}, nil
		case "gateway.prepareAttachmentsForTurn":
			parts := obj(p)["parts"].([]map[string]any)
			if parts[1]["attachmentId"] != "formal" {
				t.Fatal("formal receipt not used")
			}
			return []any{map[string]any{"type": "text", "text": "hello"}, map[string]any{"type": "inline_text", "attachmentId": "formal"}}, nil
		default:
			t.Fatal(method)
			return nil, nil
		}
	}
	staged, e := s.StageAttachment(ctx, m.StageAttachmentRequest{ConversationRef: r, Data: []byte("abc"), Name: "file.txt", Mime: "text/plain"})
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.PrepareAttachments(ctx, m.SendRequest{ConversationRef: r, Text: "hello", AttachmentIDs: []string{staged.AttachmentID}}); e != nil {
		t.Fatal(e)
	}
	if counts["gateway.stageAttachmentRemote"] != 1 || counts["gateway.commitDraftAttachments"] != 1 || counts["gateway.prepareAttachmentsForTurn"] != 1 || !s.uploads[staged.AttachmentID].Committed {
		t.Fatal(counts)
	}
}

func TestExplicitDraftCommitCancelledWhileWaitingForOriginalUploadOwner(t *testing.T) {
	s, _ := webService(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.uploadMu.Lock()
	locked := true
	defer func() {
		if locked {
			s.uploadMu.Unlock()
		}
	}()
	accepted := make(chan struct{})
	done := make(chan error, 1)
	s.request = func(context.Context, *Target, string, any, string) (any, error) {
		close(accepted)
		return []any{map[string]any{"id": "formal", "kind": "text"}}, nil
	}
	go func() {
		_, e := s.Call(ctx, ref("runtime", "root"), "gateway.commitDraftAttachments", map[string]any{"conversationId": "root", "draftId": "draft", "attachmentIds": []string{"staged"}})
		done <- e
	}()
	<-accepted
	found := false
	for end := time.Now().Add(time.Second); time.Now().Before(end); {
		b := make([]byte, 1<<20)
		n := runtime.Stack(b, true)
		if strings.Contains(string(b[:n]), "(*Service).rememberDraftCommit") {
			found = true
			break
		}
		runtime.Gosched()
	}
	if !found {
		t.Fatal("did not reach original receipt owner wait")
	}
	cancel()
	s.uploadMu.Unlock()
	locked = false
	e := <-done
	var b *m.BusinessError
	if !errors.As(e, &b) || b.Outcome != "unknown" || b.TraceID == "" || len(s.uploads) != 0 {
		t.Fatalf("accepted commit cancelled during owner wait: error=%v bindings=%d; want unknown original trace and zero adopted receipts", e, len(s.uploads))
	}
}
