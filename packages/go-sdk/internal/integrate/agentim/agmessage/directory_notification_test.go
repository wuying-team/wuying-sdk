package agmessage

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"
)

func notificationFixture(t *testing.T) (*Client, *fakePeer, map[string]any) {
	t.Helper()
	p, store := newFakePeer(t), newMemStore()
	a := recentTestGroup("agv_hot", 2)
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(a))
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{a}, "nextCursor": ""}))
	p.setHistory("agv_hot", coldRecords(1))
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	cfg.AcceptTimeout = 10 * time.Second
	cfg.SyncTimeout = 10 * time.Second
	c := newTestClient(t, p, store, &cfg)
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	return c, p, a
}

func addNotificationGroup(p *fakePeer, hot map[string]any, id string) groupChange {
	g := recentTestGroup(id, 1)
	g["joinedAtMs"] = time.Now().UnixMilli() + 1
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{hot, g}, "nextCursor": ""}))
	p.setHistory(id, coldRecords(1))
	return groupChange{T: frameGroupChanged, GroupID: id, Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: g["joinedAtMs"].(int64)}
}

// 真WS：保持一条历史请求在途，新入群必须先核验并Ready，不等历史返回或5秒后台让行。
func TestRealtimeJoinDoesNotYieldToSlowHistory(t *testing.T) {
	c, p, hot := notificationFixture(t)
	held := make(chan recordedFrame, 1)
	p.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _, _ := f.optText("groupId")
		if id != "agv_hot" {
			return false
		}
		select {
		case held <- recordedFrame{conn: fc, f: f}:
		default:
		}
		return true
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := c.GetHistory(ctx, "agv_hot", 0, 50); done <- err }()
	var request recordedFrame
	select {
	case request = <-held:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	change := addNotificationGroup(p, hot, "agv_new")
	started := time.Now()
	p.lastConn().send(jsonData(change))
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_new"); return s.State == "ready" }) {
		t.Fatal("real-time join was delayed by the background directory lane")
	}
	t.Logf("new group ready before slow history returned: %s", time.Since(started))
	select {
	case err := <-done:
		t.Fatalf("history unexpectedly completed: %v", err)
	default:
	}
	// 同时确认已有群发布仍可完成；不让实时核验占用消息worker。
	if _, err := c.PublishDurable(ctx, "agv_hot", "", "notification-publish", json.RawMessage(`{"type":"test"}`)); err != nil {
		t.Fatal(err)
	}
	p.onFrame(frameHistoryGet, nil)
	p.defaultHandle(request.conn, request.f)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestRealtimeJoinRetainsBatchOnOverloadAndStorageFailure(t *testing.T) {
	for _, code := range []string{"OVERLOADED", "INTERNAL"} {
		t.Run(code, func(t *testing.T) {
			c, p, hot := notificationFixture(t)
			change := addNotificationGroup(p, hot, "agv_retry")
			var calls atomic.Int32
			failed := make(chan struct{}, 1)
			p.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
				op, _, _ := f.optText("operation")
				if op != OpGetVirtualGroupsV1 {
					return false
				}
				if calls.Add(1) == 1 {
					id, _ := f.text("frameId")
					fc.send(errorFrame(id, code, "injected transient failure", true, ""))
					failed <- struct{}{}
					return true
				}
				return false
			})
			p.lastConn().send(jsonData(change))
			select {
			case <-failed:
			case <-time.After(time.Second):
				t.Fatal("no injected failure")
			}
			if s, _ := c.GetGroupSyncState("agv_retry"); s.State == "ready" {
				t.Fatal("unverified group became ready")
			}
			// 失败只发送一次通知；不靠另一条通知或30分钟对账才恢复。
			if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_retry"); return s.State == "ready" }) {
				t.Fatal("failed notification was dropped")
			}
			if calls.Load() != 2 {
				t.Fatalf("unexpected retry count: %d", calls.Load())
			}
		})
	}
}

func TestRealtimeNotificationBackoffCancelsOnClose(t *testing.T) {
	c, p, hot := notificationFixture(t)
	change := addNotificationGroup(p, hot, "agv_cancel")
	var calls atomic.Int32
	p.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _, _ := f.optText("operation")
		if op != OpGetVirtualGroupsV1 {
			return false
		}
		calls.Add(1)
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, "OVERLOADED", "busy", true, ""))
		return true
	})
	p.lastConn().send(jsonData(change))
	if !waitFor(t, time.Second, func() bool { return calls.Load() > 0 }) {
		t.Fatal("no query")
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	count := calls.Load()
	time.Sleep(250 * time.Millisecond)
	if calls.Load() != count {
		t.Fatal("notification retry continued after close")
	}
}

// 热点消息仍在同步时，新入群核验不等待后台限流门闩；通知批次始终保持有界。
func TestRealtimeNotificationBypassesHeldBackgroundLane(t *testing.T) {
	c, p, hot := notificationFixture(t)
	change := addNotificationGroup(p, hot, "agv_urgent")
	gen, _ := c.currentConn()
	finish, err := c.demand.beginBackgroundDirectoryCall(gen.ctx, gen)
	if err != nil {
		t.Fatal(err)
	}
	defer finish()
	p.lastConn().send(jsonData(change))
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_urgent"); return s.State == "ready" }) {
		t.Fatal("new join waited for background lane")
	}
}

// 五个热点只有首群完成时，新增群仍使用原预留同步槽；不能等剩余热点或全量目录。
func TestRealtimeJoinWhileOtherFourHotGroupsAreIncomplete(t *testing.T) {
	p, store := newFakePeer(t), newMemStore()
	var hot []map[string]any
	for _, id := range []string{"agv_a", "agv_b", "agv_c", "agv_d", "agv_e"} {
		hot = append(hot, recentTestGroup(id, 5))
		p.setHistory(id, coldRecords(1))
	}
	p.setCallResult(OpListRecentVirtualGroups, recentTestResult(hot...))
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": hot, "nextCursor": ""}))
	p.onFrame(frameHistoryGet, func(_ *fakeConn, f *frame) bool {
		id, _, _ := f.optText("groupId")
		return id != "agv_a" && id != "agv_joined"
	})
	cfg := testConfig(p, store)
	cfg.InitialSync = nil
	cfg.AcceptTimeout, cfg.SyncTimeout = 10*time.Second, 10*time.Second
	c := newTestClient(t, p, store, &cfg)
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	joined := recentTestGroup("agv_joined", 1)
	joined["joinedAtMs"] = time.Now().UnixMilli() + 1
	p.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": append(hot, joined), "nextCursor": ""}))
	p.setHistory("agv_joined", coldRecords(1))
	p.lastConn().send(jsonData(groupChange{T: frameGroupChanged, GroupID: "agv_joined", Event: "joined", MembershipGeneration: 1, MemberRevision: 1, JoinedAtMs: joined["joinedAtMs"].(int64)}))
	if !waitFor(t, time.Second, func() bool { s, _ := c.GetGroupSyncState("agv_joined"); return s.State == "ready" }) {
		t.Fatal("new join waited for unfinished hot groups")
	}
	for _, id := range []string{"agv_b", "agv_c", "agv_d", "agv_e"} {
		if s, _ := c.GetGroupSyncState(id); s.State == "ready" {
			t.Fatalf("blocked hot group %s incorrectly ready", id)
		}
	}
	if c.demand.directoryPrioritySettled() {
		t.Fatal("new join falsely completed the hot selection")
	}
	for _, r := range p.framesOfType(frameCall) {
		op, _, _ := r.f.optText("operation")
		if op == OpListVirtualGroupsV1 {
			t.Fatal("full directory started before hot completion")
		}
	}
}
