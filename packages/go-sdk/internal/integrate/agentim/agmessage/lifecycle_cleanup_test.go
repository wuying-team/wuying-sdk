package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLifecyclePublishTimeoutCorrelationReclaimed(t *testing.T) {
	p, s := newFakePeer(t), newMemStore()
	cfg := testConfig(p, s)
	cfg.AcceptTimeout = time.Millisecond
	cfg.Role = RoleMachine
	cfg.ReceiveMode = ReceivePublishOnly
	c := newTestClient(t, p, s, &cfg)
	connectClientCtx(t, c)
	p.mu.Lock()
	p.suppressPubRes = true
	p.mu.Unlock()
	for i := 0; i < 2000; i++ {
		_, err := c.PublishTransient(context.Background(), "agv_memory", "agc_memory", fmt.Sprint("timeout-", i), json.RawMessage(`{"type":"memory"}`))
		if err == nil {
			t.Fatal("expected unknown without receipt")
		}
		c.mu.Lock()
		pending, correlations := len(c.pending), len(c.publishByClient)
		c.mu.Unlock()
		if pending != 0 || correlations != 0 {
			t.Fatalf("after timeout %d: pending=%d correlation=%d", i, pending, correlations)
		}
	}
	// 清理的仅是网络等待索引，业务unknown的原ID和正文必须仍在本地Store，供原包重试。
	if env, found, err := s.LoadOutbound(context.Background(), "timeout-0"); err != nil || !found || len(env.Data) == 0 {
		t.Fatal("unknown retry envelope was erased", found, err)
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	n := len(c.publishByClient)
	c.mu.Unlock()
	if n != 0 {
		t.Fatal("Close retained correlation", n)
	}
}

func lifecycleInboundWorkers() int {
	b := make([]byte, 4<<20)
	n := runtime.Stack(b, true)
	s := string(b[:n])
	return strings.Count(s, ".(*inboundManager).durableLoop(") + strings.Count(s, ".(*inboundManager).transientLoop(")
}

func TestLifecycleRevokedGroupsReleaseWorkersAndRejoin(t *testing.T) {
	p, s := newFakePeer(t), newMemStore()
	cfg := testConfig(p, s)
	cfg.InitialSync = &InitialSyncConfig{WaitForAllGroups: false}
	cfg.StreamMode = "replay_v1"
	c := newTestClient(t, p, s, &cfg)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	gen := &activeConn{client: c, ctx: ctx, cancel: cancel}
	c.demand.gen = gen
	baseline := lifecycleInboundWorkers()
	for i := 0; i < 1000; i++ {
		id := fmt.Sprint("agv_churn_", i)
		c.demand.mu.Lock()
		c.demand.active[id] = true
		c.demand.states[id] = GroupSyncState{GroupID: id, State: "ready", MembershipGeneration: 1}
		c.demand.mu.Unlock()
		if err := s.SaveGroupState(ctx, GroupState{GroupID: id, Visible: true, Status: GroupStatusReady}); err != nil {
			t.Fatal(err)
		}
		c.inbound.wake(id)
		if err := c.demand.revokeScoped(ctx, gen, id, nil); err != nil {
			t.Fatal(err)
		}
		c.inbound.mu.Lock()
		groups := len(c.inbound.groups)
		c.inbound.mu.Unlock()
		if groups != 0 {
			t.Fatalf("revoked groups retained: %d", groups)
		}
		// 迟到的wake不能在已退群状态重新拉起worker。
		c.inbound.wake(id)
	}
	if !waitFor(t, 3*time.Second, func() bool { return lifecycleInboundWorkers() <= baseline }) {
		t.Fatal("idle workers retained after revoke")
	}
	id := "agv_churn_0"
	c.demand.mu.Lock()
	c.demand.active[id] = true
	c.demand.states[id] = GroupSyncState{GroupID: id, State: "ready", MembershipGeneration: 2}
	c.demand.mu.Unlock()
	c.inbound.wake(id)
	c.inbound.mu.Lock()
	groups := len(c.inbound.groups)
	c.inbound.mu.Unlock()
	if groups != 1 {
		t.Fatal("rejoin did not create fresh worker", groups)
	}
	if err := c.demand.markApplied(ctx, id, 1, 1); err == nil {
		t.Fatal("old member advanced rejoin cursor")
	}
	_ = c.Close()
	if !waitFor(t, 3*time.Second, func() bool { return lifecycleInboundWorkers() <= baseline }) {
		t.Fatal("Close retained workers")
	}
	c.inbound.mu.Lock()
	groups = len(c.inbound.groups)
	c.inbound.mu.Unlock()
	if groups != 0 {
		t.Fatal("closed Client retained group state", groups)
	}
}

func TestLifecycleRevocationCancelsHandlerWithoutAdvancingNewMember(t *testing.T) {
	p, s := newFakePeer(t), newMemStore()
	cfg := testConfig(p, s)
	cfg.InitialSync = nil
	c := newTestClient(t, p, s, &cfg)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	gen := &activeConn{client: c, ctx: ctx, cancel: cancel}
	c.demand.gen = gen
	id := "agv_cancel"
	c.demand.mu.Lock()
	c.demand.active[id] = true
	c.demand.states[id] = GroupSyncState{GroupID: id, State: "ready", MembershipGeneration: 1}
	c.demand.mu.Unlock()
	_ = s.SaveGroupState(ctx, GroupState{GroupID: id, Status: GroupStatusReady, Visible: true})
	entered := make(chan struct{})
	cancelled := make(chan struct{})
	var calls atomic.Int64
	_, err := c.OnTransientMessage(func(ctx context.Context, msg TransientMessage) error {
		if calls.Add(1) == 1 {
			close(entered)
			<-ctx.Done()
			close(cancelled)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !c.inbound.queueTransients(id, []TransientMessage{{GroupID: id, MessageID: "m", Data: json.RawMessage(`{"type":"x"}`)}}) {
		t.Fatal("did not enqueue")
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("handler not started")
	}
	if err := c.demand.revokeScoped(ctx, gen, id, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case <-cancelled:
	case <-time.After(time.Second):
		t.Fatal("revocation did not cancel handler context")
	}
}

func TestLifecycleClientCloseReleasesTransientPayload(t *testing.T) {
	p, s := newFakePeer(t), newMemStore()
	c := newTestClient(t, p, s, nil)
	for i := 0; i < 1500; i++ {
		c.inbound.queueTransients("agv_queue", []TransientMessage{{GroupID: "agv_queue", MessageID: fmt.Sprint(i), Data: json.RawMessage(`{"type":"opaque","padding":"` + strings.Repeat("x", 4096) + `"}`)}})
	}
	c.inbound.mu.Lock()
	g := c.inbound.groups["agv_queue"]
	c.inbound.mu.Unlock()
	if g == nil {
		t.Fatal("no queued group")
	}
	g.mu.Lock()
	before := len(g.transientQueue)
	g.mu.Unlock()
	if before != 1500 {
		t.Fatal("running backlog policy changed", before)
	}
	_ = c.Close()
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.transientQueue) != 0 || len(g.transientSeen) != 0 {
		t.Fatal("closed retained client still holds message payloads")
	}
}
