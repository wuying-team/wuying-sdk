package business

import (
	"context"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"path/filepath"
	"testing"
)

func TestStreamSendStateSurvivesRestartAndFencesPendingEnd(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "streams.db")
	db, err := OpenDatabase(path)
	if err != nil {
		t.Fatal(err)
	}
	state := db.State("owner-A")
	newEnv := func(id, phase string) sdk.OutboundEnvelope {
		return sdk.OutboundEnvelope{ClientMessageID: id, GroupID: "agv_test", ConversationID: "agc_test", DeliveryClass: "transient", DataHash: id, Data: []byte(`{"type":"opaque"}`), Stream: &sdk.StreamMeta{ID: "flow", Phase: phase}}
	}
	start, err := state.BeginStreamPacket(ctx, "agv_test", newEnv("one", "start"), sdk.StreamSend{ID: "flow", Phase: "start"}, 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = state.BeginStreamPacket(ctx, "agv_test", newEnv("end", "end"), sdk.StreamSend{ID: "flow", Phase: "end"}, 2); err == nil {
		t.Fatal("end overtook unknown start")
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = OpenDatabase(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	state = db.State("owner-A")
	start.Accepted = true
	if err = state.SettleStreamPacket(ctx, "agv_test", "flow", 1, sdk.StreamPacketAccepted, start); err != nil {
		t.Fatal(err)
	}
	end, err := state.BeginStreamPacket(ctx, "agv_test", newEnv("end", "end"), sdk.StreamSend{ID: "flow", Phase: "end"}, 2)
	if err != nil || end.Stream.Seq != 2 {
		t.Fatal(end, err)
	}
	if _, err = state.BeginStreamPacket(ctx, "agv_test", newEnv("late", "delta"), sdk.StreamSend{ID: "flow", Phase: "delta"}, 3); err == nil {
		t.Fatal("delta after pending end")
	}
	if err = state.CleanupGroup(ctx, "agv_test"); err != nil {
		t.Fatal(err)
	}
	end.Accepted = true
	if err = state.SettleStreamPacket(ctx, "agv_test", "flow", 2, sdk.StreamPacketAccepted, end); err == nil {
		t.Fatal("late reply resurrected removed group")
	}
}
