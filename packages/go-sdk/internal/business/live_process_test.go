package business

import (
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strconv"
	"testing"
	"time"
)

func liveFrame(seq int, typ string, extra map[string]any) Row {
	body := map[string]any{"type": typ, "runId": "run", "messageId": "wire"}
	for k, v := range extra {
		body[k] = v
	}
	raw, _ := json.Marshal(map[string]any{"conversation_id": "root", "run_id": "run", "presentation_conversation_id": "root", "visibility": "public", "frame_type": typ, "sequence": strconv.Itoa(seq), "message_id": "wire", "body": body})
	return Row{ID: json.Number(strconv.Itoa(seq)), Source: "hub", DataType: "hub_frame", EntityKey: strconv.Itoa(seq), RootConversationID: "root", TurnID: "run", Payload: string(raw)}
}
func TestLiveSnapshotIsolationAndStoreRedaction(t *testing.T) {
	r := newLiveRoot(nil, ref("runtime", "root"), m.ConversationReadBinding{})
	r.consume(liveFrame(1, "TOOL_CALL_START", map[string]any{"toolCallId": "tool", "toolCallName": "shell", "input": map[string]any{"value": "safe"}}), true)
	snap := r.snapshot()
	snap.Items[0].Payload.Input.(map[string]any)["value"] = "changed"
	if r.snapshot().Items[0].Payload.Input.(map[string]any)["value"] != "safe" {
		t.Fatal("observer mutated shared projection")
	}
	r.store([]Row{row("2", "conversation_message", map[string]any{"op": "upsert", "conversation_id": "root", "id": "m", "source_conversation_id": "root", "turn_id": "run", "summary_output_json": `{"contentRedacted":true}`})})
	if len(r.snapshot().Items) != 0 {
		t.Fatal("redacted live contents retained")
	}
	r.consume(liveFrame(3, "TOOL_CALL_RESULT", map[string]any{"toolCallId": "tool", "result": "secret"}), true)
	if len(r.snapshot().Items) != 0 {
		t.Fatal("late frame resurrected redaction")
	}
}
func TestLiveToolEndDoesNotInventSuccessAndBudgetIsBounded(t *testing.T) {
	r := newLiveRoot(nil, ref("runtime", "root"), m.ConversationReadBinding{})
	r.consume(liveFrame(1, "TOOL_CALL_START", map[string]any{"toolCallId": "tool"}), true)
	r.consume(liveFrame(2, "TOOL_CALL_END", map[string]any{"toolCallId": "tool"}), true)
	if r.snapshot().Items[0].State != "running" {
		t.Fatal("args end invented completion")
	}
	r.consume(liveFrame(3, "TOOL_CALL_RESULT", map[string]any{"toolCallId": "tool", "result": "ok"}), true)
	if r.snapshot().Items[0].State != "completed" {
		t.Fatal("result not applied")
	}
	for i := 4; i < 1500; i++ {
		r.consume(liveFrame(i, "TOOL_CALL_START", map[string]any{"toolCallId": "tool-" + strconv.Itoa(i)}), true)
	}
	if len(r.entries) > 1024 || !r.diagnostics.Limited {
		t.Fatal("unbounded live registry", len(r.entries))
	}
}
func TestLiveSubscribersShareRootAndLastUnsubscribeReleases(t *testing.T) {
	s, target := webService(t)
	h := &historyFixture{group: historyGroup(target)}
	s.historyTransport = h
	if e := s.apply(context.Background(), target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("1", "demo")}, nil); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	updates := make(chan m.LiveProcessSnapshot, 10)
	o := m.SubscriptionListener[m.LiveProcessSnapshot]{OnSnapshot: func(v m.Snapshot[m.LiveProcessSnapshot]) {
		select {
		case updates <- v.Data:
		default:
		}
	}, OnError: func(e error) { t.Error(e) }}
	first, e := s.SubscribeLiveProcess(ctx, ref("runtime", "root"), o)
	if e != nil {
		t.Fatal(e)
	}
	second, e := s.SubscribeLiveProcess(ctx, ref("runtime", "root"), o)
	if e != nil {
		t.Fatal(e)
	}
	first.Unsubscribe()
	s.liveMu.Lock()
	if len(s.live) != 1 {
		t.Fatal("one observer revoked another")
	}
	s.liveMu.Unlock()
	s.publishLiveRows(target, "root", []Row{liveFrame(1, "REASONING_MESSAGE_START", nil), liveFrame(2, "REASONING_MESSAGE_CONTENT", map[string]any{"delta": "thinking"})})
	s.signal()
	deadline := time.After(3 * time.Second)
	seen := false
	for !seen {
		select {
		case v := <-updates:
			seen = len(v.Items) > 0
		case <-deadline:
			t.Fatal("no live callback")
		}
	}
	second.Unsubscribe()
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	if len(s.live) != 0 {
		t.Fatal("last observer leaked root")
	}
}

func historyGroup(t *Target) sdk.VirtualGroup {
	return sdk.VirtualGroup{GroupID: "g", ConversationID: "root", ControllerUserID: t.Machine, Status: "ready", MembershipGeneration: 1}
}
