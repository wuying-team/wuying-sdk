package agmessage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// 使用真实 Connect -> start -> restorePendingSyncs，不能只手工构造后台队列。
func pendingForegroundFixture(t *testing.T, count int) (*Client, *fakePeer, *memStore, []string, func(string)) {
	t.Helper()
	return pendingForegroundReplayFixture(t, count, 0)
}

func pendingForegroundReplayFixture(t *testing.T, count, replayCount int) (*Client, *fakePeer, *memStore, []string, func(string)) {
	t.Helper()
	p, store := newFakePeer(t), newMemStore()
	hot := recentTestGroup("agv_hot", 2)
	groups := []map[string]any{hot, recentTestGroup("agv_manual", 1)}
	ids := make([]string, count)
	state := DirectoryState{InitialServerTimeMs: time.Now().UnixMilli(), LastFullReconcileMs: time.Now().UnixMilli(), Bootstrapped: true, ChangesCursor: "fake-tail"}
	for i := range ids {
		ids[i] = fmt.Sprintf("agv_pending_%04d", i)
		groups = append(groups, recentTestGroup(ids[i], 1))
		state.PendingSyncs = append(state.PendingSyncs, DirectoryPendingSync{GroupID: ids[i], MembershipGeneration: 1})
		if i < replayCount {
			state.PendingChanges = append(state.PendingChanges, GroupChange{GroupID: ids[i], Event: "joined", MembershipGeneration: 1, JoinedAtMs: 1})
			state.PendingNextCursor = "restored-tail"
		}
	}
	joined := recentTestGroup("agv_joined", 1)
	joined["joinedAtMs"] = time.Now().UnixMilli() + 1000
	groups = append(groups, joined)
	if err := store.SaveDirectoryState(context.Background(), state); err != nil {
		t.Fatal(err)
	}
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(hot))
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": groups, "nextCursor": ""}))
	p.setHistory("agv_manual", coldRecords(3))
	p.setHistory("agv_joined", coldRecords(3))
	var heldMu sync.Mutex
	held := map[string]recordedFrame{}
	p.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("groupId")
		if !strings.HasPrefix(id, "agv_pending_") {
			return false
		}
		heldMu.Lock()
		held[id] = recordedFrame{conn: fc, f: f}
		heldMu.Unlock()
		return true
	})
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	cfg.AcceptTimeout, cfg.SyncTimeout = 60*time.Second, 60*time.Second
	c := newTestClient(t, p, store, &cfg)
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool {
		heldMu.Lock()
		defer heldMu.Unlock()
		return len(held) >= 2
	}) {
		t.Fatal("restored background tasks did not start")
	}
	return c, p, store, ids, func(id string) {
		t.Helper()
		// running 在发起权限核验前设置；必须等真实历史请求到达再释放。
		if !waitFor(t, time.Second, func() bool {
			heldMu.Lock()
			defer heldMu.Unlock()
			_, ok := held[id]
			return ok
		}) {
			t.Fatalf("history request did not arrive for %s", id)
		}
		heldMu.Lock()
		r, ok := held[id]
		delete(held, id)
		heldMu.Unlock()
		if !ok {
			t.Fatalf("no held history for %s", id)
		}
		p.defaultHandle(r.conn, r.f)
	}
}

func pendingTaskCounts(d *onDemandSync) (total, running, urgent int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, task := range d.tasks {
		total++
		if task.running {
			running++
		}
		if task.urgent {
			urgent++
		}
	}
	return
}

func TestRestoredPendingSyncsReserveForegroundLane(t *testing.T) {
	c, _, store, ids, _ := pendingForegroundFixture(t, 1000)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := c.SyncGroup(ctx, "agv_manual"); err != nil {
		t.Fatalf("manual group waited behind restored pending tasks: %v", err)
	}
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_joined", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: time.Now().UnixMilli() + 1000})
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_joined"); return s.State == "ready" }) {
		t.Fatal("real-time join waited behind restored pending tasks")
	}
	for _, id := range []string{"agv_manual", "agv_joined"} {
		if state, _ := c.GetGroupSyncState(id); state.State != "ready" || state.TargetSeq != 3 || state.ReceivedSeq != 3 || state.AppliedSeq != 3 {
			t.Fatalf("foreground group history was not fully applied: %+v", state)
		}
	}
	if !waitFor(t, time.Second, func() bool {
		total, running, urgent := pendingTaskCounts(c.demand)
		return total == 1000 && running == 2 && urgent == 0
	}) {
		total, running, urgent := pendingTaskCounts(c.demand)
		t.Fatalf("restored queue total=%d running=%d urgent=%d", total, running, urgent)
	}
	for _, id := range ids {
		if s, _ := c.GetGroupSyncState(id); s.State == "ready" {
			t.Fatalf("blocked or queued old task became ready: %s", id)
		}
	}
	if len(store.directorySnapshot().PendingSyncs) != 1000 {
		t.Fatal("incomplete restored tasks were cleared")
	}
	t.Log("1000 restored tasks: two background workers blocked; manual group and real-time join completed")
}

func TestRestoredPendingPromotionReusesTaskAndWaiterCancellation(t *testing.T) {
	c, p, _, ids, release := pendingForegroundFixture(t, 1000)
	// 点开已经运行的后台任务，只增加等待者，不能抢占或更换任务。
	c.demand.mu.Lock()
	var running *groupSyncTask
	for _, task := range c.demand.tasks {
		if task.running {
			running = task
			break
		}
	}
	c.demand.mu.Unlock()
	if running == nil {
		t.Fatal("no running background task")
	}
	runningCtx, runningCancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer runningCancel()
	if err := c.SyncGroup(runningCtx, running.id); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("running background waiter: %v", err)
	}
	c.demand.mu.Lock()
	untouched := c.demand.tasks[running.id] == running && running.running && !running.urgent && running.ctx.Err() == nil
	c.demand.mu.Unlock()
	if !untouched {
		t.Fatal("manual waiter preempted or replaced a running background task")
	}
	id := ids[len(ids)-1]
	c.demand.mu.Lock()
	original := c.demand.tasks[id]
	if original == nil || original.running {
		c.demand.mu.Unlock()
		t.Fatal("promotion target is not queued")
	}
	c.demand.mu.Unlock()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	first := make(chan error, 1)
	go func() { first <- c.SyncGroup(ctx, id) }()
	if !waitFor(t, time.Second, func() bool {
		c.demand.mu.Lock()
		defer c.demand.mu.Unlock()
		return c.demand.tasks[id] == original && original.running
	}) {
		t.Fatal("queued restored task was not promoted into the foreground lane")
	}
	cancel()
	if err := <-first; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled waiter: %v", err)
	}
	c.demand.mu.Lock()
	same, taskErr := c.demand.tasks[id] == original, original.ctx.Err()
	c.demand.mu.Unlock()
	if !same || taskErr != nil {
		t.Fatal("waiter cancellation replaced or cancelled the shared task")
	}
	if _, running, _ := pendingTaskCounts(c.demand); running != 3 {
		t.Fatalf("worker concurrency=%d, want two background plus one foreground", running)
	}
	// 第二个同步调用也复用正在运行的任务，等待者超时不能取消共同任务。
	otherCtx, otherCancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer otherCancel()
	if err := c.SyncGroup(otherCtx, id); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("second waiter: %v", err)
	}
	c.demand.mu.Lock()
	same, taskErr = c.demand.tasks[id] == original, original.ctx.Err()
	c.demand.mu.Unlock()
	if !same || taskErr != nil {
		t.Fatal("second waiter replaced or cancelled the running task")
	}
	release(id)
	select {
	case <-original.done:
		if original.err != nil {
			t.Fatal(original.err)
		}
	case <-time.After(time.Second):
		t.Fatal("shared task did not finish after release")
	}
	calls := 0
	for _, r := range p.framesOfType(frameHistoryGet) {
		groupID, _ := r.f.text("groupId")
		if groupID == id {
			calls++
		}
	}
	if calls != 1 {
		t.Fatalf("shared group history requests=%d, want 1", calls)
	}
}

// 完整目录对账不能把恢复中的存量任务批量提升；显式旧全量模式保持原语义。
// 使用已完成扫描的持久检查点，隔离目录后台 RPC 的五秒让行，与 worker 调度独立断言。
func TestDirectoryReconcileKeepsRestoredTasksInBackground(t *testing.T) {
	for _, waitAll := range []bool{false, true} {
		t.Run(fmt.Sprint("waitAll=", waitAll), func(t *testing.T) {
			p, store := newFakePeer(t), newMemStore()
			cfg := testConfig(p, store)
			cfg.InitialSync = &InitialSyncConfig{WaitForAllGroups: waitAll}
			c := newTestClient(t, p, store, &cfg)
			d := newOnDemand(c)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			gen := &activeConn{client: c, ctx: ctx, cancel: cancel}
			d.gen = gen
			d.directoryState.Scan = &DirectoryScanState{C0Valid: true, Scanned: true, CaughtUp: true, CatchupCursor: "fake-tail"}
			for i := 0; i < 20; i++ {
				id := fmt.Sprintf("agv_pending_%04d", i)
				d.directoryState.PendingSyncs = append(d.directoryState.PendingSyncs, DirectoryPendingSync{GroupID: id, MembershipGeneration: 1})
				d.directoryState.Scan.Groups = append(d.directoryState.Scan.Groups, VisibleGroup{GroupID: id, MembershipGeneration: 1, Status: GroupStatusReady})
			}
			if err := d.restorePendingSyncs(ctx, gen); err != nil {
				t.Fatal(err)
			}
			if err := d.fullReconcile(ctx, gen, true); err != nil {
				t.Fatal(err)
			}
			for id, task := range d.tasks {
				defer task.cancel()
				if task.urgent != waitAll {
					t.Fatalf("full directory reconcile task %s urgent=%v waitAll=%v", id, task.urgent, waitAll)
				}
			}
		})
	}
}

// 崩溃后旧变化页仍需权威核验并提交游标，但不能把旧 PendingSync 批量提升到前台。
func TestRestoredPendingChangeReplayReservesForegroundLane(t *testing.T) {
	c, _, store, _, _ := pendingForegroundReplayFixture(t, 1000, 10)
	if !waitFor(t, 7*time.Second, func() bool { return len(c.demand.stateSnapshot().PendingChanges) == 0 }) {
		t.Fatal("persisted old change replay did not finish")
	}
	if total, running, urgent := pendingTaskCounts(c.demand); total != 1000 || running != 2 || urgent != 0 {
		t.Fatalf("persisted old change replay stole foreground capacity: total=%d running=%d urgent=%d", total, running, urgent)
	}
	if len(store.directorySnapshot().PendingSyncs) != 1000 {
		t.Fatal("old change replay cleared incomplete pending tasks")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := c.SyncGroup(ctx, "agv_manual"); err != nil {
		t.Fatalf("manual group blocked after persisted old change replay: %v", err)
	}
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_joined", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: time.Now().UnixMilli() + 1000})
	if !waitFor(t, time.Second, func() bool {
		state, _ := c.GetGroupSyncState("agv_joined")
		return state.State == "ready" && state.AppliedSeq == 3
	}) {
		t.Fatal("real-time new join blocked after persisted old change replay")
	}
}

// 实时收到同代际旧通知，也只恢复原任务；手动 SyncGroup 仍可随后显式提升。
func TestRestoredPendingRealtimeDuplicateStaysBackground(t *testing.T) {
	c, _, _, ids, release := pendingForegroundFixture(t, 1000)
	id := ids[len(ids)-1]
	c.demand.mu.Lock()
	original := c.demand.tasks[id]
	c.demand.mu.Unlock()
	gen, _ := c.currentConn()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.demand.applyChangesWithBackground(ctx, gen, []GroupChange{{GroupID: id, Event: "joined", MembershipGeneration: 1, JoinedAtMs: time.Now().UnixMilli() + 1000}}, false); err != nil {
		t.Fatal(err)
	}
	c.demand.mu.Lock()
	unchanged := c.demand.tasks[id] == original && !original.urgent && !original.running
	c.demand.mu.Unlock()
	if !unchanged {
		t.Fatal("same-generation old live notification promoted or replaced a restored task")
	}
	done := make(chan error, 1)
	go func() { done <- c.SyncGroup(ctx, id) }()
	release(id)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// 旧待办之外的新成员代际仍可使用前台槽，不能被同代际去重规则误挡。
func TestRestoredPendingNewGenerationCanUseForegroundLane(t *testing.T) {
	c, p, _, ids, release := pendingForegroundFixture(t, 1000)
	id := ids[len(ids)-1]
	groups := []map[string]any{recentTestGroup("agv_hot", 2), recentTestGroup("agv_manual", 1), recentTestGroup("agv_joined", 1)}
	for _, oldID := range ids {
		g := recentTestGroup(oldID, 1)
		if oldID == id {
			g["membershipGeneration"] = uint64(2)
			g["memberRevision"] = uint64(2)
		}
		groups = append(groups, g)
	}
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": groups, "nextCursor": ""}))
	gen, _ := c.currentConn()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	// 旧代提示即使读到权威新代际，也不能借此占用前台。
	if err := c.demand.applyChangesWithBackground(ctx, gen, []GroupChange{{GroupID: id, Event: "joined", MembershipGeneration: 1}}, false); err != nil {
		t.Fatal(err)
	}
	c.demand.mu.Lock()
	staleTask := c.demand.tasks[id]
	staleHintStayedBackground := staleTask != nil && !staleTask.urgent && !staleTask.running
	c.demand.mu.Unlock()
	if !staleHintStayedBackground {
		t.Fatal("stale membership hint promoted the authoritative newer generation")
	}
	if err := c.demand.applyChangesWithBackground(ctx, gen, []GroupChange{{GroupID: id, Event: "joined", MembershipGeneration: 2}}, false); err != nil {
		t.Fatal(err)
	}
	c.demand.mu.Lock()
	task := c.demand.tasks[id]
	urgent := task != nil && task.urgent
	c.demand.mu.Unlock()
	if !urgent {
		t.Fatal("new membership generation did not receive foreground capacity")
	}
	release(id)
	select {
	case <-task.done:
		if task.err != nil {
			t.Fatal(task.err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if state, _ := c.GetGroupSyncState(id); state.State != "ready" || state.MembershipGeneration != 2 {
		t.Fatalf("new membership generation did not become ready: %+v", state)
	}
}

// 当前连接的后台扫描先发现新群，随后真实 joined 同代际到达时应提升同一排队任务。
func TestCurrentSessionBackgroundDiscoveryCanPromoteOnLiveJoin(t *testing.T) {
	c, _, _, _, _ := pendingForegroundFixture(t, 1000)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := c.RefreshGroupDirectory(ctx); err != nil {
		t.Fatal(err)
	}
	c.demand.mu.Lock()
	original := c.demand.tasks["agv_joined"]
	background := original != nil && !original.running && !original.urgent
	c.demand.mu.Unlock()
	if !background {
		t.Fatal("full directory did not enqueue current-session new group in background")
	}
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_joined", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: time.Now().UnixMilli() + 1000})
	select {
	case <-original.done:
		if original.err != nil {
			t.Fatal(original.err)
		}
	case <-time.After(time.Second):
		t.Fatal("current-session background discovery was not promoted by matching live joined")
	}
	if state, _ := c.GetGroupSyncState("agv_joined"); state.State != "ready" || state.AppliedSeq != 3 {
		t.Fatalf("promoted current-session group did not apply full history: %+v", state)
	}
	if total, running, urgent := pendingTaskCounts(c.demand); total != 1000 || running != 2 || urgent != 0 {
		t.Fatalf("live promotion affected restored background tasks: total=%d running=%d urgent=%d", total, running, urgent)
	}
}
