package agmessage

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"testing"
)

func TestHistory500RecordProtocolBoundary(t *testing.T) {
	request := func(n int) []byte {
		return []byte(fmt.Sprintf(`{"t":"history_get","frameId":"f","groupId":"agv_boundary","afterSeq":"0","maxRecords":%d}`, n))
	}
	if _, err := decodeFrame(request(500), DirectionOutbound); err != nil {
		t.Fatal(err)
	}
	if _, err := decodeFrame(request(501), DirectionOutbound); err == nil {
		t.Fatal("501-record request accepted")
	}
	for _, n := range []int{500, 501} {
		raw := historyPageFrame("f", "agv_boundary", uint64(n), uint64(n), false, coldRecords(n))
		if len(raw) >= MaxFrameBytes {
			t.Fatal("boundary fixture exceeds byte budget")
		}
		_, err := decodeFrame(raw, DirectionInbound)
		if (n == 500) != (err == nil) {
			t.Fatal("history row boundary", n, err)
		}
	}
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.BackfillPageMaxRecords = 500
	if _, err := cfg.withDefaults(); err != nil {
		t.Fatal("500 config rejected", err)
	}
}

func TestAdaptiveBackfillPageEstimate(t *testing.T) {
	if got := nextBackfillPageLimit(coldRecords(20), 500); got != 500 {
		t.Fatal("small page did not grow", got)
	}
	large := coldRecords(3)
	for i := range large {
		large[i].Data = jsonData(map[string]any{"type": "large", "text": strings.Repeat("a", 32000)})
	}
	if got := nextBackfillPageLimit(large, 500); got != 16 {
		t.Fatal("large page did not shrink", got)
	}
	if got := nextBackfillPageLimit(coldRecords(20), 20); got != 20 {
		t.Fatal("explicit cap ignored", got)
	}
	if got := nextBackfillPageLimit(nil, 5); got != 5 {
		t.Fatal("empty estimate", got)
	}
}

func TestAdaptiveBackfillLargePagesDoNotKeepOverFetching(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	store.seedGroup("agv_large_adaptive", "conv")
	rows := coldRecords(12)
	for i := range rows {
		rows[i].Data = jsonData(map[string]any{"type": "large", "text": strings.Repeat("a", 32000)})
	}
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		after, _ := f.text("afterSeq")
		start, _ := strconv.Atoi(after)
		end := min(start+6, len(rows))
		fc.send(historyPageFrame(id, "agv_large_adaptive", 12, uint64(end), end < len(rows), rows[start:end]))
		return true
	})
	if err := c.backfillGroup(context.Background(), "agv_large_adaptive"); err != nil {
		t.Fatal(err)
	}
	requests := peer.framesOfType(frameHistoryGet)
	want := []int64{20, 16}
	if len(requests) != len(want) {
		t.Fatal("requests", len(requests))
	}
	for i, req := range requests {
		if got, _ := req.f.integer("maxRecords"); got != want[i] {
			t.Fatal("adaptive request", i, got)
		}
	}
	if store.receivedSeq("agv_large_adaptive") != 12 {
		t.Fatal("large history incomplete")
	}
}

func TestAdaptiveBackfillCapAndPublicHistoryDefault(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.BackfillPageMaxRecords = 20
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	store.seedGroup("agv_cap", "conv")
	peer.setHistory("agv_cap", coldRecords(45))
	if err := c.backfillGroup(context.Background(), "agv_cap"); err != nil {
		t.Fatal(err)
	}
	if peer.frameCount(frameHistoryGet) != 3 {
		t.Fatal("explicit cap ignored")
	}
	rows, err := c.GetHistory(context.Background(), "agv_cap", 0, 0)
	if err != nil || len(rows) != 20 {
		t.Fatal("manual default changed", len(rows), err)
	}
}

func TestAdaptiveBackfillConfigRejectsInvalidCap(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	for _, cap := range []int{-1, 501} {
		cfg := testConfig(peer, store)
		cfg.BackfillPageMaxRecords = cap
		if _, err := cfg.withDefaults(); err == nil {
			t.Fatal("invalid cap accepted", cap)
		}
	}
}
