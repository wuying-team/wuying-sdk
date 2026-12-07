package agmessage

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestDurableDedupSameSeq(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_dup", "conv")
	c := newTestClient(t, peer, store, nil)

	var calls atomic.Int64
	if _, err := c.OnDurableMessage(func(ctx context.Context, msg DurableMessage) error {
		calls.Add(1)
		return nil
	}); err != nil {
		t.Fatalf("OnDurableMessage: %v", err)
	}
	connectClientCtx(t, c)

	var seq uint64 = 1
	conn := peer.lastConn()
	peer.pushDelivery(conn, "agv_dup", "m-1", "cm-1", "u-2", DeliveryClassDurable, &seq, jsonData(map[string]any{"type": "x"}))
	if !waitFor(t, 2*time.Second, func() bool { return store.appliedSeq("agv_dup") == 1 }) {
		t.Fatalf("appliedSeq = %d", store.appliedSeq("agv_dup"))
	}
	// Replay exactly the same seq/record.
	peer.pushDelivery(conn, "agv_dup", "m-1", "cm-1", "u-2", DeliveryClassDurable, &seq, jsonData(map[string]any{"type": "x"}))
	time.Sleep(100 * time.Millisecond)
	if calls.Load() != 1 {
		t.Fatalf("handler calls = %d, want 1 (dedup)", calls.Load())
	}
	if store.inboxCount("agv_dup") != 1 {
		t.Fatalf("inbox count = %d, want 1", store.inboxCount("agv_dup"))
	}
}

func TestDurableConflictSameSeqDifferentData(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_dup", "conv")
	c := newTestClient(t, peer, store, nil)

	var errsMu sync.Mutex
	var reported []error
	c.OnError(func(e error) { errsMu.Lock(); reported = append(reported, e); errsMu.Unlock() })
	if _, err := c.OnDurableMessage(func(ctx context.Context, msg DurableMessage) error { return nil }); err != nil {
		t.Fatalf("OnDurableMessage: %v", err)
	}
	connectClientCtx(t, c)
	conn := peer.lastConn()
	var seq uint64 = 1
	peer.pushDelivery(conn, "agv_dup", "m-1", "cm-1", "u-2", DeliveryClassDurable, &seq, jsonData(map[string]any{"type": "x"}))
	if !waitFor(t, 2*time.Second, func() bool { return store.appliedSeq("agv_dup") == 1 }) {
		t.Fatal("first delivery was not applied")
	}
	peer.pushDelivery(conn, "agv_dup", "m-2", "cm-2", "u-2", DeliveryClassDurable, &seq, jsonData(map[string]any{"type": "DIFFERENT"}))
	if !waitFor(t, 2*time.Second, func() bool {
		errsMu.Lock()
		defer errsMu.Unlock()
		return len(reported) > 0
	}) {
		t.Fatal("no error reported for a conflicting replay")
	}
	if store.appliedSeq("agv_dup") != 1 || store.receivedSeq("agv_dup") != 1 {
		t.Fatalf("conflicting replay moved cursors: received=%d applied=%d",
			store.receivedSeq("agv_dup"), store.appliedSeq("agv_dup"))
	}
}

// TestDualCursorGatingOnHandlerFailure proves a failing handler blocks only
// its own group's appliedSeq while receivedSeq keeps advancing and other
// groups keep applying.
func TestDualCursorGatingOnHandlerFailure(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_a", "conv-a")
	store.seedGroup("agv_b", "conv-b")
	c := newTestClient(t, peer, store, nil)

	var failA atomic.Bool
	failA.Store(true)
	var callsMu sync.Mutex
	calls := map[uint64]int{}
	if _, err := c.OnDurableMessage(func(ctx context.Context, msg DurableMessage) error {
		callsMu.Lock()
		calls[msg.Seq]++
		callsMu.Unlock()
		if msg.GroupID == "agv_a" && failA.Load() {
			return errors.New("boom")
		}
		return nil
	}); err != nil {
		t.Fatalf("OnDurableMessage: %v", err)
	}
	connectClientCtx(t, c)
	conn := peer.lastConn()

	var s1, s2 uint64 = 1, 2
	peer.pushDelivery(conn, "agv_a", "a-1", "ca-1", "u-2", DeliveryClassDurable, &s1, jsonData(map[string]any{"type": "x"}))
	peer.pushDelivery(conn, "agv_a", "a-2", "ca-2", "u-2", DeliveryClassDurable, &s2, jsonData(map[string]any{"type": "x"}))
	peer.pushDelivery(conn, "agv_b", "b-1", "cb-1", "u-2", DeliveryClassDurable, &s1, jsonData(map[string]any{"type": "x"}))

	if !waitFor(t, 2*time.Second, func() bool { return store.receivedSeq("agv_a") == 2 }) {
		t.Fatalf("receivedSeq(A) = %d, want 2", store.receivedSeq("agv_a"))
	}
	if !waitFor(t, 2*time.Second, func() bool { return store.appliedSeq("agv_b") == 1 }) {
		t.Fatalf("appliedSeq(B) = %d, want 1", store.appliedSeq("agv_b"))
	}
	if store.appliedSeq("agv_a") != 0 {
		t.Fatalf("appliedSeq(A) = %d, want 0 while the handler fails", store.appliedSeq("agv_a"))
	}

	failA.Store(false)
	if !waitFor(t, 3*time.Second, func() bool { return store.appliedSeq("agv_a") == 2 }) {
		t.Fatalf("appliedSeq(A) = %d, want 2 after recovery", store.appliedSeq("agv_a"))
	}
	callsMu.Lock()
	defer callsMu.Unlock()
	if calls[1] < 2 {
		t.Fatalf("seq 1 was not retried (calls=%d)", calls[1])
	}
}

// TestTransientOrderedAndNeverInboxed proves transient FIFO order per group,
// replay dedup, and that the durable inbox/receivedSeq stay untouched.
func TestTransientOrderedAndNeverInboxed(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_t", "conv")
	c := newTestClient(t, peer, store, nil)

	var mu sync.Mutex
	var order []string
	if _, err := c.OnTransientMessage(func(ctx context.Context, msg TransientMessage) error {
		mu.Lock()
		order = append(order, msg.MessageID)
		mu.Unlock()
		return nil
	}); err != nil {
		t.Fatalf("OnTransientMessage: %v", err)
	}
	connectClientCtx(t, c)
	conn := peer.lastConn()

	for _, id := range []string{"t-1", "t-2", "t-3"} {
		peer.pushDelivery(conn, "agv_t", id, "c-"+id, "u-2", DeliveryClassTransient, nil, jsonData(map[string]any{"type": "tick", "id": id}))
	}
	// Replay t-2; it must be ignored.
	peer.pushDelivery(conn, "agv_t", "t-2", "c-t-2", "u-2", DeliveryClassTransient, nil, jsonData(map[string]any{"type": "tick", "id": "t-2"}))

	if !waitFor(t, 2*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(order) == 3
	}) {
		mu.Lock()
		defer mu.Unlock()
		t.Fatalf("transient order = %v", order)
	}
	mu.Lock()
	got := append([]string(nil), order...)
	mu.Unlock()
	want := []string{"t-1", "t-2", "t-3"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("transient order = %v, want %v", got, want)
		}
	}
	if store.receivedSeq("agv_t") != 0 || store.inboxCount("agv_t") != 0 {
		t.Fatal("transient deliveries must never touch the durable inbox")
	}
}

// TestGapBackfill proves a delivery that creates a gap does not advance
// receivedSeq and that history backfill fills the chain and drives the
// handler across every seq.
func TestGapBackfill(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_gap", "conv")
	peer.setHistory("agv_gap", []historyRecord{
		{Seq: 1, MessageID: "h-1", ClientMessageID: "ch-1", SenderUserID: "u-3", Data: jsonData(map[string]any{"type": "h"})},
		{Seq: 2, MessageID: "h-2", ClientMessageID: "ch-2", SenderUserID: "u-3", Data: jsonData(map[string]any{"type": "h"})},
		{Seq: 3, MessageID: "m-3", ClientMessageID: "cm-3", SenderUserID: "u-2", Data: jsonData(map[string]any{"type": "x"})},
	})
	c := newTestClient(t, peer, store, nil)

	var mu sync.Mutex
	var applied []uint64
	if _, err := c.OnDurableMessage(func(ctx context.Context, msg DurableMessage) error {
		mu.Lock()
		applied = append(applied, msg.Seq)
		mu.Unlock()
		return nil
	}); err != nil {
		t.Fatalf("OnDurableMessage: %v", err)
	}
	connectClientCtx(t, c)

	conn := peer.lastConn()
	var seq3 uint64 = 3
	peer.pushDelivery(conn, "agv_gap", "m-3", "cm-3", "u-2", DeliveryClassDurable, &seq3, jsonData(map[string]any{"type": "x"}))

	if !waitFor(t, 3*time.Second, func() bool { return store.appliedSeq("agv_gap") == 3 }) {
		t.Fatalf("appliedSeq = %d, want 3", store.appliedSeq("agv_gap"))
	}
	if store.receivedSeq("agv_gap") != 3 {
		t.Fatalf("receivedSeq = %d, want 3", store.receivedSeq("agv_gap"))
	}
	mu.Lock()
	defer mu.Unlock()
	if len(applied) != 3 || applied[0] != 1 || applied[1] != 2 || applied[2] != 3 {
		t.Fatalf("applied order = %v, want [1 2 3]", applied)
	}
}

// TestClosingGroupDurablesAreRejected proves a delivery for a closing group
// is dropped without touching the inbox.
func TestClosingGroupDurablesAreRejected(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_closing", "conv")
	state, _, _ := store.LoadGroupState(context.Background(), "agv_closing")
	state.Status = GroupStatusClosing
	state.Visible = false
	_ = store.SaveGroupState(context.Background(), state)
	c := newTestClient(t, peer, store, nil)
	if _, err := c.OnDurableMessage(func(ctx context.Context, msg DurableMessage) error { return nil }); err != nil {
		t.Fatalf("OnDurableMessage: %v", err)
	}
	connectClientCtx(t, c)
	conn := peer.lastConn()
	var seq uint64 = 1
	peer.pushDelivery(conn, "agv_closing", "m", "cm", "u-2", DeliveryClassDurable, &seq, jsonData(map[string]any{"type": "x"}))
	time.Sleep(150 * time.Millisecond)
	if store.receivedSeq("agv_closing") != 0 || store.inboxCount("agv_closing") != 0 {
		t.Fatal("closing group delivery was written to the inbox")
	}
}
