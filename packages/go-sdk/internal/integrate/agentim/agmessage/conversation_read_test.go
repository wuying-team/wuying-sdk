package agmessage

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func ownerReadGroup() map[string]any {
	return map[string]any{"groupId": "agv_owner_read", "conversationId": "cid-owner-read", "controllerUserId": "controller-owner", "status": "ready", "membershipGeneration": 1, "joinedAfterSeq": 0, "persistedSeq": 17, "memberRevision": 1, "joinedAtMs": 1}
}
func frameOperation(f *frame) string { value, _ := f.text("operation"); return value }
func ownerReadCalls(p *fakePeer) []recordedFrame {
	var calls []recordedFrame
	for _, r := range p.framesOfType(frameCall) {
		if frameOperation(r.f) == OpResolveVirtualGroupV1 {
			calls = append(calls, r)
		}
	}
	return calls
}
func TestOwnerConversationResolverUsesRealWSWithoutDirectoryScanOrActivation(t *testing.T) {
	p := newFakePeer(t)
	store := newMemStore()
	c := newTestClient(t, p, store, nil)
	p.setCallResult(OpResolveVirtualGroupV1, jsonData(ownerReadGroup()))
	connectClientCtx(t, c)
	beforeHistory := p.frameCount(frameHistoryGet)
	for _, hint := range []string{"", "different-optional-hint"} {
		g, e := c.ResolveVirtualGroupV1(context.Background(), "cid-owner-read", hint)
		if e != nil {
			t.Fatal(e)
		}
		if g.ControllerUserID != "controller-owner" || g.PersistedSeq != 17 {
			t.Fatal("owner projection changed")
		}
		calls := ownerReadCalls(p)
		call := calls[len(calls)-1].f
		var req map[string]any
		if json.Unmarshal(call.rawField("request"), &req) != nil || req["conversationId"] != "cid-owner-read" {
			t.Fatal("CID not forwarded")
		}
		if hint == "" {
			if len(req) != 1 {
				t.Fatal("unexpected initial locator field")
			}
		} else if req["controllerUserId"] != hint || len(req) != 2 {
			t.Fatal("optional hint changed")
		}
		if call.field("proof") != nil {
			t.Fatal("legacy proof introduced")
		}
	}
	for _, r := range p.framesOfType(frameCall) {
		if frameOperation(r.f) == OpListVirtualGroupsV1 {
			t.Fatal("member directory scan")
		}
	}
	if len(ownerReadCalls(p)) != 2 || p.frameCount(frameHistoryGet) != beforeHistory {
		t.Fatal("extra lookup/history activation")
	}
	received, _ := store.LoadReceivedSeq(context.Background(), "agv_owner_read")
	applied, _ := store.LoadAppliedSeq(context.Background(), "agv_owner_read")
	state, ok, e := store.LoadGroupState(context.Background(), "agv_owner_read")
	if e != nil || !ok || state.ConversationID != "cid-owner-read" || state.MembershipGeneration != 1 || received != 0 || applied != 0 {
		t.Fatalf("cold metadata changed durable cursor: %+v %v", state, e)
	}
}
func TestOwnerConversationResolverRejectsMalformedProjectionBeforeCache(t *testing.T) {
	for _, bad := range []string{"missing-floor", "null", "wrong-cid", "empty-controller", "closed", "no-membership", "bad-group", "wrong-type", "unsafe-membership", "negative-join"} {
		t.Run(bad, func(t *testing.T) {
			p := newFakePeer(t)
			store := newMemStore()
			c := newTestClient(t, p, store, nil)
			g := ownerReadGroup()
			switch bad {
			case "missing-floor":
				delete(g, "joinedAfterSeq")
			case "null":
				g["joinedAfterSeq"] = nil
			case "wrong-cid":
				g["conversationId"] = "foreign"
			case "empty-controller":
				g["controllerUserId"] = ""
			case "closed":
				g["status"] = "closed"
			case "no-membership":
				g["membershipGeneration"] = 0
			case "bad-group":
				g["groupId"] = "not-a-group"
			case "wrong-type":
				g["membershipGeneration"] = "1"
			case "unsafe-membership":
				g["membershipGeneration"] = "9007199254740992"
			case "negative-join":
				g["joinedAtMs"] = -1
			}
			p.setCallResult(OpResolveVirtualGroupV1, jsonData(g))
			connectClientCtx(t, c)
			if _, e := c.ResolveVirtualGroupV1(context.Background(), "cid-owner-read", ""); e == nil {
				t.Fatal("invalid owner projection accepted")
			}
			if _, ok, _ := store.LoadGroupState(context.Background(), "agv_owner_read"); ok {
				t.Fatal("malformed result cached")
			}
			if len(ownerReadCalls(p)) != 1 {
				t.Fatal("lookup retried")
			}
		})
	}
}
func TestOwnerConversationResolverTypedErrorsDoNotFallback(t *testing.T) {
	for _, code := range []ErrorCode{CodeUnsupportedVersion, CodeNotFound, CodeUnauthorized, CodeConflict, CodeInternal} {
		t.Run(string(code), func(t *testing.T) {
			p := newFakePeer(t)
			p.setCallError(OpResolveVirtualGroupV1, string(code))
			c := newTestClient(t, p, newMemStore(), nil)
			connectClientCtx(t, c)
			_, e := c.ResolveVirtualGroupV1(context.Background(), "cid-owner-read", "")
			if e == nil {
				t.Fatal("typed error swallowed")
			}
			if len(ownerReadCalls(p)) != 1 {
				t.Fatal("lookup replayed")
			}
			for _, r := range p.framesOfType(frameCall) {
				if frameOperation(r.f) == OpListVirtualGroupsV1 {
					t.Fatal("fallback")
				}
			}
		})
	}
}
func TestOwnerConversationResolverCancellationCannotCacheLateResult(t *testing.T) {
	p := newFakePeer(t)
	store := newMemStore()
	c := newTestClient(t, p, store, nil)
	connectClientCtx(t, c)
	entered := make(chan struct{}, 1)
	p.onFrame(frameCall, func(_ *fakeConn, f *frame) bool {
		if frameOperation(f) == OpResolveVirtualGroupV1 {
			entered <- struct{}{}
			return true
		}
		return false
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { _, e := c.ResolveVirtualGroupV1(ctx, "cid-owner-read", ""); done <- e }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("no real WS lookup")
	}
	cancel()
	select {
	case e := <-done:
		if e == nil {
			t.Fatal("cancelled lookup succeeded")
		}
	case <-time.After(time.Second):
		t.Fatal("cancel did not stop original lookup")
	}
	if _, ok, _ := store.LoadGroupState(context.Background(), "agv_owner_read"); ok {
		t.Fatal("cancelled result cached")
	}
}
