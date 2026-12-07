package agmessage

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"
)

func TestOnDemandRetryKeepsFrozenTargetWhileApplicationCatchesUp(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	g := recentTestGroup("agv_a", 1)
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(g))
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{g}, "nextCursor": ""}))
	records := coldRecords(5)
	records[4].ClientMessageID = "later-five"
	peer.setHistory("agv_a", records[:2])
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	cfg.ReconcileInterval = -1
	cfg.SyncTimeout = 30 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	first, last := make(chan struct{}), make(chan struct{})
	defer close(first)
	defer close(last)
	_, _ = c.OnDurableMessage(func(ctx context.Context, m DurableMessage) error {
		var gate <-chan struct{}
		if m.Seq == 1 {
			gate = first
		} else if m.Seq == 3 {
			gate = last
		}
		if gate != nil {
			select {
			case <-gate:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return nil
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	connected := make(chan error, 1)
	go func() { connected <- c.Connect(ctx) }()
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_a"); return s.State == "failed" }) {
		t.Fatal("application timeout missing")
	}
	peer.setHistory("agv_a", records)
	r := records[4]
	seq := uint64(5)
	peer.pushDelivery(peer.lastConn(), "agv_a", r.MessageID, r.ClientMessageID, r.SenderUserID, DeliveryClassDurable, &seq, r.Data)
	if !waitFor(t, time.Second, func() bool { return store.receivedSeq("agv_a") == 5 }) {
		t.Fatal("retry history missing")
	}
	first <- struct{}{}
	if err := <-connected; err != nil {
		t.Fatal(err)
	}
	state, _ := c.GetGroupSyncState("agv_a")
	if state.TargetSeq != 2 || state.AppliedSeq != 2 || state.State != "ready" {
		t.Fatal("retry chased a moving target", state)
	}
}

func TestOnDemandPushGapBeyondInitialSnapshotContinuesImmediately(t *testing.T) {
	c, peer, store := demandClient(t, recentTestGroup("agv_a", 1))
	records := coldRecords(4)
	records[3].ClientMessageID = "catchup-4" // 实时delivery必须携带clientMessageId，历史fixture原来可省略。
	peer.setHistory("agv_a", records[:2])
	release := make(chan struct{})
	defer close(release)
	_, _ = c.OnDurableMessage(func(ctx context.Context, m DurableMessage) error {
		if m.Seq == 1 {
			select {
			case <-release:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return nil
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	connected := make(chan error, 1)
	go func() { connected <- c.Connect(ctx) }()
	if !waitFor(t, time.Second, func() bool { return store.receivedSeq("agv_a") == 2 }) {
		t.Fatal("initial history missing")
	}
	peer.setHistory("agv_a", records)
	r := records[3]
	seq := uint64(4)
	peer.pushDelivery(peer.lastConn(), "agv_a", r.MessageID, r.ClientMessageID, r.SenderUserID, DeliveryClassDurable, &seq, r.Data)
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_a"); return s.HasUpdates }) {
		t.Fatal("gap was not recorded")
	}
	release <- struct{}{}
	if err := <-connected; err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool { seq, _ := store.LoadAppliedSeq(ctx, "agv_a"); return seq == 4 }) {
		t.Fatal("gap was deferred to periodic reconciliation")
	}
}

func TestOnDemandManualGroupHasReservedCapacity(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	a, b, cold := recentTestGroup("agv_a", 3), recentTestGroup("agv_b", 2), recentTestGroup("agv_c", 1)
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(a, b))
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a, b, cold}, "nextCursor": ""}))
	peer.onFrame(frameHistoryGet, func(_ *fakeConn, f *frame) bool { id, _ := f.text("groupId"); return id == "agv_a" || id == "agv_b" })
	cfg := testConfig(peer, store)
	cfg.InitialSync = &InitialSyncConfig{ReadyGroupLimit: 2}
	cfg.AcceptTimeout = 3 * time.Second
	cfg.ReconcileInterval = -1
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	connected := make(chan error, 1)
	go func() { connected <- c.Connect(ctx) }()
	if !waitFor(t, time.Second, func() bool { return peer.frameCount(frameHistoryGet) == 2 }) {
		t.Fatal("hot workers did not start")
	}
	if err := c.SyncGroup(ctx, "agv_c"); err != nil {
		t.Fatal(err)
	}
	if err := <-connected; err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"agv_a", "agv_b"} {
		state, _ := c.GetGroupSyncState(id)
		if state.State != "syncing" {
			t.Fatal("manual sync waited for a hot timeout", state)
		}
	}
}

func demandClient(t *testing.T, groups ...map[string]any) (*Client, *fakePeer, *memStore) {
	t.Helper()
	peer, store := newFakePeer(t), newMemStore()
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": groups, "nextCursor": ""}))
	priority := groups
	if len(priority) > 5 {
		priority = priority[:5]
	}
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(priority...))
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	cfg.ReconcileInterval = -1
	cfg.AcceptTimeout = 80 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	return c, peer, store
}

func TestOnDemandFirstAppliedGroupReadyAndSixthDeferred(t *testing.T) {
	var groups []map[string]any
	for _, id := range []string{"agv_a", "agv_b", "agv_c", "agv_d", "agv_e", "agv_f"} {
		groups = append(groups, recentTestGroup(id, 100))
	}
	c, p, store := demandClient(t, groups...)
	p.setHistory("agv_a", coldRecords(1))
	p.setHistory("agv_b", coldRecords(1))
	p.setHistory("agv_f", coldRecords(1))
	p.onFrame(frameHistoryGet, func(_ *fakeConn, f *frame) bool { id, _ := f.text("groupId"); return id == "agv_a" })
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if s, _ := c.GetGroupSyncState("agv_b"); s.State != "ready" || s.AppliedSeq != 1 {
		t.Fatal(s)
	}
	if store.receivedSeq("agv_f") != 0 {
		t.Fatal("sixth group was downloaded")
	}
	for _, r := range p.framesOfType(frameHistoryGet) {
		id, _ := r.f.text("groupId")
		if id == "agv_f" {
			t.Fatal("deferred history fetched")
		}
	}
}

func TestOnDemandReadyWaitsBusinessApplication(t *testing.T) {
	c, p, store := demandClient(t, recentTestGroup("agv_a", 1))
	p.setHistory("agv_a", coldRecords(1))
	release := make(chan struct{})
	defer close(release)
	_, _ = c.OnDurableMessage(func(ctx context.Context, _ DurableMessage) error {
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	var wrongOrder atomic.Bool
	readyObserved := make(chan struct{}, 1)
	c.SubscribeGroupSyncStates(func(s GroupSyncState) {
		if s.State == "ready" {
			if c.LinkState(LinkGroupMessage) != LinkReady {
				wrongOrder.Store(true)
			}
			select {
			case readyObserved <- struct{}{}:
			default:
			}
		}
	})
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- c.Connect(ctx) }()
	if !waitFor(t, time.Second, func() bool { return store.receivedSeq("agv_a") == 1 }) {
		t.Fatal("history did not arrive")
	}
	if s, _ := c.GetGroupSyncState("agv_a"); s.State == "ready" {
		t.Fatal("reported ready before handler")
	}
	select {
	case err := <-done:
		t.Fatal("connect ended before apply", err)
	default:
	}
	release <- struct{}{}
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if s, _ := c.GetGroupSyncState("agv_a"); s.AppliedSeq != 1 || s.State != "ready" {
		t.Fatal(s)
	}
	select {
	case <-readyObserved:
	case <-time.After(time.Second):
		t.Fatal("group ready notification missing")
	}
	if wrongOrder.Load() {
		t.Fatal("group ready observer ran before global readiness")
	}
}

func TestOnDemandDeferredPushManualSyncAndNewJoin(t *testing.T) {
	a, b := recentTestGroup("agv_a", 10), recentTestGroup("agv_b", 1)
	c, p, store := demandClient(t, a, b)
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(a))
	p.setHistory("agv_b", coldRecords(1))
	var calls atomic.Int64
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { calls.Add(1); return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	// 默认启动不做完整目录枚举；首群 Ready 后即可继续，目录由增量/低频对账补齐。
	if s, _ := c.GetGroupSyncState("agv_a"); s.State != "ready" {
		t.Fatal("first group was not ready", s)
	}
	gen, _ := c.currentConn()
	f, e := decodeFrame(deliveryFrame("agv_b", "m1", "c1", "peer", DeliveryClassDurable, func() *uint64 { v := uint64(1); return &v }(), json.RawMessage(`{"type":"test"}`)), DirectionInbound)
	if e != nil {
		t.Fatal(e)
	}
	c.dispatchFrame(gen, f)
	if store.receivedSeq("agv_b") != 0 || calls.Load() != 0 {
		t.Fatal("deferred Push applied")
	}
	if s, _ := c.GetGroupSyncState("agv_b"); !s.HasUpdates {
		t.Fatal("missing update hint")
	}
	if err := c.SyncGroup(ctx, "agv_b"); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatal("manual sync did not apply")
	}
	newGroup := recentTestGroup("agv_new", 20)
	newGroup["joinedAtMs"] = time.Now().UnixMilli()
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a, b, newGroup}, "nextCursor": ""}))
	change := groupChange{T: frameGroupChanged, GroupID: "agv_new", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: time.Now().UnixMilli()}
	raw, _ := json.Marshal(change)
	f, e = decodeFrame(raw, DirectionInbound)
	if e != nil {
		t.Fatal(e)
	}
	c.dispatchFrame(gen, f)
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_new"); return s.State == "ready" }) {
		t.Fatal("new empty group not synchronized")
	}
}
