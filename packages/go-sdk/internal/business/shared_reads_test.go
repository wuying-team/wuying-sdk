package business

import (
	"context"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sync/atomic"
	"testing"
	"time"
)

func TestSharedReadCallerCancellationDoesNotCancelSharedTransport(t *testing.T) {
	s, _ := webService(t)
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	s.request = func(ctx context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-release:
		}
		return map[string]any{"schemaVersion": 1, "conversationId": "root", "state": "unbound"}, nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	first := make(chan error, 1)
	go func() {
		_, e := s.RemoteRead(ctx, ref("runtime", "root"), "messageFiles", map[string]any{"conversationId": "root"})
		first <- e
	}()
	<-started
	second := make(chan error, 1)
	go func() {
		_, e := s.RemoteRead(context.Background(), ref("runtime", "root"), "messageFiles", map[string]any{"conversationId": "root"})
		second <- e
	}()
	deadline := time.After(time.Second)
	for {
		s.readMu.Lock()
		ready := false
		for _, v := range s.reads {
			ready = v.waiters == 2
		}
		s.readMu.Unlock()
		if ready {
			break
		}
		select {
		case <-deadline:
			t.Fatal("second waiter did not attach")
		case <-time.After(time.Millisecond):
		}
	}
	cancel()
	if e := <-first; e == nil {
		t.Fatal("cancelled waiter succeeded")
	}
	close(release)
	if e := <-second; e != nil {
		t.Fatal(e)
	}
	if calls.Load() != 1 {
		t.Fatal("duplicate shared RPC", calls.Load())
	}
}
func TestIMGroupCapabilitiesAndUnknownOutcomeArePreserved(t *testing.T) {
	s, _ := webService(t)
	calls := 0
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		calls++
		if method != "initialize" {
			t.Fatal("unsupported write dispatched")
		}
		return map[string]any{"methods": []any{"gateway.getSession"}}, nil
	}
	_, e := s.RemoteRead(context.Background(), ref("runtime", "root"), "imGroup.attach", map[string]any{"operationId": "op"})
	expectBusinessCode(t, e, "UNSUPPORTED")
	if calls != 1 {
		t.Fatal(calls)
	}
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		if method == "initialize" {
			return map[string]any{"methods": []any{"gateway.attachImGroupFile"}}, nil
		}
		return nil, m.NewBusinessError("TIMEOUT", "unknown")
	}
	_, e = s.RemoteRead(context.Background(), ref("runtime", "root"), "imGroup.attach", map[string]any{"operationId": "op"})
	if b, ok := e.(*m.BusinessError); !ok || b.Outcome != "unknown" {
		t.Fatal(e)
	}
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		if method == "initialize" {
			return map[string]any{"methods": []any{"gateway.attachImGroupFile"}}, nil
		}
		return nil, m.NewBusinessError("BUSINESS_REJECTED", "confirmed")
	}
	_, e = s.RemoteRead(context.Background(), ref("runtime", "root"), "imGroup.attach", map[string]any{"operationId": "op"})
	if b, ok := e.(*m.BusinessError); !ok || b.Outcome != "confirmed" {
		t.Fatal(e)
	}
}
func TestIMGroupAttachmentCanBeUsedBeforeDurableReplicaArrives(t *testing.T) {
	s, target := webService(t)
	raw := map[string]any{"schemaVersion": 1, "conversationId": "root", "operationId": "op", "state": "ready", "attachmentId": "attached", "fileName": "a.txt", "mimeType": "text/plain", "sizeBytes": json.Number("3"), "kind": "text"}
	if e := s.rememberIMGroupAttachment(target, ref("runtime", "root"), raw); e != nil {
		t.Fatal(e)
	}
	s.request = func(_ context.Context, _ *Target, method string, p any, _ string) (any, error) {
		if method != "gateway.prepareAttachmentsForTurn" {
			t.Fatal(method)
		}
		return []any{map[string]any{"type": "inline_text", "attachmentId": "attached"}}, nil
	}
	result, e := s.PrepareAttachments(context.Background(), m.SendRequest{ConversationRef: ref("runtime", "root"), AttachmentIDs: []string{"attached"}})
	if e != nil || len(array(result["inputParts"])) != 0 && result["content"] == nil {
		t.Fatal(result, e)
	}
}
func TestPresenceFactsExpireAndNeverInheritRuntimeNeighbors(t *testing.T) {
	s, target := webService(t)
	s.presenceStarted = true
	s.presence = map[string]runtimePresence{target.RuntimeID: {state: "online", expires: time.Now().Add(time.Second), machine: target.Machine, tenant: target.Tenant}}
	s.directory["other"] = &Target{RuntimeID: "other", Machine: "other-machine", Tenant: target.Tenant}
	r, e := s.Runtimes(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	by := map[string]string{}
	for _, v := range r.Data {
		by[v.RuntimeID] = v.State
	}
	if by["runtime"] != "online" || by["other"] != "unknown" {
		t.Fatal(by)
	}
	s.presence["runtime"] = runtimePresence{state: "online", expires: time.Now().Add(-time.Second), machine: target.Machine, tenant: target.Tenant}
	r, e = s.Runtimes(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	for _, v := range r.Data {
		if v.State != "unknown" {
			t.Fatal("expired presence leaked", v)
		}
	}
}
