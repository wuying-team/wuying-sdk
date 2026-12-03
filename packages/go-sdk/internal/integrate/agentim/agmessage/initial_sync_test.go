// 本文件用本地fake连接验证最近群优先、后台全量及共享协议向量，不访问真实环境。
package agmessage

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestRecentSharedSelectionVectors(t *testing.T) {
	raw, err := os.ReadFile("testdata/agmsg/recent-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Cases []struct {
			Name   string
			Valid  bool
			Result json.RawMessage
		}
	}
	if err = json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, vector := range vectors.Cases {
		t.Run(vector.Name, func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			peer.setCallResult(OpListRecentVirtualGroups, vector.Result)
			peer.setCallResult(OpListVirtualGroups, vector.Result)
			cfg := testConfig(peer, store)
			cfg.InitialSync = nil
			c := newTestClient(t, peer, store, &cfg)
			ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
			defer cancel()
			err := c.Connect(ctx)
			if (err == nil) != vector.Valid {
				t.Fatalf("valid=%v error=%v", vector.Valid, err)
			}
		})
	}
}

func recentTestGroup(id string, activity int64) map[string]any {
	return map[string]any{"groupId": id, "conversationId": "business-" + id,
		"conversationIdIm": ConversationIDPrefix + id[len(GroupIDPrefix):], "status": "ready", "persistedSeq": 0, "joinedAfterSeq": 0,
		"membershipGeneration": 1, "memberRevision": 1, "createdAtMs": 1, "lastMessageAtMs": activity, "activityAtMs": activity}
}
func recentTestResult(groups ...map[string]any) json.RawMessage {
	if groups == nil {
		groups = []map[string]any{}
	}
	return jsonData(map[string]any{
		"groups": groups, "selectionComplete": true, "indexSource": "redis", "indexGeneration": "generation-1", "indexUpdatedAtMs": 1})
}

func TestRecentInitialSyncDefersOldHistoryUntilExplicitDemand(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	hot, old := recentTestGroup("agv_z", 100), recentTestGroup("agv_a", 1)
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(hot))
	peer.setCallResult(OpListVirtualGroups, jsonData(map[string]any{"groups": []any{old, hot}, "nextCursor": ""}))
	peer.setHistory("agv_z", coldRecords(2))
	peer.setHistory("agv_a", coldRecords(2))
	cfg := testConfig(peer, store)
	cfg.InitialSync = &InitialSyncConfig{ReadyGroupLimit: 1}
	c := newTestClient(t, peer, store, &cfg)
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool { return c.InitialSyncProgress().Phase == "complete" }) {
		t.Fatal("preload incomplete", c.InitialSyncProgress())
	}
	if store.receivedSeq("agv_a") != 0 {
		t.Fatal("old group downloaded automatically")
	}
	for _, frame := range peer.framesOfType(frameHistoryGet) {
		id, _ := frame.f.text("groupId")
		if id == "agv_a" {
			t.Fatal("old group requested")
		}
	}
	if err := c.SyncGroup(ctx, "agv_a"); err != nil {
		t.Fatal(err)
	}
	if state, _ := c.GetGroupSyncState("agv_a"); state.AppliedSeq != 2 || state.State != "ready" {
		t.Fatal(state)
	}
}

func TestRecentInitialSyncRejectsIncompleteOrMalformedSelection(t *testing.T) {
	for _, raw := range []string{`{}`, `{"groups":[],"selectionComplete":false,"indexSource":"redis","indexGeneration":"v","indexUpdatedAtMs":1}`,
		`{"groups":[],"selectionComplete":true,"indexSource":"unknown","indexGeneration":"v","indexUpdatedAtMs":1}`} {
		t.Run(raw, func(t *testing.T) {
			peer, store := newFakePeer(t), newMemStore()
			peer.setCallResult(OpListRecentVirtualGroups, json.RawMessage(raw))
			cfg := testConfig(peer, store)
			cfg.InitialSync = nil
			c := newTestClient(t, peer, store, &cfg)
			ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
			defer cancel()
			if c.Connect(ctx) == nil {
				t.Fatal("malformed selection became ready")
			}
			if c.LinkState(LinkGroupMessage) == LinkReady || peer.frameCount(frameHistoryGet) != 0 {
				t.Fatal("invalid bootstrap proceeded")
			}
		})
	}
}

func TestRecentInitialSyncPriorityFailureNeverReady(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	peer.setCallResult(OpListRecentVirtualGroups, recentTestResult(recentTestGroup("agv_a", 100)))
	peer.suppressHist = true
	cfg := testConfig(peer, store)
	cfg.InitialSync = nil
	cfg.AcceptTimeout = 20 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 70*time.Millisecond)
	defer cancel()
	if c.Connect(ctx) == nil || c.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("priority failure became ready")
	}
}

func TestRecentInitialSyncConfigurationAndProgressCopies(t *testing.T) {
	for _, n := range []int{-1, 101} {
		peer, store := newFakePeer(t), newMemStore()
		cfg := testConfig(peer, store)
		cfg.InitialSync = &InitialSyncConfig{ReadyGroupLimit: n}
		if _, err := New(cfg, &staticProvider{}); err == nil {
			t.Fatal("invalid limit", n)
		}
	}
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.InitialSync = &InitialSyncConfig{}
	c := newTestClient(t, peer, store, &cfg)
	if c.cfg.InitialSync.ReadyGroupLimit != 5 {
		t.Fatal("default limit")
	}
	c.progressMu.Lock()
	c.syncProgress.FailedGroups = []string{"agv_original"}
	c.progressMu.Unlock()
	p := c.InitialSyncProgress()
	p.FailedGroups[0] = "mutated"
	if c.InitialSyncProgress().FailedGroups[0] != "agv_original" {
		t.Fatal("progress leaked mutable slice")
	}
}

func TestRecentInitialSyncDefaultSelectsFiveOfSix(t *testing.T) {
	groups := []map[string]any{}
	for _, id := range []string{"agv_1", "agv_2", "agv_3", "agv_4", "agv_5", "agv_6"} {
		groups = append(groups, recentTestGroup(id, 100))
	}
	c, peer, store := demandClient(t, groups...)
	for _, g := range groups {
		peer.setHistory(g["groupId"].(string), coldRecords(1))
	}
	_, _ = c.OnDurableMessage(func(context.Context, DurableMessage) error { return nil })
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, time.Second, func() bool { return c.InitialSyncProgress().PriorityCompleted == 5 }) {
		t.Fatal(c.InitialSyncProgress())
	}
	if c.InitialSyncProgress().PriorityTotal != 5 || store.receivedSeq("agv_6") != 0 {
		t.Fatal("incorrect preload range")
	}
}
