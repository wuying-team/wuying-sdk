package agmessage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func coldRecords(n int) []historyRecord {
	rows := make([]historyRecord, n)
	for i := range rows {
		rows[i] = historyRecord{Seq: uint64(i + 1), MessageID: fmt.Sprintf("m-%d", i+1), SenderUserID: "sender", Data: jsonData(map[string]any{"type": "cold", "n": i})}
	}
	return rows
}

func coldGroup(peer *fakePeer, id string) {
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{
		"groups":     []map[string]any{{"groupId": id, "conversationId": "cold-conv", "status": "ready", "persistedSeq": 0, "joinedAfterSeq": 0}},
		"nextCursor": "",
	}))
}

func TestColdSync2626RecordsUsesAdaptiveBatches(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_cold")
	peer.setHistory("agv_cold", coldRecords(2626))
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	if got := store.receivedSeq("agv_cold"); got != 2626 {
		t.Fatal("incomplete received", got)
	}
	if got := store.inboxCount("agv_cold"); got != 2626 {
		t.Fatal("incomplete inbox", got)
	}
	if got := peer.frameCount(frameHistoryGet); got != 7 {
		t.Fatal("history requests", got)
	}
	state, _, _ := store.LoadGroupState(context.Background(), "agv_cold")
	if state.PersistedSeq != 0 {
		t.Fatal("readable snapshot promoted to persisted", state)
	}
}

func TestColdSyncDoesNotUsePeriodicTimeoutAsReadyBudget(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_slow")
	peer.setHistory("agv_slow", coldRecords(21))
	entered, release := make(chan struct{}), make(chan struct{})
	var first atomic.Bool
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		if !first.Swap(true) {
			close(entered)
			select {
			case <-release:
			case <-fc.ctx.Done():
				return true
			}
		}
		return false
	})
	cfg := testConfig(peer, store)
	cfg.SyncTimeout = 5 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- c.Connect(ctx) }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("no history request")
	}
	select {
	case err := <-done:
		t.Fatal("cold sync completed before history", err)
	case <-time.After(30 * time.Millisecond):
	}
	if c.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("Ready after periodic timeout with no records")
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if store.receivedSeq("agv_slow") != 21 {
		t.Fatal("remaining history skipped")
	}
}

func TestColdSyncBrokenHistoryAndCancellationNeverReady(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_broken")
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.send(historyPageFrame(id, "agv_broken", 3, 0, true, nil))
		return true
	})
	c := newTestClient(t, peer, store, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	if err := c.Connect(ctx); err == nil {
		t.Fatal("incomplete history connected successfully")
	}
	if c.LinkState(LinkGroupMessage) == LinkReady || store.receivedSeq("agv_broken") != 0 {
		t.Fatal("cancelled history became ready")
	}
}

func TestColdSyncAppendFailureRetriesBeforeReady(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_retry")
	peer.setHistory("agv_retry", coldRecords(2))
	store.appendErr = errors.New("disk busy")
	c := newTestClient(t, peer, store, nil)
	failed := make(chan struct{}, 1)
	c.OnError(func(err error) {
		select {
		case failed <- struct{}{}:
		default:
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- c.Connect(ctx) }()
	select {
	case <-failed:
	case <-ctx.Done():
		t.Fatal("missing storage error")
	}
	if c.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("storage failure became ready")
	}
	store.mu.Lock()
	store.appendErr = nil
	store.mu.Unlock()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if store.receivedSeq("agv_retry") != 2 {
		t.Fatal("retry lost history")
	}
}

func TestBackfillFreezesSnapshotAndFollowsVariablePages(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	store.seedGroup("agv_growing", "conv")
	rows := coldRecords(3)
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		after, _ := f.text("afterSeq")
		n, _ := strconv.Atoi(after)
		if n >= 3 {
			t.Error("scan chased a new tail")
			return true
		}
		snapshot := uint64(100)
		if n == 0 {
			snapshot = 3
		}
		fc.send(historyPageFrame(id, "agv_growing", snapshot, uint64(n+1), true, rows[n:n+1]))
		return true
	})
	if err := c.backfillGroup(context.Background(), "agv_growing"); err != nil {
		t.Fatal(err)
	}
	if peer.frameCount(frameHistoryGet) != 3 || store.receivedSeq("agv_growing") != 3 {
		t.Fatal("incorrect fixed snapshot")
	}
}

func TestBackfillCoalescesAndWaiterCancellationIsIndependent(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	store.seedGroup("agv_merge", "conv")
	peer.setHistory("agv_merge", coldRecords(2))
	entered, release := make(chan struct{}), make(chan struct{})
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, _ *frame) bool {
		close(entered)
		select {
		case <-release:
		case <-fc.ctx.Done():
			return true
		}
		return false
	})
	done := make(chan error, 1)
	go func() { done <- c.backfillGroup(context.Background(), "agv_merge") }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("missing scan")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := c.backfillGroup(ctx, "agv_merge"); !errors.Is(err, context.Canceled) {
		t.Fatal("waiter cancellation", err)
	}
	if peer.frameCount(frameHistoryGet) != 1 {
		t.Fatal("concurrent scan was not merged")
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if store.receivedSeq("agv_merge") != 2 {
		t.Fatal("cancelled waiter cancelled the initiating scan")
	}
}

func TestColdSyncJoinedAfterBoundary(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{
		"groups": []map[string]any{{"groupId": "agv_joined", "status": "ready", "joinedAfterSeq": 40}}, "nextCursor": "",
	}))
	rows := coldRecords(2)
	rows[0].Seq, rows[1].Seq = 41, 42
	peer.setHistory("agv_joined", rows)
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	if store.receivedSeq("agv_joined") != 42 || store.inboxCount("agv_joined") != 2 {
		t.Fatal("membership floor lost")
	}
	requests := peer.framesOfType(frameHistoryGet)
	after, _ := requests[0].f.text("afterSeq")
	if after != "40" {
		t.Fatal("requested inaccessible history", after)
	}
}

func TestHistoryDecoderAcceptsLargePageBelow200KiB(t *testing.T) {
	rows := coldRecords(6)
	for i := range rows {
		rows[i].Data = jsonData(map[string]any{"type": "large", "text": strings.Repeat("a", 30000)})
	}
	raw := historyPageFrame("large", "agv_large", 6, 6, false, rows)
	if len(raw) <= 102400 || len(raw) > MaxFrameBytes {
		t.Fatal("fixture size", len(raw))
	}
	if _, err := decodeFrame(raw, DirectionInbound); err != nil {
		t.Fatal(err)
	}
	exact := append(append([]byte(nil), raw...), bytes.Repeat([]byte{' '}, MaxFrameBytes-len(raw))...)
	if _, err := decodeFrame(exact, DirectionInbound); err != nil {
		t.Fatal("exact frame limit rejected", err)
	}
	if _, err := decodeFrame(append(exact, ' '), DirectionInbound); err == nil {
		t.Fatal("frame above exact limit accepted")
	}
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_large")
	peer.setHistory("agv_large", rows)
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	if store.receivedSeq("agv_large") != 6 || peer.frameCount(frameHistoryGet) != 1 {
		t.Fatal("large page failed through production WS transport")
	}
}

func TestColdSyncReconnectResumesCommittedHistory(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_resume")
	rows := coldRecords(3)
	peer.setHistory("agv_resume", rows)
	var first atomic.Bool
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		if first.Swap(true) {
			return false
		}
		id, _ := f.text("frameId")
		fc.send(historyPageFrame(id, "agv_resume", 3, 1, true, rows[:1]))
		if !waitFor(t, time.Second, func() bool { return store.receivedSeq("agv_resume") == 1 }) {
			t.Error("first page not committed")
		}
		fc.closeNow()
		return true
	})
	c := newTestClient(t, peer, store, nil)
	var premature atomic.Bool
	c.OnLinkState(LinkGroupMessage, func(state LinkState) {
		if state == LinkReady && store.receivedSeq("agv_resume") != 3 {
			premature.Store(true)
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	// Existing Connect reports the first failed connection attempt. The owned
	// supervisor still reconnects; a new Connect waiter observes its completion.
	if err := c.Connect(ctx); err != nil && ctx.Err() == nil {
		if err := c.Connect(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if ctx.Err() != nil {
		t.Fatal(ctx.Err())
	}
	if premature.Load() || store.receivedSeq("agv_resume") != 3 || store.inboxCount("agv_resume") != 3 {
		t.Fatal("reconnect skipped/duplicated history or announced Ready too early")
	}
	if peer.connCount() < 2 {
		t.Fatal("reconnect not exercised")
	}
	requests := peer.framesOfType(frameHistoryGet)
	resumed := false
	for _, req := range requests {
		after, _ := req.f.text("afterSeq")
		if req.conn != requests[0].conn && after == "1" {
			resumed = true
		}
	}
	if !resumed {
		t.Fatal("new connection did not resume at the committed cursor")
	}
}

func TestVisibleGroupPaginationInterruptedOrCyclicDoesNotReplaceList(t *testing.T) {
	for _, cyclic := range []bool{false, true} {
		t.Run(fmt.Sprint(cyclic), func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			c := newTestClient(t, peer, store, nil)
			connectClientCtx(t, c)
			store.seedGroup("agv_keep", "conv")
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var calls atomic.Int32
			peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("frameId")
				n := calls.Add(1)
				// 持续推进但没有终页的目录，由生命周期取消终止；不能提交部分结果。
				if !cyclic && n == 25 {
					cancel()
					return true
				}
				cursor := fmt.Sprint(n)
				if cyclic {
					cursor = "same"
				}
				fc.send(callResultFrame(id, OpListVirtualGroups, jsonData(map[string]any{"groups": []any{}, "nextCursor": cursor})))
				return true
			})
			if err := c.refreshVisibleGroups(ctx); err == nil {
				t.Fatal("partial list accepted as complete")
			}
			groups, _ := store.LoadVisibleGroups(context.Background())
			if len(groups) != 1 || groups[0].GroupID != "agv_keep" {
				t.Fatal("partial list replaced prior groups", groups)
			}
		})
	}
}
