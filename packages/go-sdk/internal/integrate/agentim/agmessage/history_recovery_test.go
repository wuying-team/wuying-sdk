package agmessage

import (
	"context"
	"errors"
	"reflect"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// 仅观察历史页退避；exchange超时、心跳和原deadline仍使用真实时钟。
type historyRecoveryClock struct {
	Clock
	mu      sync.Mutex
	delays  []time.Duration
	started chan time.Duration
}

func (c *historyRecoveryClock) NewTimer(d time.Duration) Timer {
	if d == 50*time.Millisecond || d == 100*time.Millisecond || d == 200*time.Millisecond {
		c.mu.Lock()
		c.delays = append(c.delays, d)
		c.mu.Unlock()
		if c.started != nil {
			select {
			case c.started <- d:
			default:
			}
		}
	}
	return c.Clock.NewTimer(d)
}
func (c *historyRecoveryClock) waits() []time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]time.Duration(nil), c.delays...)
}

func TestHistoryRecoveryTypedErrorsReachReady(t *testing.T) {
	c, peer, store := demandClient(t, recentTestGroup("agv_history_recovery", 1))
	clock := &historyRecoveryClock{Clock: realClock{}}
	c.cfg.Clock = clock
	c.cfg.AcceptTimeout = 500 * time.Millisecond
	peer.setHistory("agv_history_recovery", coldRecords(2))
	var attempts atomic.Int32
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		if attempts.Add(1) > 2 {
			return false
		}
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry history", true, ""))
		return true
	})
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	state, _ := c.GetGroupSyncState("agv_history_recovery")
	if state.State != "ready" || state.TargetSeq != 2 || state.AppliedSeq != 2 || store.receivedSeq("agv_history_recovery") != 2 {
		t.Fatal("recovery did not apply its frozen target", state)
	}
	if attempts.Load() != 3 || peer.frameCount(framePublish) != 0 {
		t.Fatal("unexpected history/publish count", attempts.Load(), peer.frameCount(framePublish))
	}
	if !reflect.DeepEqual(clock.waits(), []time.Duration{50 * time.Millisecond, 100 * time.Millisecond}) {
		t.Fatal("backoff", clock.waits())
	}
}

func TestHistoryRecoveryRejectsOtherErrorsWithoutRetry(t *testing.T) {
	for _, tc := range []struct {
		name, code string
		retryable  bool
	}{{"not_retryable", "PERSISTENCE_UNKNOWN", false}, {"ordinary_internal", "INTERNAL", true}} {
		t.Run(tc.name, func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			c := newTestClient(t, peer, store, nil)
			connectClientCtx(t, c)
			peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("frameId")
				fc.send(errorFrame(id, tc.code, "failed", tc.retryable, ""))
				return true
			})
			_, err := c.historyScan(context.Background(), "agv_history_once", 7, 13)
			var typed *AGMessageError
			if !errors.As(err, &typed) || string(typed.Code) != tc.code || peer.frameCount(frameHistoryGet) != 1 || peer.frameCount(framePublish) != 0 {
				t.Fatal("non-retryable history changed", err, peer.frameCount(frameHistoryGet))
			}
		})
	}
}

func TestHistoryRecoveryStopsAtFourAttemptsWithoutReady(t *testing.T) {
	c, peer, store := demandClient(t, recentTestGroup("agv_history_failed", 1))
	clock := &historyRecoveryClock{Clock: realClock{}}
	c.cfg.Clock = clock
	c.cfg.AcceptTimeout = 500 * time.Millisecond
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "still unavailable", true, ""))
		return true
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- c.Connect(ctx) }()
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_history_failed"); return s.State == "failed" }) {
		t.Fatal("history failure not observed")
	}
	if peer.frameCount(frameHistoryGet) != 4 || peer.frameCount(framePublish) != 0 || store.receivedSeq("agv_history_failed") != 0 || c.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("permanent failure became ready or retried outside budget", peer.frameCount(frameHistoryGet))
	}
	if !reflect.DeepEqual(clock.waits(), []time.Duration{50 * time.Millisecond, 100 * time.Millisecond, 200 * time.Millisecond}) {
		t.Fatal("backoff", clock.waits())
	}
	_ = c.Close()
	<-done
}

func TestHistoryRecoveryLaterPageKeepsCursorTargetAndOrder(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	store.seedGroup("agv_history_pages", "conv")
	rows := coldRecords(4)
	var second atomic.Int32
	var mu sync.Mutex
	var applied []uint64
	_, _ = c.OnDurableMessage(func(_ context.Context, m DurableMessage) error {
		mu.Lock()
		applied = append(applied, m.Seq)
		mu.Unlock()
		return nil
	})
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		after, _ := f.text("afterSeq")
		if after == "0" {
			fc.send(historyPageFrame(id, "agv_history_pages", 4, 2, true, rows[:2]))
			return true
		}
		if second.Add(1) <= 2 {
			fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry second page", true, ""))
			return true
		}
		fc.send(historyPageFrame(id, "agv_history_pages", 20, 4, true, rows[1:]))
		return true
	})
	if err := c.backfillGroup(context.Background(), "agv_history_pages"); err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool { n, _ := store.LoadAppliedSeq(context.Background(), "agv_history_pages"); return n == 4 }) {
		t.Fatal("history not applied")
	}
	requests := peer.framesOfType(frameHistoryGet)
	if len(requests) != 4 {
		t.Fatal("history attempts", len(requests))
	}
	seen := map[string]bool{}
	var retryLimit int64
	for i, request := range requests {
		id, _ := request.f.text("frameId")
		if seen[id] {
			t.Fatal("frameId reused")
		}
		seen[id] = true
		after, _ := request.f.text("afterSeq")
		limit, _ := request.f.integer("maxRecords")
		if i == 0 {
			if after != "0" {
				t.Fatal("first cursor", after)
			}
			continue
		}
		if i == 1 {
			retryLimit = limit
		}
		if after != "2" || limit != retryLimit {
			t.Fatal("retry moved cursor or page size", after, limit, retryLimit)
		}
	}
	stored, err := store.LoadDurable(context.Background(), "agv_history_pages", 0, 10)
	if err != nil || len(stored) != 4 || store.receivedSeq("agv_history_pages") != 4 {
		t.Fatal("duplicate or moving target", len(stored), err)
	}
	mu.Lock()
	defer mu.Unlock()
	if !reflect.DeepEqual(applied, []uint64{1, 2, 3, 4}) {
		t.Fatal("application reordered or duplicated", applied)
	}
	if peer.frameCount(framePublish) != 0 {
		t.Fatal("history retried a publish")
	}
}

func TestHistoryRecoveryStopsBackoffOnCloseDisconnectAndDeadline(t *testing.T) {
	for _, action := range []string{"close", "disconnect", "deadline"} {
		t.Run(action, func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			clock := &historyRecoveryClock{Clock: realClock{}, started: make(chan time.Duration, 3)}
			cfg := testConfig(peer, store)
			cfg.Clock = clock
			c := newTestClient(t, peer, store, &cfg)
			connectClientCtx(t, c)
			gen, gerr := c.currentConn()
			if gerr != nil {
				t.Fatal(gerr)
			}
			originalConn := peer.lastConn()
			peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("frameId")
				fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry later", true, ""))
				return true
			})
			ctx := context.Background()
			var cancel context.CancelFunc = func() {}
			if action == "deadline" {
				ctx, cancel = context.WithTimeout(ctx, 20*time.Millisecond)
			}
			defer cancel()
			done := make(chan error, 1)
			go func() { _, err := c.historyScanOn(ctx, gen, "agv_history_cancel", 0, 20); done <- err }()
			select {
			case <-clock.started:
			case err := <-done:
				t.Fatalf("read ended before entering retry backoff: %v", err)
			case <-time.After(time.Second):
				t.Fatal("retry backoff missing")
			}
			if action == "close" {
				_ = c.Close()
			}
			if action == "disconnect" {
				gen.cancel()
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("cancelled history succeeded")
				}
				if action == "deadline" && !errors.Is(err, context.DeadlineExceeded) {
					t.Fatal("original deadline lost", err)
				}
			case <-time.After(time.Second):
				t.Fatal("cancel did not stop history")
			}
			count := 0
			for _, f := range peer.framesOfType(frameHistoryGet) {
				if f.conn == originalConn {
					count++
				}
			}
			if count != 1 {
				t.Fatal("old connection sent history after cancellation", count)
			}
		})
	}
}

func TestHistoryRecoveryStopsWhenMembershipChanges(t *testing.T) {
	c, peer, _ := demandClient(t, recentTestGroup("agv_history_membership", 1))
	clock := &historyRecoveryClock{Clock: realClock{}, started: make(chan time.Duration, 3)}
	c.cfg.Clock = clock
	connectClientCtx(t, c)
	before := peer.frameCount(frameHistoryGet)
	gen, gerr := c.currentConn()
	if gerr != nil {
		t.Fatal(gerr)
	}
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry later", true, ""))
		return true
	})
	done := make(chan error, 1)
	go func() {
		_, err := c.historyScanOn(context.Background(), gen, "agv_history_membership", 0, 20)
		done <- err
	}()
	select {
	case <-clock.started:
	case err := <-done:
		t.Fatalf("read ended before retry backoff: %v", err)
	case <-time.After(time.Second):
		t.Fatal("retry backoff missing")
	}
	c.demand.update(gen, "agv_history_membership", func(s *GroupSyncState) { s.MembershipGeneration++ })
	select {
	case err := <-done:
		var typed *AGMessageError
		if !errors.As(err, &typed) || typed.Code != CodeStaleMemberRevision {
			t.Fatal("member generation not fenced", err)
		}
	case <-time.After(time.Second):
		t.Fatal("membership change did not stop history")
	}
	if peer.frameCount(frameHistoryGet) != before+1 {
		t.Fatal("old membership sent another page")
	}
}

func TestHistoryRecoveryDoesNotAdvanceEmptyPageCursor(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	store.seedGroup("agv_history_empty", "conv")
	var count atomic.Int32
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		if count.Add(1) == 1 {
			fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry", true, ""))
		} else {
			fc.send(historyPageFrame(id, "agv_history_empty", 4, 4, false, nil))
		}
		return true
	})
	if err := c.backfillGroup(context.Background(), "agv_history_empty"); err == nil {
		t.Fatal("empty cursor advance accepted")
	}
	if store.receivedSeq("agv_history_empty") != 0 || count.Load() != 2 {
		t.Fatal("empty history advanced cursor or retry not performed", store.receivedSeq("agv_history_empty"), strconv.Itoa(int(count.Load())))
	}
}

func TestHistoryRecoveryKeepsOriginalPageAcceptBudget(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.AcceptTimeout = 90 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry later", true, ""))
		return true
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, err := c.historyScan(ctx, "agv_history_budget", 0, 20)
	if !errors.Is(err, context.DeadlineExceeded) || peer.frameCount(frameHistoryGet) != 2 {
		t.Fatal("page accept budget was refreshed by retry", err, peer.frameCount(frameHistoryGet))
	}
}

func TestHistoryRecoveryDeadlineWhileWriterQueuedDoesNotSend(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	gen, gerr := c.currentConn()
	if gerr != nil {
		t.Fatal(gerr)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	gen.writer.mu.Lock()
	done := make(chan error, 1)
	go func() { _, err := c.historyScanOn(ctx, gen, "agv_history_writer", 0, 20); done <- err }()
	<-ctx.Done()
	gen.writer.mu.Unlock()
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("queued history lost caller deadline", err)
		}
	case <-time.After(time.Second):
		t.Fatal("queued history did not finish")
	}
	if peer.frameCount(frameHistoryGet) != 0 {
		t.Fatal("history was written after its original deadline")
	}
	if _, err := c.historyScan(context.Background(), "agv_history_writer", 0, 20); err != nil {
		t.Fatal("cancelled queued history poisoned the shared writer", err)
	}
	// 同连接的新读回包证明peer已处理前面的帧，不能让异步收帧掩盖旧读迟发。
	if peer.frameCount(frameHistoryGet) != 1 {
		t.Fatal("cancelled queued history reached the peer", peer.frameCount(frameHistoryGet))
	}
	if _, err := c.PublishTransient(context.Background(), "agv_history_writer", "", "fresh-publish", jsonData(map[string]any{"type": "tick"})); err != nil {
		t.Fatal("cancelled queued history broke later publish", err)
	}
	if peer.frameCount(framePublish) != 1 {
		t.Fatal("later explicit publish was missing or repeated")
	}
}

func TestHistoryRecoveryStopsWhenLegacyMembershipChanges(t *testing.T) {
	for _, exists := range []bool{false, true} {
		t.Run(strconv.FormatBool(exists), func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			clock := &historyRecoveryClock{Clock: realClock{}, started: make(chan time.Duration, 3)}
			cfg := testConfig(peer, store)
			cfg.Clock = clock
			c := newTestClient(t, peer, store, &cfg)
			connectClientCtx(t, c)
			if exists {
				store.seedGroup("agv_history_legacy", "conv")
			}
			peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("frameId")
				fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry later", true, ""))
				return true
			})
			done := make(chan error, 1)
			go func() { _, err := c.historyScan(context.Background(), "agv_history_legacy", 0, 20); done <- err }()
			select {
			case <-clock.started:
			case err := <-done:
				t.Fatalf("read ended before retry: %v", err)
			case <-time.After(time.Second):
				t.Fatal("backoff missing")
			}
			store.mu.Lock()
			state := store.groups["agv_history_legacy"]
			state.GroupID = "agv_history_legacy"
			state.MembershipGeneration++
			store.groups[state.GroupID] = state
			store.mu.Unlock()
			select {
			case err := <-done:
				var typed *AGMessageError
				if !errors.As(err, &typed) || typed.Code != CodeStaleMemberRevision {
					t.Fatal("legacy membership not fenced", err)
				}
			case <-time.After(time.Second):
				t.Fatal("legacy history did not stop")
			}
			if peer.frameCount(frameHistoryGet) != 1 {
				t.Fatal("history sent after legacy membership changed")
			}
		})
	}
}

type historyRecoveryReadFailureStore struct {
	*memStore
	fail atomic.Bool
}

func (s *historyRecoveryReadFailureStore) LoadGroupState(ctx context.Context, id string) (GroupState, bool, error) {
	if s.fail.Load() {
		return GroupState{}, false, errors.New("local group state unavailable")
	}
	return s.memStore.LoadGroupState(ctx, id)
}
func TestHistoryRecoveryStopsWhenLegacyMembershipReadFails(t *testing.T) {
	peer, base := newFakePeer(t), newMemStore()
	store := &historyRecoveryReadFailureStore{memStore: base}
	clock := &historyRecoveryClock{Clock: realClock{}, started: make(chan time.Duration, 3)}
	cfg := testConfig(peer, store)
	cfg.Clock = clock
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "retry later", true, ""))
		return true
	})
	done := make(chan error, 1)
	go func() { _, err := c.historyScan(context.Background(), "agv_history_store", 0, 20); done <- err }()
	select {
	case <-clock.started:
	case err := <-done:
		t.Fatalf("read ended before retry: %v", err)
	case <-time.After(time.Second):
		t.Fatal("backoff missing")
	}
	store.fail.Store(true)
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("unreadable membership became success")
		}
	case <-time.After(time.Second):
		t.Fatal("unreadable membership did not stop")
	}
	if peer.frameCount(frameHistoryGet) != 1 {
		t.Fatal("history sent after membership read failure")
	}
}

func TestHistoryRecoveryQueuedWriterRechecksMembershipBeforeSend(t *testing.T) {
	for _, modern := range []bool{false, true} {
		t.Run(strconv.FormatBool(modern), func(t *testing.T) {
			var c *Client
			var peer *fakePeer
			var store *memStore
			if modern {
				c, peer, store = demandClient(t, recentTestGroup("agv_history_queued_member", 1))
			} else {
				peer, store = newFakePeer(t), newMemStore()
				c = newTestClient(t, peer, store, nil)
			}
			connectClientCtx(t, c)
			if !modern {
				store.seedGroup("agv_history_queued_member", "conv")
			}
			gen, gerr := c.currentConn()
			if gerr != nil {
				t.Fatal(gerr)
			}
			before := peer.frameCount(frameHistoryGet)
			gen.writer.mu.Lock()
			locked := true
			defer func() {
				if locked {
					gen.writer.mu.Unlock()
				}
			}()
			done := make(chan error, 1)
			go func() {
				_, err := c.historyScanOn(context.Background(), gen, "agv_history_queued_member", 0, 20)
				done <- err
			}()
			if !waitFor(t, time.Second, func() bool {
				c.mu.Lock()
				defer c.mu.Unlock()
				for _, exchange := range c.pending {
					if exchange.kind == "history_get" {
						return true
					}
				}
				return false
			}) {
				t.Fatal("history did not queue behind writer")
			}
			if modern {
				c.demand.update(gen, "agv_history_queued_member", func(s *GroupSyncState) { s.MembershipGeneration++ })
			} else {
				store.mu.Lock()
				state := store.groups["agv_history_queued_member"]
				state.MembershipGeneration++
				store.groups[state.GroupID] = state
				store.mu.Unlock()
			}
			gen.writer.mu.Unlock()
			locked = false
			select {
			case err := <-done:
				var typed *AGMessageError
				if !errors.As(err, &typed) || typed.Code != CodeStaleMemberRevision {
					t.Fatal("queued stale member read not rejected", err)
				}
			case <-time.After(time.Second):
				t.Fatal("queued stale member read hung")
			}
			if _, err := c.historyScanOn(context.Background(), gen, "agv_history_queued_member", 0, 20); err != nil {
				t.Fatal("new member read failed", err)
			}
			if peer.frameCount(frameHistoryGet) != before+1 {
				t.Fatal("old member history reached peer after writer wait", peer.frameCount(frameHistoryGet)-before)
			}
		})
	}
}

func TestHistoryRecoveryNextReconcileTickRestoresFailedGroup(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	const groupID = "agv_history_auto_recovery"
	group := recentTestGroup(groupID, 1)
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(group))
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{group}, "nextCursor": ""}))
	peer.setHistory(groupID, coldRecords(3))
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	cfg.ReconcileInterval = 250 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	var unavailable atomic.Bool
	unavailable.Store(true)
	var failures atomic.Int32
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		if !unavailable.Load() {
			return false
		}
		failures.Add(1)
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "PERSISTENCE_UNKNOWN", "history temporarily unavailable", true, ""))
		return true
	})
	failed := make(chan GroupSyncState, 1)
	stop := c.SubscribeGroupSyncStates(func(s GroupSyncState) {
		if s.GroupID == groupID && s.State == "failed" {
			select {
			case failed <- s:
			default:
			}
		}
	})
	defer stop()
	var mu sync.Mutex
	var applied []uint64
	_, _ = c.OnDurableMessage(func(_ context.Context, m DurableMessage) error {
		mu.Lock()
		applied = append(applied, m.Seq)
		mu.Unlock()
		return nil
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	connected := make(chan error, 1)
	go func() { connected <- c.Connect(ctx) }()
	select {
	case state := <-failed:
		if state.ErrorCode != CodePersistenceUnknown || failures.Load() != 4 || peer.frameCount(frameHistoryGet) != 4 {
			t.Fatal("first pass did not exhaust exactly four typed history attempts", state, failures.Load())
		}
	case err := <-connected:
		t.Fatal("Connect ended before history failure was observed", err)
	case <-ctx.Done():
		t.Fatal("history failure was not observed", ctx.Err())
	}
	if c.LinkState(LinkGroupMessage) == LinkReady || store.receivedSeq(groupID) != 0 || store.appliedSeq(groupID) != 0 {
		t.Fatal("failed history pass reported readiness or advanced cursors")
	}
	originalGen, err := c.currentConn()
	if err != nil {
		t.Fatal(err)
	}
	// 仅解除服务端夹具错误；恢复只能来自既有reconcile tick，不手动Sync或重连。
	unavailable.Store(false)
	select {
	case err := <-connected:
		if err != nil {
			t.Fatal("existing reconcile did not restore the same Client", err)
		}
	case <-ctx.Done():
		t.Fatal("existing reconcile did not restore readiness", ctx.Err())
	}
	currentGen, err := c.currentConn()
	state, _ := c.GetGroupSyncState(groupID)
	if err != nil || currentGen != originalGen || peer.connCount() != 1 || state.State != "ready" || state.TargetSeq != 3 || state.ReceivedSeq != 3 || state.AppliedSeq != 3 {
		t.Fatal("recovery changed connection or did not reach its exact target", state, err, peer.connCount())
	}
	requests := peer.framesOfType(frameHistoryGet)
	if len(requests) < 5 || failures.Load() != 4 {
		t.Fatal("next tick did not recover after the exhausted pass", len(requests), failures.Load())
	}
	for _, request := range requests[:5] {
		id, _ := request.f.text("groupId")
		after, _ := request.f.text("afterSeq")
		limit, _ := request.f.integer("maxRecords")
		if id != groupID || after != "0" || limit != HistoryPageDefaultLimit {
			t.Fatal("automatic recovery changed the original page request", id, after, limit)
		}
	}
	rows, loadErr := store.LoadDurable(ctx, groupID, 0, 10)
	if loadErr != nil || len(rows) != 3 || store.receivedSeq(groupID) != 3 || store.appliedSeq(groupID) != 3 {
		t.Fatal("automatic history recovery lost or duplicated rows", len(rows), loadErr)
	}
	mu.Lock()
	defer mu.Unlock()
	if !reflect.DeepEqual(applied, []uint64{1, 2, 3}) || peer.frameCount(framePublish) != 0 {
		t.Fatal("automatic history recovery reordered application or published", applied, peer.frameCount(framePublish))
	}
}
