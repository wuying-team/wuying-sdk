package agmessage

import (
	"context"
	"testing"
)

func TestOnDemandFirstMemberProjectionPreservesPendingOutbox(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	c := newTestClient(t, peer, store, &cfg)
	ctx := context.Background()
	_ = store.SaveGroupState(ctx, GroupState{GroupID: "agv_a", Status: GroupStatusReady})
	_ = store.SaveOutbound(ctx, OutboundEnvelope{ClientMessageID: "pending-publish", GroupID: "agv_a"})
	if err := c.cacheGroupContext(ctx, &VirtualGroup{GroupID: "agv_a", Status: GroupStatusReady, MembershipGeneration: 1, MemberRevision: 1}); err != nil {
		t.Fatal(err)
	}
	if _, found, err := store.LoadOutbound(ctx, "pending-publish"); err != nil || !found {
		t.Fatal("initial membership erased pending publication", err)
	}
}

func TestOnDemandOldMembershipCannotCommitNewCursor(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	gen := &activeConn{ctx: ctx}
	d := c.demand
	d.mu.Lock()
	d.gen = gen
	d.active["agv_a"] = true
	d.states["agv_a"] = GroupSyncState{GroupID: "agv_a", MembershipGeneration: 1, State: "syncing"}
	d.mu.Unlock()
	d.revoke(gen, "agv_a")
	d.mu.Lock()
	d.active["agv_a"] = true
	s := d.states["agv_a"]
	s.MembershipGeneration = 2
	s.State = "syncing"
	d.states["agv_a"] = s
	d.mu.Unlock()
	if err := d.markApplied(ctx, "agv_a", 1, 1); err == nil {
		t.Fatal("old handler advanced new membership")
	}
	if seq, err := store.LoadAppliedSeq(ctx, "agv_a"); err != nil || seq != 0 {
		t.Fatal(seq, err)
	}
	if err := c.cacheGroupContext(ctx, &VirtualGroup{GroupID: "agv_a", MembershipGeneration: 1, Status: GroupStatusReady}); err == nil {
		t.Fatal("stale metadata must not replace fenced membership")
	}
}
