package agmessage

import (
	"context"
	"errors"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

type fakeProofProvider struct {
	calls int
	err   error
	last  string
}

func TestVisibleGroupJoinFloorSeedsNewDurableCursor(t *testing.T) {
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	client := newTestClient(t, newFakePeer(t), store, nil)
	client.cacheGroup(&VirtualGroup{
		GroupID: "agv_test", Status: GroupStatusReady,
		JoinedAfterSeq: 5, PersistedSeq: 5, MembershipGeneration: 2,
	})
	state, found, err := store.LoadGroupState(context.Background(), "agv_test")
	if err != nil || !found || state.JoinedAfterSeq != 5 || state.PersistedSeq != 5 {
		t.Fatalf("visible-group boundary: state=%+v found=%v err=%v", state, found, err)
	}
	result, err := store.AppendDurable(context.Background(), DurableRecord{
		GroupID: "agv_test", Seq: 6, MessageID: "sm-6", ClientMessageID: "c-6", DataHash: "hash-6",
	})
	if err != nil || result.Gap || result.ReceivedSeq != 6 {
		t.Fatalf("first post-join message was mistaken for a gap: result=%+v err=%v", result, err)
	}
}

func (p *fakeProofProvider) ControllerProof(ctx context.Context, operation string) (ControllerProof, error) {
	p.calls++
	p.last = operation
	if p.err != nil {
		return ControllerProof{}, p.err
	}
	return ControllerProof{
		Controller: "controller-1",
		IssuedAtMs: 1700000000000,
		Nonce:      "nonce-1",
		Signature:  "signature-1",
	}, nil
}

// TestManagementUsesVerifiedIdentityWithoutProof proves that create and
// controller member listing can reach IM without an extra proof provider. IM
// makes the authorization decision from the verified token and stored binding.
func TestManagementUsesVerifiedIdentityWithoutProof(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	peer.setCallResult(OpCreateVirtualGroup, jsonData(map[string]any{
		"conversationId": "conv-1", "groupId": "agv_new", "conversationIdIm": "agc_new",
		"status": "ready", "groupRevision": 1, "memberRevision": 1, "profileRevision": 1,
	}))
	peer.setCallResult(OpListMembers, jsonData(map[string]any{
		"groupId": "agv_new", "memberRevision": 1,
		"members": []map[string]any{}, "nextCursor": "",
	}))
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	if _, err := c.CreateVirtualGroup(context.Background(), CreateVirtualGroupRequest{ConversationID: "conv-1"}); err != nil {
		t.Fatalf("CreateVirtualGroup: %v", err)
	}
	if _, err := c.ListVirtualGroupMembers(context.Background(), "agv_new", "", 10); err != nil {
		t.Fatalf("ListVirtualGroupMembers: %v", err)
	}
	for _, item := range peer.framesOfType(frameCall) {
		if item.f.field("proof") != nil {
			t.Fatal("current-contract call unexpectedly sent legacy controller proof")
		}
	}
}

func TestLegacyProofProviderErrorDoesNotBlockCurrentContract(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	provider := &fakeProofProvider{err: errors.New("issuer unreachable")}
	cfg := testConfig(peer, store)
	cfg.ControllerProofProvider = provider
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{
		"groups": []map[string]any{}, "nextCursor": "",
	}))
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	if _, err := c.ListVirtualGroups(context.Background(), "", 10); err != nil {
		t.Fatalf("ListVirtualGroups: %v", err)
	}
	if provider.calls != 0 {
		t.Fatalf("legacy proof provider called %d times, want 0", provider.calls)
	}
}

func TestManagementCreateWithoutProofCaches(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cfg := testConfig(peer, store)
	peer.setCallResult(OpCreateVirtualGroup, jsonData(map[string]any{
		"conversationId":   "conv-1",
		"groupId":          "agv_new",
		"conversationIdIm": "agc_new",
		"status":           "ready",
		"groupRevision":    1,
		"memberRevision":   1,
		"profileRevision":  1,
	}))
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)

	g, err := c.CreateVirtualGroup(context.Background(), CreateVirtualGroupRequest{
		ConversationID: "conv-1",
		GroupName:      "Alpha",
	})
	if err != nil {
		t.Fatalf("CreateVirtualGroup: %v", err)
	}
	if g.GroupID != "agv_new" || g.Status != GroupStatusReady {
		t.Fatalf("group = %+v", g)
	}
	found := false
	for _, r := range peer.framesOfType(frameCall) {
		op, _ := r.f.text("operation")
		if op != OpCreateVirtualGroup {
			continue
		}
		found = true
		if r.f.field("proof") != nil {
			t.Fatal("create call frame unexpectedly has proof")
		}
		if req := r.f.field("request"); req == nil {
			t.Fatal("create call frame has no request")
		}
	}
	if !found {
		t.Fatal("no create call frame was sent")
	}
	state, ok, _ := store.LoadGroupState(context.Background(), "agv_new")
	if !ok || state.ConversationID != "conv-1" || state.Status != GroupStatusReady {
		t.Fatalf("cached state = %+v ok=%v", state, ok)
	}
}

// TestListVirtualGroupsHidesClosingAndClosed proves the end-user list never
// returns closing/closed groups.
func TestListVirtualGroupsHidesClosingAndClosed(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cfg := testConfig(peer, store)
	cfg.ControllerProofProvider = &fakeProofProvider{}
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{
		"groups": []map[string]any{
			{"groupId": "agv_ready", "conversationId": "c1", "status": "ready"},
			{"groupId": "agv_closing", "conversationId": "c2", "status": "closing"},
			{"groupId": "agv_closed", "conversationId": "c3", "status": "closed"},
		},
		"nextCursor": "",
	}))
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)

	page, err := c.ListVirtualGroups(context.Background(), "", 10)
	if err != nil {
		t.Fatalf("ListVirtualGroups: %v", err)
	}
	if len(page.Groups) != 1 || page.Groups[0].GroupID != "agv_ready" {
		t.Fatalf("visible groups = %+v, want only agv_ready", page.Groups)
	}
}

func TestCloseVirtualGroupCleansLocalState(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	_, _ = store.AppendDurable(context.Background(), DurableRecord{
		GroupID: "agv_test", Seq: 1, MessageID: "m", ClientMessageID: "c",
		SenderUserID: "u", Data: jsonData(map[string]any{"type": "x"}), DataHash: "sha256:x",
	})
	cfg := testConfig(peer, store)
	cfg.ControllerProofProvider = &fakeProofProvider{}
	peer.setCallResult(OpClose, jsonData(map[string]any{
		"conversationId": "conv-1",
		"groupId":        "agv_test",
		"status":         "closed",
		"groupRevision":  2,
	}))
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)

	g, err := c.CloseVirtualGroup(context.Background(), "agv_test", 1)
	if err != nil {
		t.Fatalf("CloseVirtualGroup: %v", err)
	}
	if g.Status != GroupStatusClosed {
		t.Fatalf("group = %+v", g)
	}
	if _, ok, _ := store.LoadGroupState(context.Background(), "agv_test"); ok {
		t.Fatal("closed group state was not cleaned up")
	}
	if store.inboxCount("agv_test") != 0 {
		t.Fatal("closed group inbox was not cleaned up")
	}
	visible, _ := store.LoadVisibleGroups(context.Background())
	for _, v := range visible {
		if v.GroupID == "agv_test" {
			t.Fatal("closed group still visible")
		}
	}
}

func TestConfigValidation(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cases := []struct {
		name   string
		mutate func(*Config)
	}{
		{"missing run form", func(c *Config) { c.RunForm = "" }},
		{"web run form rejected", func(c *Config) { c.RunForm = RunFormWeb }},
		{"missing store", func(c *Config) { c.Store = nil }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg := testConfig(peer, store)
			tc.mutate(&cfg)
			if _, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "t"}}); err == nil {
				t.Fatal("New accepted an invalid config")
			}
		})
	}
	cfg := testConfig(peer, store)
	cfg.URL = "wss://example.com/agmsg/v1/ws"
	if _, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "t"}}); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
}

func TestAuditClosedHistoryOwnerSurface(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	peer.setCallResult(OpAuditClosedHistory, jsonData(map[string]any{
		"groupId":        "agv_test",
		"snapshotMaxSeq": 7,
		"records": []any{
			map[string]any{"seq": 7, "messageId": "sm-7", "clientMessageId": "cm-7", "senderUserId": "human-owner", "data": map[string]any{"type": "x"}},
		},
	}))
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	page, err := c.AuditClosedHistory(context.Background(), "agv_test", 0, 20)
	if err != nil {
		t.Fatalf("AuditClosedHistory: %v", err)
	}
	if page.GroupID != "agv_test" || page.SnapshotMaxSeq != 7 || len(page.Records) != 1 || page.Records[0].Seq != 7 {
		t.Fatalf("page = %+v", page)
	}
}
