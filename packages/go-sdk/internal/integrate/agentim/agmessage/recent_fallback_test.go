package agmessage

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// 服务端先升级；明确不支持时只能报错，不允许隐式全量历史。
func TestRecentUnsupportedDoesNotFallBack(t *testing.T) {
	c, peer, store := demandClient(t, recentTestGroup("agv_a", 1))
	peer.setHistory("agv_a", coldRecords(2))
	peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListRecentVirtualGroups {
			return false
		}
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, string(CodeUnsupportedVersion), "disabled", false, ""))
		return true
	})
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer cancel()
	if c.Connect(ctx) == nil || c.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("unsupported became ready")
	}
	if store.receivedSeq("agv_a") != 0 || peer.frameCount(frameHistoryGet) != 0 {
		t.Fatal("unsupported started history")
	}
	for _, f := range peer.framesOfType(frameCall) {
		op, _ := f.f.text("operation")
		if op == OpListVirtualGroups {
			t.Fatal("unsupported caused full discovery fallback")
		}
	}
}

func TestRecentOtherErrorsNeverFallBack(t *testing.T) {
	for _, code := range []ErrorCode{CodeUnauthorized, CodeInternal, CodeInvalidArgument} {
		t.Run(string(code), func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
				op, _ := f.text("operation")
				if op != OpListRecentVirtualGroups {
					return false
				}
				id, _ := f.text("frameId")
				fc.send(errorFrame(id, string(code), "failed", false, ""))
				return true
			})
			cfg := testConfig(peer, store)
			cfg.InitialSync = nil
			c := newTestClient(t, peer, store, &cfg)
			ctx, cancel := context.WithTimeout(context.Background(), 70*time.Millisecond)
			defer cancel()
			if c.Connect(ctx) == nil || c.LinkState(LinkGroupMessage) == LinkReady {
				t.Fatal("real error became Ready")
			}
			for _, f := range peer.framesOfType(frameCall) {
				op, _ := f.f.text("operation")
				if op == OpListVirtualGroups {
					t.Fatal("real error triggered fallback")
				}
			}
		})
	}
}

func TestRecentReconnectReconsidersCapability(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	var disabled atomic.Bool
	disabled.Store(true)
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{recentTestGroup("agv_a", 1), recentTestGroup("agv_z", 100)}, "nextCursor": ""}))
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(recentTestGroup("agv_z", 100)))
	peer.setHistory("agv_a", coldRecords(2))
	peer.setHistory("agv_z", coldRecords(1))
	peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListRecentVirtualGroups || !disabled.Load() {
			return false
		}
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, string(CodeUnsupportedVersion), "disabled", false, ""))
		return true
	})
	cfg := testConfig(peer, store)
	cfg.InitialSync = &InitialSyncConfig{ReadyGroupLimit: 1}
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if c.Connect(ctx) == nil {
		t.Fatal("disabled recent unexpectedly connected")
	}
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	disabled.Store(false)
	peer.lastConn().closeNow()
	if !waitFor(t, 2*time.Second, func() bool {
		return peer.connCount() >= 2 && c.LinkState(LinkGroupMessage) == LinkReady && c.InitialSyncProgress().PriorityTotal == 1
	}) {
		t.Fatal("new connection stayed in full fallback")
	}
	if c.cfg.InitialSync.WaitForAllGroups {
		t.Fatal("caller configuration changed")
	}
	if store.receivedSeq("agv_a") != 0 || store.receivedSeq("agv_z") != 1 {
		t.Fatal("reconnect lost inbox cursors")
	}
}

// 本地Store返回同名错误不是服务端能力关闭，不能用它触发降级掩盖本地故障。
type recentUnsupportedStore struct{ *memStore }

func (s recentUnsupportedStore) LoadVisibleGroups(context.Context) ([]VisibleGroup, error) {
	return nil, newError(CodeUnsupportedVersion, "local store failed")
}

// 默认不再全量读取VisibleGroups；仍在启动必需的本地检查点写入处注入相同故障。
func (s recentUnsupportedStore) SaveDirectoryState(context.Context, DirectoryState) error {
	return newError(CodeUnsupportedVersion, "local store failed")
}

func TestRecentLocalStoreUnsupportedNeverFallsBack(t *testing.T) {
	peer := newFakePeer(t)
	store := recentUnsupportedStore{newMemStore()}
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
	defer cancel()
	if c.Connect(ctx) == nil || c.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("local store failure became Ready")
	}
	if peer.frameCount(frameHistoryGet) != 0 {
		t.Fatal("local directory failure started history")
	}
}

func TestRecentUnsupportedCancellationNeverReady(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{recentTestGroup("agv_a", 1)}, "nextCursor": ""}))
	peer.setHistory("agv_a", coldRecords(2))
	peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListRecentVirtualGroups {
			return false
		}
		id, _ := f.text("frameId")
		fc.send(errorFrame(id, string(CodeUnsupportedVersion), "disabled", false, ""))
		return true
	})
	peer.onFrame(frameHistoryGet, func(*fakeConn, *frame) bool { return true })
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	cfg.AcceptTimeout = 20 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer cancel()
	if c.Connect(ctx) == nil || c.LinkState(LinkGroupMessage) == LinkReady || store.receivedSeq("agv_a") != 0 {
		t.Fatal("cancelled fallback claimed full history")
	}
}
