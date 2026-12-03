package business

import (
	"context"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"path/filepath"
	"testing"
)

// 复现预发发现的空conversationId首次受理、原包重试、状态查询以及重启读回。
func TestOutboundCanonicalReceiptSurvivesRestart(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "receipt.db")
	db, err := OpenDatabase(path)
	if err != nil {
		t.Fatal(err)
	}
	s := db.State("owner-A")
	env := sdk.OutboundEnvelope{GroupID: "agv_test", ClientMessageID: "msg", DeliveryClass: "durable", DataHash: "same", Data: []byte(`{"type":"opaque"}`)}
	if err = s.SaveOutbound(ctx, env); err != nil {
		t.Fatal(err)
	}
	env.ConversationID = "agc_test"
	env.Accepted = true
	env.State = "accepted"
	env.ServerMessageID = "server-msg"
	if err = s.SaveOutbound(ctx, env); err != nil {
		t.Fatal("accepted receipt rejected", err)
	}
	// 原包重试更新不能把已补齐的会话ID清空。
	retry := env
	retry.ConversationID = ""
	if err = s.SaveOutbound(ctx, retry); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = OpenDatabase(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s = db.State("owner-A")
	got, ok, err := s.LoadOutbound(ctx, "msg")
	if err != nil || !ok || !got.Accepted || got.State != "accepted" || got.ConversationID != "agc_test" {
		t.Fatalf("accepted lost on restart: %+v %v", got, err)
	}
	// 后续状态查询确认persisted时可继续原地更新，不改变冻结身份。
	seq := uint64(7)
	got.Persisted = true
	got.State = "persisted"
	got.Seq = &seq
	if err = s.SaveOutbound(ctx, got); err != nil {
		t.Fatal(err)
	}
	got, _, _ = s.LoadOutbound(ctx, "msg")
	if !got.Persisted || got.Seq == nil || *got.Seq != 7 {
		t.Fatal("persisted receipt not saved")
	}
	if _, found, _ := db.State("owner-B").LoadOutbound(ctx, "msg"); found {
		t.Fatal("owner isolation lost")
	}
}

func TestOutboundReceiptCannotRebindFrozenIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, group, oldCID, newCID string
		mutate                      func(*sdk.OutboundEnvelope)
	}{
		{name: "wrong completion", group: "agv_test", newCID: "agc_other"},
		{name: "rebind", group: "agv_test", oldCID: "agc_test", newCID: "agc_other"},
		{name: "erase noncanonical", group: "agv_test", oldCID: "agc_other", newCID: ""},
		{name: "ordinary group", group: "legacy", newCID: "agc_legacy"},
		{name: "empty suffix", group: "agv_", newCID: "agc_"},
		{name: "group", group: "agv_test", newCID: "agc_test", mutate: func(e *sdk.OutboundEnvelope) { e.GroupID = "agv_other" }},
		{name: "payload", group: "agv_test", newCID: "agc_test", mutate: func(e *sdk.OutboundEnvelope) { e.DataHash = "different" }},
		{name: "class", group: "agv_test", newCID: "agc_test", mutate: func(e *sdk.OutboundEnvelope) { e.DeliveryClass = "transient" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, err := OpenDatabase(filepath.Join(t.TempDir(), "state.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			s := db.State("A")
			old := sdk.OutboundEnvelope{GroupID: tc.group, ConversationID: tc.oldCID, ClientMessageID: "m", DataHash: "same", DeliveryClass: "durable"}
			if err = s.SaveOutbound(context.Background(), old); err != nil {
				t.Fatal(err)
			}
			next := old
			next.ConversationID = tc.newCID
			next.Accepted = true
			if tc.mutate != nil {
				tc.mutate(&next)
			}
			if err = s.SaveOutbound(context.Background(), next); err == nil {
				t.Fatal("identity conflict accepted")
			}
			got, _, _ := s.LoadOutbound(context.Background(), "m")
			if got.Accepted || got.ConversationID != old.ConversationID || got.GroupID != old.GroupID || got.DataHash != old.DataHash {
				t.Fatal("failed update changed stored envelope")
			}
		})
	}
}
