package agmessage

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

// 合成loopback-WS基线只测真实SDK对延迟fake后端的调度，不是生产依赖或端到端SLA。
func TestRecentInitialSyncLocalTimingBaseline(t *testing.T) {
	for _, waitAll := range []bool{true, false} {
		t.Run(fmt.Sprint("waitAll=", waitAll), func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			all := []map[string]any{recentTestGroup("agv_a_old", 1)}
			hot := []map[string]any{}
			peer.setHistory("agv_a_old", coldRecords(5000))
			for i := 0; i < 10; i++ {
				id := fmt.Sprintf("agv_z_hot_%02d", i)
				g := recentTestGroup(id, int64(100+i))
				all = append(all, g)
				hot = append([]map[string]any{g}, hot...)
				peer.setHistory(id, coldRecords(1))
			}
			peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(hot[:5]...))
			peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": all, "nextCursor": ""}))
			peer.onFrame(frameHistoryGet, func(_ *fakeConn, _ *frame) bool { time.Sleep(8 * time.Millisecond); return false })
			cfg := testConfig(peer, store)
			cfg.InitialSync = &InitialSyncConfig{WaitForAllGroups: waitAll}
			c := newTestClient(t, peer, store, &cfg)
			_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			started := time.Now()
			if err := c.Connect(ctx); err != nil {
				t.Fatal(err)
			}
			ready := time.Since(started)
			oldAtReady := store.receivedSeq("agv_a_old")
			if !waitAll && oldAtReady != 0 {
				t.Fatal("background old group delayed Ready")
			}
			if !waitFor(t, 5*time.Second, func() bool { return c.InitialSyncProgress().Phase == "complete" }) {
				t.Fatal("full sync incomplete", c.InitialSyncProgress())
			}
			if !waitAll {
				if store.receivedSeq("agv_a_old") != 0 {
					t.Fatal("deferred history downloaded automatically")
				}
				for _, g := range all {
					if err := c.SyncGroup(ctx, g["groupId"].(string)); err != nil {
						t.Fatal(err)
					}
				}
			}
			if store.receivedSeq("agv_a_old") != 5000 {
				t.Fatal("old history missing")
			}
			report := map[string]any{"kind": "synthetic_loopback_ws", "groups": 11, "records": 5010, "history_page_delay_ms": 8, "wait_all": waitAll,
				"ready_ms": float64(ready.Microseconds()) / 1000, "manual_all_complete_ms": float64(time.Since(started).Microseconds()) / 1000, "old_received_at_ready": oldAtReady, "old_received_final": store.receivedSeq("agv_a_old")}
			encoded, _ := json.Marshal(report)
			t.Log(string(encoded))
		})
	}
}
