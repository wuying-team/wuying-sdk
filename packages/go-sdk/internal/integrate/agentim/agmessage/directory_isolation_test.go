package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

func directoryGateFixture(t *testing.T) (*onDemandSync, *activeConn) {
	t.Helper()
	c := &Client{cfg: DefaultConfig(), pending: map[string]*pendingExchange{}}
	c.cfg.Clock = realClock{}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	gen := &activeConn{ctx: ctx, cancel: cancel}
	d := newOnDemand(c)
	d.gen = gen
	return d, gen
}

func TestDirectoryBackgroundSerialGapAndCancel(t *testing.T) {
	d, gen := directoryGateFixture(t)
	finish, err := d.beginBackgroundDirectoryCall(gen.ctx, gen)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(gen.ctx, 30*time.Millisecond)
	defer cancel()
	if _, err = d.beginBackgroundDirectoryCall(ctx, gen); err == nil {
		t.Fatal("parallel directory admitted")
	}
	start := time.Now()
	finish()
	finish, err = d.beginBackgroundDirectoryCall(gen.ctx, gen)
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < directoryBackgroundGap {
		t.Fatal("missing completion-to-next-request gap")
	}
	finish()
	gen.cancel()
	start = time.Now()
	if _, err = d.beginBackgroundDirectoryCall(gen.ctx, gen); err == nil {
		t.Fatal("cancelled connection admitted")
	}
	if time.Since(start) > 50*time.Millisecond {
		t.Fatal("cancel did not interrupt pacing")
	}
}

// 可推进的测试时钟只用于单协程有限让行测试，不依赖真实5秒睡眠。
type directoryFastClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *directoryFastClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *directoryFastClock) NewTimer(d time.Duration) Timer {
	c.mu.Lock()
	c.now = c.now.Add(d)
	now := c.now
	c.mu.Unlock()
	ch := make(chan time.Time, 1)
	ch <- now
	return directoryFastTimer{ch}
}

type directoryFastTimer struct{ ch chan time.Time }

func (t directoryFastTimer) C() <-chan time.Time { return t.ch }
func (t directoryFastTimer) Stop()               {}

func TestDirectoryBackgroundYieldsToBusinessButDoesNotStarve(t *testing.T) {
	d, gen := directoryGateFixture(t)
	clock := &directoryFastClock{now: time.Now()}
	d.c.cfg.Clock = clock
	d.c.pending["foreground"] = &pendingExchange{kind: "call"} // 含流式call和主动目录查询。
	start := clock.Now()
	finish, err := d.beginBackgroundDirectoryCall(gen.ctx, gen)
	if err != nil {
		t.Fatal(err)
	}
	if got := clock.Now().Sub(start); got != directoryBusinessYieldLimit {
		t.Fatalf("yield=%v", got)
	}
	finish()
	delete(d.c.pending, "foreground")
	d.c.pending["background"] = &pendingExchange{kind: "directory"}
	start = clock.Now()
	finish, err = d.beginBackgroundDirectoryCall(gen.ctx, gen)
	if err != nil {
		t.Fatal(err)
	}
	if got := clock.Now().Sub(start); got != directoryBackgroundGap {
		t.Fatalf("directory incorrectly counted as business: %v", got)
	}
	finish()
}

// 显式刷新跨页时保持目录所有权，不能反复夹入等待慢历史的后台增量。
func TestDirectoryExplicitRefreshKeepsPriorityAcrossPages(t *testing.T) {
	p, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, p, store, nil) // 全量模式不启动按需目录循环。
	connectClientCtx(t, c)
	gen, _ := c.currentConn()
	d := newOnDemand(c)
	d.gen = gen
	d.directoryState = DirectoryState{Bootstrapped: true, ChangesCursor: "fake-tail"}
	rows := make([]any, 101)
	for i := range rows {
		rows[i] = recentTestGroup(fmt.Sprintf("agv_explicit_%03d", i), 1)
	}
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": rows, "nextCursor": ""}))
	firstPage := make(chan recordedFrame, 1)
	var first sync.Once
	p.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListVirtualGroupsV1 {
			return false
		}
		held := false
		first.Do(func() { held = true; firstPage <- recordedFrame{conn: fc, f: f} })
		return held
	})
	// 模拟正在等待历史回包的业务请求，后台必须按既有五秒上限让行。
	c.mu.Lock()
	c.pending["held-history"] = &pendingExchange{kind: "history_get"}
	c.mu.Unlock()
	defer func() { c.mu.Lock(); delete(c.pending, "held-history"); c.mu.Unlock() }()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	refreshed := make(chan error, 1)
	go func() { refreshed <- d.fullReconcile(ctx, gen, true) }()
	var request recordedFrame
	select {
	case request = <-firstPage:
	case <-ctx.Done():
		t.Fatal("explicit first page did not arrive", ctx.Err())
	}
	backgroundCtx, stopBackground := context.WithCancel(context.Background())
	defer stopBackground()
	started, background := make(chan struct{}), make(chan error, 1)
	go func() {
		close(started)
		background <- d.incremental(backgroundCtx, gen)
	}()
	<-started
	// 只用于让竞争者进入目录准入等待，不代替完成断言。
	time.Sleep(10 * time.Millisecond)
	p.defaultHandle(request.conn, request.f)
	select {
	case err := <-refreshed:
		if err != nil {
			t.Fatal("explicit refresh inherited background pacing between pages", err)
		}
	case <-ctx.Done():
		stopBackground()
		<-refreshed
		t.Fatal("explicit refresh waited for background history pacing", ctx.Err())
	}
	if got := len(store.baselineSnapshot()); got != len(rows) {
		t.Fatalf("explicit directory has %d groups, want %d", got, len(rows))
	}
	c.mu.Lock()
	delete(c.pending, "held-history")
	c.mu.Unlock()
	select {
	case err := <-background:
		if err != nil {
			t.Fatal("background increment did not resume after explicit refresh", err)
		}
	case <-ctx.Done():
		t.Fatal("background increment starved after explicit refresh", ctx.Err())
	}
}

func TestDirectoryQueuedRefreshCancellationDoesNotWaitForActiveScan(t *testing.T) {
	c, p, _ := demandClient(t, recentTestGroup("agv_hot", 1))
	c.cfg.AcceptTimeout = testConfig(p, c.store).AcceptTimeout
	connectClientCtx(t, c)
	firstPage := make(chan recordedFrame, 1)
	var first sync.Once
	p.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListVirtualGroupsV1 {
			return false
		}
		held := false
		first.Do(func() { held = true; firstPage <- recordedFrame{conn: fc, f: f} })
		return held
	})
	ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	active := make(chan error, 1)
	go func() { active <- c.RefreshGroupDirectory(ctx) }()
	var request recordedFrame
	select {
	case request = <-firstPage:
	case <-ctx.Done():
		t.Fatal("active scan did not reach first page", ctx.Err())
	}
	queuedCtx, cancelQueued := context.WithCancel(ctx)
	defer cancelQueued()
	started, queued := make(chan struct{}), make(chan error, 1)
	go func() { close(started); queued <- c.RefreshGroupDirectory(queuedCtx) }()
	<-started
	select {
	case err := <-queued:
		t.Fatal("queued refresh completed before cancellation", err)
	case <-time.After(10 * time.Millisecond):
	}
	cancelQueued()
	select {
	case err := <-queued:
		if !errors.Is(err, context.Canceled) {
			t.Fatal("queued refresh cancellation", err)
		}
	case <-time.After(time.Second):
		t.Fatal("cancelled refresh waited for another caller's active scan")
	}
	select {
	case err := <-active:
		t.Fatal("queued caller cancellation ended the active scan", err)
	default:
	}
	p.defaultHandle(request.conn, request.f)
	select {
	case err := <-active:
		if err != nil {
			t.Fatal("active scan failed after another caller cancelled", err)
		}
	case <-ctx.Done():
		t.Fatal("active scan did not finish", ctx.Err())
	}
	if err := c.RefreshGroupDirectory(ctx); err != nil {
		t.Fatal("cancelled waiter leaked directory ownership", err)
	}
}

func TestDirectoryGateConnectionCancellationAndReuse(t *testing.T) {
	for _, occupied := range []bool{false, true} {
		t.Run(fmt.Sprint("occupied=", occupied), func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			gen := &activeConn{ctx: ctx, cancel: cancel}
			d := &onDemandSync{gen: gen} // 门闩零值也可直接使用。
			var release func()
			if occupied {
				var err error
				release, err = d.lockDirectory(context.Background(), gen)
				if err != nil {
					t.Fatal(err)
				}
			}
			cancel()
			done := make(chan error, 1)
			go func() {
				unlock, err := d.lockDirectory(context.Background(), gen)
				if err == nil {
					unlock()
				}
				done <- err
			}()
			select {
			case err := <-done:
				if !errors.Is(err, context.Canceled) {
					t.Fatal("cancelled connection acquired directory ownership", err)
				}
			case <-time.After(time.Second):
				t.Fatal("connection cancellation waited for directory ownership")
			}
			if release != nil {
				release()
			}
			next := &activeConn{ctx: context.Background()}
			d.mu.Lock()
			d.gen = next
			d.mu.Unlock()
			nextCtx, stop := context.WithTimeout(context.Background(), time.Second)
			defer stop()
			unlock, err := d.lockDirectory(nextCtx, next)
			if err != nil {
				t.Fatal("cancelled admission leaked ownership into the next connection", err)
			}
			unlock()
		})
	}
}

func TestDirectoryFullScanWaitsForAllHotGroupsNotFirstReady(t *testing.T) {
	p, store := newFakePeer(t), newMemStore()
	a, b := recentTestGroup("agv_a", 2), recentTestGroup("agv_b", 1)
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(a, b))
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a, b}, "nextCursor": ""}))
	p.setHistory("agv_a", coldRecords(1))
	p.setHistory("agv_b", coldRecords(1))
	blocked := make(chan recordedFrame, 1)
	p.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _, _ := f.optText("groupId")
		if id == "agv_b" {
			select {
			case blocked <- recordedFrame{conn: fc, f: f}:
			default:
			}
			return true
		}
		return false
	})
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	cfg.DirectoryReconcileInterval = 10 * time.Millisecond
	c := newTestClient(t, p, store, &cfg)
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	var held recordedFrame
	select {
	case held = <-blocked:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	count := func() int {
		n := 0
		for _, r := range p.framesOfType(frameCall) {
			op, _, _ := r.f.optText("operation")
			if op == OpListVirtualGroupsV1 {
				n++
			}
		}
		return n
	}
	time.Sleep(70 * time.Millisecond)
	c.demand.wakeDirectory()
	if count() != 0 {
		t.Fatal("full metadata scan started before remaining hot history completed")
	}
	if c.demand.directoryPrioritySettled() {
		t.Fatal("first Ready treated as all hot groups complete")
	}
	p.defaultHandle(held.conn, held.f)
	if !waitFor(t, 2*time.Second, func() bool { return count() > 0 }) {
		t.Fatal("full scan did not resume after hot completion")
	}
}

func TestDirectorySlowReplyAllowsPublishHistoryAndDelivery(t *testing.T) {
	p, store := newFakePeer(t), newMemStore()
	g := recentTestGroup("agv_a", 1)
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(g))
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{g}, "nextCursor": ""}))
	p.setHistory("agv_a", coldRecords(1))
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	c := newTestClient(t, p, store, &cfg)
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	held := make(chan recordedFrame, 1)
	p.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _, _ := f.optText("operation")
		if op == OpListVirtualGroupsV1 {
			held <- recordedFrame{conn: fc, f: f}
			return true
		}
		return false
	})
	gen, _ := c.currentConn()
	done := make(chan error, 1)
	go func() { _, err := c.demand.backgroundListVirtualGroups(ctx, gen, ""); done <- err }()
	var request recordedFrame
	select {
	case request = <-held:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if _, err := c.PublishDurable(ctx, "agv_a", "", "while-slow", json.RawMessage(`{"type":"test"}`)); err != nil {
		t.Fatal(err)
	}
	if messages, err := c.GetHistory(ctx, "agv_a", 0, 50); err != nil || len(messages) == 0 {
		t.Fatalf("history=%d err=%v", len(messages), err)
	}
	received := make(chan struct{}, 1)
	_, _ = c.OnTransientMessage(func(context.Context, TransientMessage) error { received <- struct{}{}; return nil })
	p.pushDelivery(p.lastConn(), "agv_a", "live", "live-id", "other", DeliveryClassTransient, nil, json.RawMessage(`{"type":"test"}`))
	select {
	case <-received:
	case <-ctx.Done():
		t.Fatal("delivery blocked")
	}
	select {
	case err := <-done:
		t.Fatalf("directory should still be held: %v", err)
	default:
	}
	p.defaultHandle(request.conn, request.f)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestDirectoryEmptyAndExplicitAllModesHaveNoHotGateDeadlock(t *testing.T) {
	d, _ := directoryGateFixture(t)
	if !d.directoryPrioritySettled() {
		t.Fatal("empty priority is blocked")
	}
	d.c.cfg.InitialSync = &InitialSyncConfig{WaitForAllGroups: true}
	if !d.directoryPrioritySettled() {
		t.Fatal("explicit all-group mode blocked by empty priority")
	}
	d.priority["g"] = true
	d.states["g"] = GroupSyncState{State: "syncing"}
	if d.directoryPrioritySettled() {
		t.Fatal("unfinished hot group admitted")
	}
	d.states["g"] = GroupSyncState{State: "ready"}
	if !d.directoryPrioritySettled() {
		t.Fatal("completed hot group blocked")
	}
}
