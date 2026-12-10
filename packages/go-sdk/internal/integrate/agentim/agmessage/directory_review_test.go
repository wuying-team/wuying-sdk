package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func (m *memStore) directorySnapshot() DirectoryState {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.directory
}

func (m *memStore) baselineSnapshot() []VisibleGroup {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]VisibleGroup(nil), m.baseline...)
}

func (m *memStore) directorySaveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.directorySaves)
}

func baselineGeneration(rows []VisibleGroup, id string) uint64 {
	for _, g := range rows {
		if g.GroupID == id {
			return g.MembershipGeneration
		}
	}
	return 0
}

// 权威提示合并/撤销先作用于内存基线；完整基线落盘只发生在完整扫描后。
func inMemoryBaselineGeneration(d *onDemandSync, id string) uint64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.baseline[id].MembershipGeneration
}

func pushGroupChange(t *testing.T, c *Client, change groupChange) {
	t.Helper()
	gen, err := c.currentConn()
	if err != nil || gen == nil {
		t.Fatalf("current connection: %v", err)
	}
	raw, merr := json.Marshal(change)
	if merr != nil {
		t.Fatal(merr)
	}
	f, derr := decodeFrame(raw, DirectionInbound)
	if derr != nil {
		t.Fatal(derr)
	}
	c.dispatchFrame(gen, f)
}

// 旧的 removed/closed 提示必须由权威批读复核；本地更新代际不能被旧提示删除。
func TestDirectoryChangeHintRequiresAuthoritativeBatch(t *testing.T) {
	a := recentTestGroup("agv_a", 10)
	c, p, store := demandClient(t, a)
	p.setHistory("agv_a", coldRecords(1))
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if err := c.RefreshGroupDirectory(ctx); err != nil {
		t.Fatal(err)
	}
	if gen := baselineGeneration(store.baselineSnapshot(), "agv_a"); gen != 1 {
		t.Fatalf("baseline generation=%d", gen)
	}
	// 权威投影已是新一代成员：旧 removed 提示不能撤销，也不能删除旧基线。
	rejoined := recentTestGroup("agv_a", 10)
	rejoined["membershipGeneration"] = uint64(2)
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{rejoined}, "nextCursor": ""}))
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_a", Event: "removed", MembershipGeneration: 1, MemberRevision: 1})
	if !waitFor(t, 2*time.Second, func() bool { return inMemoryBaselineGeneration(c.demand, "agv_a") == 2 }) {
		t.Fatal("authoritative newer generation was not merged")
	}
	if state, _ := c.GetGroupSyncState("agv_a"); state.State == "revoked" {
		t.Fatal("old hint revoked a newer membership")
	}
	// 权威结果明确不可用时才允许撤销。
	p.setCallResult(OpGetVirtualGroupsV1, jsonData(map[string]any{"groups": []any{}, "unavailable": []any{
		map[string]any{"groupId": "agv_a", "code": string(CodeNotFound)}}}))
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_a", Event: "removed", MembershipGeneration: 2, MemberRevision: 2})
	if !waitFor(t, 2*time.Second, func() bool {
		state, _ := c.GetGroupSyncState("agv_a")
		return state.State == "revoked"
	}) {
		t.Fatal("authoritative revocation did not run")
	}
	if gen := inMemoryBaselineGeneration(c.demand, "agv_a"); gen != 0 {
		t.Fatalf("revoked group left baseline generation %d", gen)
	}
}

// 延迟到达的历史 joined 提示不能仅因为本地没有基线就触发历史下载。
func TestDirectoryHistoricalJoinedHintDoesNotActivate(t *testing.T) {
	a := recentTestGroup("agv_a", 10)
	c, p, store := demandClient(t, a)
	p.setHistory("agv_a", coldRecords(1))
	p.setHistory("agv_b", coldRecords(1))
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	old := recentTestGroup("agv_b", 1)
	old["joinedAtMs"] = int64(1)
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a, old}, "nextCursor": ""}))
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_b", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: 1})
	time.Sleep(120 * time.Millisecond)
	if store.receivedSeq("agv_b") != 0 {
		t.Fatal("historical joined hint downloaded old history")
	}
	if state, ok := c.GetGroupSyncState("agv_b"); ok && state.State == "ready" {
		t.Fatal("historical joined hint became ready")
	}
}

// pendingSync(groupId,generation) 必须落盘，并在重启后恢复；Ready 后才清理。
func TestDirectoryPendingSyncPersistsAcrossRestart(t *testing.T) {
	a := recentTestGroup("agv_a", 10)
	c, p, store := demandClient(t, a)
	p.setHistory("agv_a", coldRecords(1))
	p.setHistory("agv_b", coldRecords(1))
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	gen, _ := c.currentConn()
	if err := c.demand.registerPendingSyncs(ctx, gen, []DirectoryPendingSync{{GroupID: "agv_b", MembershipGeneration: 1}}); err != nil {
		t.Fatal(err)
	}
	persisted := store.directorySnapshot()
	if len(persisted.PendingSyncs) != 1 || persisted.PendingSyncs[0].GroupID != "agv_b" {
		t.Fatalf("pending sync not persisted: %+v", persisted.PendingSyncs)
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	// 重启后 agv_b 不在热点列表中，只能由持久 pending registry 恢复同步。
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	cfg.ReconcileInterval = -1
	restarted := newTestClient(t, p, store, &cfg)
	b := recentTestGroup("agv_b", 1)
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a, b}, "nextCursor": ""}))
	_, _ = restarted.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	if err := restarted.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	// 内存 ready 先发布，持久化清理随后完成；必须等待两个条件，而非把它们视为原子更新。
	if !waitFor(t, 2*time.Second, func() bool {
		state, ok := restarted.GetGroupSyncState("agv_b")
		return ok && state.State == "ready" && len(store.directorySnapshot().PendingSyncs) == 0
	}) {
		state, ok := restarted.GetGroupSyncState("agv_b")
		t.Fatalf("重启同步未在期限内完成：exists=%t state=%+v pending=%+v", ok, state, store.directorySnapshot().PendingSyncs)
	}
	if got := store.directorySnapshot().PendingSyncs; len(got) != 0 {
		t.Fatalf("pending sync not cleared after Ready: %+v", got)
	}
}

// RESET 意图必须持久化；失败后保留并进入退避重试，不伪装成连续游标。
func TestDirectoryResetPendingPersistsAndBacksOff(t *testing.T) {
	a := recentTestGroup("agv_a", 10)
	c, p, store := demandClient(t, a)
	p.setHistory("agv_a", coldRecords(1))
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool { return store.directorySnapshot().Bootstrapped }) {
		t.Fatal("change baseline was not bootstrapped")
	}
	gen, _ := c.currentConn()
	before := store.directorySnapshot().ChangesCursor
	p.setCallResult(OpListGroupChangesV1, resetChangeResult("reset-advance"))
	if err := c.demand.incremental(ctx, gen); err != nil {
		t.Fatal(err)
	}
	state := store.directorySnapshot()
	if !state.ResetPending {
		t.Fatal("reset intent was not persisted")
	}
	if state.ChangesCursor != before {
		t.Fatalf("reset cursor advanced to %q", state.ChangesCursor)
	}
	if err := c.demand.fullReconcile(ctx, gen, true); err == nil {
		t.Fatal("reconciliation after reset claimed success")
	}
	c.demand.noteDirectoryFailure()
	if c.demand.directoryRetryDelay() <= 0 {
		t.Fatal("reset failure did not schedule a backoff retry")
	}
	if !store.directorySnapshot().ResetPending {
		t.Fatal("reset intent was lost after failed reconciliation")
	}
}

func resetChangeResult(next string) json.RawMessage {
	return jsonData(map[string]any{"changes": []any{}, "nextCursor": next, "more": false,
		"resetRequired": true, "serverTimeMs": time.Now().UnixMilli()})
}

// 旧连接迟到的 Store 写入不能覆盖新连接状态。
func TestDirectoryStateWriteRejectsStaleGeneration(t *testing.T) {
	a := recentTestGroup("agv_a", 10)
	c, p, store := demandClient(t, a)
	p.setHistory("agv_a", coldRecords(1))
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_a"); return s.State == "ready" }) {
		t.Fatal("group not ready")
	}
	before := store.directorySaveCount()
	stale := &activeConn{ctx: context.Background()}
	err := c.demand.updateDirectoryState(context.Background(), stale, func(state *DirectoryState) error {
		state.ChangesCursor = "stale-connection"
		return nil
	})
	if err == nil {
		t.Fatal("stale generation write was accepted")
	}
	if got := store.directorySnapshot().ChangesCursor; got == "stale-connection" {
		t.Fatal("stale generation reached the store")
	}
	if store.directorySaveCount() != before {
		t.Fatal("stale generation performed a store save")
	}
}

// 变化流长期不可用时，低频元数据扫描仍必须运行；但不能宣称目录连续完整。
func TestDirectoryFullScanRunsWhenChangeStreamFails(t *testing.T) {
	a := recentTestGroup("agv_a", 10)
	c, p, store := demandClient(t, a)
	p.setHistory("agv_a", coldRecords(1))
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	p.setCallError(OpListGroupChangesV1, string(CodeInternal))
	if err := c.RefreshGroupDirectory(ctx); err == nil {
		t.Fatal("reconciliation with unavailable change stream claimed success")
	}
	state := store.directorySnapshot()
	if !state.NeedsChangeResync {
		t.Fatal("change stream failure was not recorded for resync")
	}
	if gen := baselineGeneration(store.baselineSnapshot(), "agv_a"); gen != 1 {
		t.Fatalf("metadata scan did not run: baseline generation %d", gen)
	}
}

func TestDirectoryEmptyProbeContinuesAfterPageBudget(t *testing.T) {
	p, store := newFakePeer(t), newMemStore()
	// The startup probe consumes 20 pages of 50 rows. One extra page proves the
	// background loop resumes the saved cursor without turning this functional
	// assertion into a runner-performance benchmark under -race.
	rows := make([]any, 0, 1050)
	for i := 0; i < 1050; i++ {
		g := recentTestGroup(fmt.Sprintf("agv_%04d", i), 1)
		g["status"] = GroupStatusClosed
		rows = append(rows, g)
	}
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": rows, "nextCursor": ""}))
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult())
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	cfg.ReconcileInterval = 10 * time.Millisecond
	c := newTestClient(t, p, store, &cfg)
	// This is a deadlock bound, not a latency SLO. The directory loop deliberately
	// spaces background pages, so leave enough headroom for constrained runners.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if p.frameCount(frameHistoryGet) != 0 {
		t.Fatal("empty-account probe downloaded history")
	}
}

func TestDirectoryFullScanBeyondTwentyPagesDoesNotDownloadOldHistory(t *testing.T) {
	a := recentTestGroup("agv_0000", 100)
	c, p, store := demandClient(t, a)
	// 本例验证22页目录和历史隔离，不验证80ms超时；大目录假服务在race下
	// 每页都解析1100群，使用普通夹具的请求预算，避免测到假服务CPU开销。
	c.cfg.AcceptTimeout = testConfig(p, store).AcceptTimeout
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	rows := make([]any, 0, 1100)
	for i := 0; i < 1100; i++ {
		rows = append(rows, recentTestGroup(fmt.Sprintf("agv_%04d", i), 1))
	}
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": rows, "nextCursor": ""}))
	if err := c.RefreshGroupDirectory(ctx); err != nil {
		t.Fatal(err)
	}
	if len(store.baselineSnapshot()) != 1100 {
		t.Fatal("directory truncated", len(store.baselineSnapshot()))
	}
	for _, request := range p.framesOfType(frameHistoryGet) {
		id, _ := request.f.text("groupId")
		if id != "agv_0000" {
			t.Fatal("old group downloaded", id)
		}
	}
}

func TestDirectoryScanDoesNotSuppressOnlineJoin(t *testing.T) {
	a := recentTestGroup("agv_a", 100)
	c, p, _ := demandClient(t, a)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{}, 1)
	p.onFrame(frameCall, func(_ *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op == OpListVirtualGroupsV1 {
			select {
			case started <- struct{}{}:
			default:
			}
			return true
		}
		return false
	})
	scanCtx, stop := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() { done <- c.RefreshGroupDirectory(scanCtx) }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("scan did not start")
	}
	newGroup := recentTestGroup("agv_new", 1)
	newGroup["joinedAtMs"] = time.Now().UnixMilli() + 1
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a, newGroup}, "nextCursor": ""}))
	pushGroupChange(t, c, groupChange{T: frameGroupChanged, GroupID: "agv_new", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: time.Now().UnixMilli() + 1})
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_new"); return s.State == "ready" }) {
		stop()
		t.Fatal("scan blocked online join")
	}
	stop()
	<-done
	p.onFrame(frameCall, func(*fakeConn, *frame) bool { return false })
}

func TestDirectoryReconcileRemovesInactiveGroupAfterMissedNotice(t *testing.T) {
	a, b := recentTestGroup("agv_a", 100), recentTestGroup("agv_old", 1)
	c, p, store := demandClient(t, a, b)
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(a))
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if err := c.RefreshGroupDirectory(ctx); err != nil {
		t.Fatal(err)
	}
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a}, "nextCursor": ""}))
	if err := c.RefreshGroupDirectory(ctx); err != nil {
		t.Fatal(err)
	}
	if baselineGeneration(store.baselineSnapshot(), "agv_old") != 0 {
		t.Fatal("inactive removed group retained in baseline")
	}
	state, _ := c.GetGroupSyncState("agv_old")
	if state.State != "revoked" {
		t.Fatal(state)
	}
}
