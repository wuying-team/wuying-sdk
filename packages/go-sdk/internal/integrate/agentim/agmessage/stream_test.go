package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func streamConfig(peer *fakePeer, store MessageStateStore) Config {
	cfg := testConfig(peer, store)
	cfg.StreamMode = StreamModeReplayV1
	return cfg
}

func connectStreamClient(t *testing.T, peer *fakePeer, store MessageStateStore) *Client {
	t.Helper()
	cfg := streamConfig(peer, store)
	c := newTestClient(t, peer, store, &cfg)
	connectTestClient(t, c)
	return c
}

func publishFramesFor(p *fakePeer, clientMessageID string) []*frame {
	var out []*frame
	for _, r := range p.framesOfType(framePublish) {
		if cmid, _ := r.f.text("clientMessageId"); cmid == clientMessageID {
			out = append(out, r.f)
		}
	}
	return out
}

// streamData builds one opaque test business payload. Every business data
// value must carry a non-empty string type; the body stays opaque to the SDK,
// exactly like a real AG payload.
func streamData(fields map[string]any) json.RawMessage {
	fields["type"] = "test.opaque"
	return jsonData(fields)
}

// countCode counts reported errors carrying one code.
func countCode(errs []error, code ErrorCode) int {
	n := 0
	for _, err := range errs {
		var ae *AGMessageError
		if errors.As(err, &ae) && ae.Code == code {
			n++
		}
	}
	return n
}

// rxCollector records stream receive callbacks for assertions.
type rxCollector struct {
	mu        sync.Mutex
	events    []StreamEvent
	transient []TransientMessage
	errs      []error
}

func newRxCollector(t *testing.T, c *Client) *rxCollector {
	t.Helper()
	r := &rxCollector{}
	if _, err := c.SubscribeStreamEvents(func(ctx context.Context, e StreamEvent) error {
		r.mu.Lock()
		r.events = append(r.events, e)
		r.mu.Unlock()
		return nil
	}); err != nil {
		t.Fatalf("SubscribeStreamEvents: %v", err)
	}
	if _, err := c.OnTransientMessage(func(ctx context.Context, m TransientMessage) error {
		r.mu.Lock()
		r.transient = append(r.transient, m)
		r.mu.Unlock()
		return nil
	}); err != nil {
		t.Fatalf("OnTransientMessage: %v", err)
	}
	c.OnError(func(err error) {
		r.mu.Lock()
		r.errs = append(r.errs, err)
		r.mu.Unlock()
	})
	return r
}

func (r *rxCollector) counts() (int, int, []error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := 0
	for _, event := range r.events {
		if event.Type != "lifecycle" {
			n++
		}
	}
	return n, len(r.transient), append([]error(nil), r.errs...)
}

func (r *rxCollector) eventList() []StreamEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []StreamEvent
	for _, event := range r.events {
		if event.Type != "lifecycle" {
			out = append(out, event)
		}
	}
	return out
}

// lastStreamHistoryRequest decodes the most recent stream_history call frame
// for one stream id.
func lastStreamHistoryRequest(t *testing.T, p *fakePeer, streamID string) map[string]any {
	t.Helper()
	var last map[string]any
	found := false
	for _, r := range p.framesOfType(frameCall) {
		op, _ := r.f.text("operation")
		if op != OpStreamHistory {
			continue
		}
		var req map[string]any
		if err := json.Unmarshal(r.f.rawField("request"), &req); err != nil {
			t.Fatalf("stream_history request not JSON: %v", err)
		}
		if id, _ := req["streamId"].(string); id != streamID {
			continue
		}
		last = req
		found = true
	}
	if !found {
		t.Fatalf("no stream_history call was recorded for stream %s", streamID)
	}
	return last
}

// ---------------------------------------------------------------------------
// negotiation
// ---------------------------------------------------------------------------

func TestStreamModeNegotiatedViaWelcomeEcho(t *testing.T) {
	p := newFakePeer(t)
	store := newMemStore()
	c := connectStreamClient(t, p, store)

	hello := p.framesOfType(frameHello)
	if len(hello) != 1 {
		t.Fatalf("hello frames = %d, want 1", len(hello))
	}
	if mode, ok, _ := hello[0].f.optText("streamMode"); !ok || mode != StreamModeReplayV1 {
		t.Fatalf("hello streamMode = %q (ok=%v)", mode, ok)
	}

	receipt, err := c.PublishStreamTransient(context.Background(), "agv_s1", "", "neg-1",
		StreamSend{ID: "neg-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1}))
	if err != nil {
		t.Fatalf("stream publish after negotiation: %v", err)
	}
	if receipt.State != PublishStateAccepted || receipt.Seq != nil || receipt.Persisted {
		t.Fatalf("unexpected receipt %+v", receipt)
	}
}

func TestStreamModeMissingEchoRefusesReady(t *testing.T) {
	p := newFakePeer(t)
	p.mu.Lock()
	p.suppressStreamMode = true
	p.mu.Unlock()
	cfg := streamConfig(p, newMemStore())
	c := newTestClient(t, p, cfg.Store, &cfg)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	err := c.Connect(ctx)
	var ae *AGMessageError
	if !errors.As(err, &ae) {
		t.Fatalf("Connect error = %v, want an AGMessageError", err)
	}
	if ae.Code != CodeUnsupportedVersion {
		t.Fatalf("Connect code = %s, want %s", ae.Code, CodeUnsupportedVersion)
	}
}

// ---------------------------------------------------------------------------
// send side
// ---------------------------------------------------------------------------

func TestStreamPublishAssignsContiguousSeq(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	ctx := context.Background()

	packets := []struct {
		cmid  string
		phase string
	}{
		{"seq-1", StreamPhaseStart},
		{"seq-2", StreamPhaseDelta},
		{"seq-3", StreamPhaseEnd},
	}
	for _, pkt := range packets {
		if _, err := c.PublishStreamTransient(ctx, "agv_s2", "", pkt.cmid,
			StreamSend{ID: "seq-stream", Phase: pkt.phase}, streamData(map[string]any{"k": pkt.cmid})); err != nil {
			t.Fatalf("publish %s: %v", pkt.cmid, err)
		}
	}
	for i, pkt := range packets {
		frames := publishFramesFor(p, pkt.cmid)
		if len(frames) != 1 {
			t.Fatalf("%s publish frames = %d, want 1", pkt.cmid, len(frames))
		}
		meta := parseStreamMetaValue(frames[0].field("stream"))
		if meta == nil {
			t.Fatalf("%s carried no stream metadata", pkt.cmid)
		}
		if meta.ID != "seq-stream" || meta.Phase != pkt.phase {
			t.Fatalf("%s stream = %+v", pkt.cmid, meta)
		}
		if want := fmt.Sprintf("%d", i+1); meta.SeqString != want {
			t.Fatalf("%s seq = %q, want %q", pkt.cmid, meta.SeqString, want)
		}
		if meta.IssuedAtMs <= 0 {
			t.Fatalf("%s issuedAtMs = %d", pkt.cmid, meta.IssuedAtMs)
		}
	}

	// A closed stream never reopens with the same id.
	if _, err := c.PublishStreamTransient(ctx, "agv_s2", "", "seq-4",
		StreamSend{ID: "seq-stream", Phase: StreamPhaseDelta}, streamData(map[string]any{"k": "seq-4"})); !isCode(err, CodeConflict) {
		t.Fatalf("reopen after end error = %v, want CONFLICT", err)
	}
	// A fresh client-side stream must start with phase=start.
	if _, err := c.PublishStreamTransient(ctx, "agv_s2", "", "seq-5",
		StreamSend{ID: "other-stream", Phase: StreamPhaseDelta}, streamData(map[string]any{"k": "seq-5"})); !isCode(err, CodeConflict) {
		t.Fatalf("delta without start error = %v, want CONFLICT", err)
	}
}

func TestStreamInternalReceiptIsNotKafkaAccepted(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	p.onFrame(framePublish, func(fc *fakeConn, f *frame) bool {
		fid, _ := f.text("frameId")
		cmid, _ := f.text("clientMessageId")
		fc.send(publishResultFrame(fid, "agv_weak", "agc_weak", cmid, "sm-weak", DeliveryClassTransient, nil, false, "internal", parseStreamMetaValue(f.field("stream"))))
		return true
	})
	_, err := c.PublishTransient(context.Background(), "agv_weak", "", "weak", streamData(map[string]any{"n": 1}), StreamSend{ID: "weak-stream", Phase: StreamPhaseStart})
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodePersistenceUnknown {
		t.Fatalf("expected unknown, got %v", err)
	}
}

func TestStreamRetryKeepsFrozenMetadata(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	ctx := context.Background()

	if _, err := c.PublishStreamTransient(ctx, "agv_s3", "", "ret-1",
		StreamSend{ID: "ret-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); err != nil {
		t.Fatalf("start: %v", err)
	}

	var swallow atomic.Bool
	swallow.Store(true)
	p.onFrame(framePublish, func(fc *fakeConn, f *frame) bool {
		cmid, _ := f.text("clientMessageId")
		return cmid == "ret-2" && swallow.Load()
	})
	_, err := c.PublishStreamTransient(ctx, "agv_s3", "", "ret-2",
		StreamSend{ID: "ret-stream", Phase: StreamPhaseDelta}, streamData(map[string]any{"a": 2}))
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodePersistenceUnknown || ae.Retry == nil {
		t.Fatalf("unknown publish error = %v", err)
	}
	if !ae.Retryable {
		t.Fatal("retained unknown stream packet must be retryable")
	}
	swallow.Store(false)
	receipt, rerr := c.RetryPublish(ctx, ae.Retry)
	if rerr != nil {
		t.Fatalf("RetryPublish: %v", rerr)
	}
	if receipt.State != PublishStateAccepted {
		t.Fatalf("retry receipt = %+v", receipt)
	}

	frames := publishFramesFor(p, "ret-2")
	if len(frames) != 2 {
		t.Fatalf("ret-2 publish frames = %d, want 2", len(frames))
	}
	first := parseStreamMetaValue(frames[0].field("stream"))
	second := parseStreamMetaValue(frames[1].field("stream"))
	if first == nil || second == nil {
		t.Fatal("retry frames carried no stream metadata")
	}
	if first.SeqString != second.SeqString || first.IssuedAtMs != second.IssuedAtMs ||
		first.ID != second.ID || first.Phase != second.Phase {
		t.Fatalf("retry changed frozen metadata: %+v vs %+v", first, second)
	}
	if first.SeqString != "2" {
		t.Fatalf("delta seq = %q, want 2", first.SeqString)
	}
}

func TestStreamEndWaitsForAllPriorAccepted(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	ctx := context.Background()

	if _, err := c.PublishStreamTransient(ctx, "agv_s4", "", "gate-1",
		StreamSend{ID: "gate-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); err != nil {
		t.Fatalf("start: %v", err)
	}

	var swallow atomic.Bool
	swallow.Store(true)
	p.onFrame(framePublish, func(fc *fakeConn, f *frame) bool {
		cmid, _ := f.text("clientMessageId")
		return cmid == "gate-2" && swallow.Load()
	})
	_, err := c.PublishStreamTransient(ctx, "agv_s4", "", "gate-2",
		StreamSend{ID: "gate-stream", Phase: StreamPhaseDelta}, streamData(map[string]any{"a": 2}))
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodePersistenceUnknown || ae.Retry == nil {
		t.Fatalf("delta publish error = %v", err)
	}

	// The earlier packet is unresolved: end must be refused before any frame.
	if _, err := c.PublishStreamTransient(ctx, "agv_s4", "", "gate-3",
		StreamSend{ID: "gate-stream", Phase: StreamPhaseEnd}, streamData(map[string]any{"a": 3})); !isCode(err, CodeConflict) {
		t.Fatalf("end while unresolved error = %v, want CONFLICT", err)
	}
	if frames := publishFramesFor(p, "gate-3"); len(frames) != 0 {
		t.Fatalf("refused end was still written: %d frames", len(frames))
	}

	swallow.Store(false)
	if _, rerr := c.RetryPublish(ctx, ae.Retry); rerr != nil {
		t.Fatalf("RetryPublish(delta): %v", rerr)
	}
	// Now every earlier packet is accepted and end may commit.
	if _, err := c.PublishStreamTransient(ctx, "agv_s4", "", "gate-3",
		StreamSend{ID: "gate-stream", Phase: StreamPhaseEnd}, streamData(map[string]any{"a": 3})); err != nil {
		t.Fatalf("end after resolve: %v", err)
	}
	endFrames := publishFramesFor(p, "gate-3")
	if len(endFrames) != 1 {
		t.Fatalf("end publish frames = %d, want 1", len(endFrames))
	}
	if meta := parseStreamMetaValue(endFrames[0].field("stream")); meta == nil || meta.SeqString != "3" || meta.Phase != StreamPhaseEnd {
		t.Fatalf("end stream metadata = %+v", meta)
	}
}

func TestStreamPublishValidation(t *testing.T) {
	p := newFakePeer(t)
	ctx := context.Background()

	// Not connected: a stream publish has a definite outcome (nothing stored,
	// nothing sent) and is not reported as an unknown publish.
	offline := newTestClient(t, p, newMemStore(), nil)
	if _, err := offline.PublishStreamTransient(ctx, "agv_v1", "", "v-1",
		StreamSend{ID: "val-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); !isCode(err, CodeInternal) {
		t.Fatalf("offline stream publish error = %v, want INTERNAL", err)
	}
	if _, err := offline.PublishStreamTransient(ctx, "agv_v1", "", "v-2",
		StreamSend{ID: "bad id", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("bad id error = %v, want INVALID_ARGUMENT", err)
	}
	if _, err := offline.PublishStreamTransient(ctx, "agv_v1", "", "v-3",
		StreamSend{ID: "val-stream", Phase: "chunk"}, streamData(map[string]any{"a": 1})); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("bad phase error = %v, want INVALID_ARGUMENT", err)
	}
	if _, err := offline.PublishStreamTransient(ctx, "", "agc_c1", "v-4",
		StreamSend{ID: "val-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("missing groupId error = %v, want INVALID_ARGUMENT", err)
	}

	// Connected without the negotiated mode: the interlock refuses.
	plain := newTestClient(t, p, newMemStore(), nil)
	connectTestClient(t, plain)
	if _, err := plain.PublishStreamTransient(ctx, "agv_v1", "", "v-5",
		StreamSend{ID: "val-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); !isCode(err, CodeUnsupportedVersion) {
		t.Fatalf("unnegotiated stream publish error = %v, want UNSUPPORTED_VERSION", err)
	}

	// Cross reuse of one clientMessageId between plain and stream envelopes.
	streamed := connectStreamClient(t, p, newMemStore())
	if _, err := streamed.PublishTransient(ctx, "agv_v1", "", "c-1", streamData(map[string]any{"a": 1})); err != nil {
		t.Fatalf("plain publish: %v", err)
	}
	if _, err := streamed.PublishStreamTransient(ctx, "agv_v1", "", "c-1",
		StreamSend{ID: "val-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); !isCode(err, CodeMessageConflict) {
		t.Fatalf("plain->stream reuse error = %v, want MESSAGE_CONFLICT", err)
	}
	if _, err := streamed.PublishStreamTransient(ctx, "agv_v1", "", "c-2",
		StreamSend{ID: "val-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); err != nil {
		t.Fatalf("stream publish: %v", err)
	}
	if _, err := streamed.PublishTransient(ctx, "agv_v1", "", "c-2", streamData(map[string]any{"a": 1})); !isCode(err, CodeMessageConflict) {
		t.Fatalf("stream->plain reuse error = %v, want MESSAGE_CONFLICT", err)
	}
	// Same id/phase replay of an accepted packet is idempotent.
	if _, err := streamed.PublishStreamTransient(ctx, "agv_v1", "", "c-2",
		StreamSend{ID: "val-stream", Phase: StreamPhaseStart}, streamData(map[string]any{"a": 1})); err != nil {
		t.Fatalf("idempotent stream replay: %v", err)
	}
	// Same clientMessageId must never switch phase.
	if _, err := streamed.PublishStreamTransient(ctx, "agv_v1", "", "c-2",
		StreamSend{ID: "val-stream", Phase: StreamPhaseDelta}, streamData(map[string]any{"a": 1})); !isCode(err, CodeMessageConflict) {
		t.Fatalf("phase switch error = %v, want MESSAGE_CONFLICT", err)
	}
}

// ---------------------------------------------------------------------------
// receive side
// ---------------------------------------------------------------------------

func TestStreamReceiveDedupConflictAndOpaqueOutlet(t *testing.T) {
	p := newFakePeer(t)
	store := newMemStore()
	c := connectStreamClient(t, p, store)

	var (
		mu        sync.Mutex
		events    []StreamEvent
		transient []TransientMessage
		errs      []error
	)
	if _, err := c.SubscribeStreamEvents(func(ctx context.Context, e StreamEvent) error {
		mu.Lock()
		events = append(events, e)
		mu.Unlock()
		return nil
	}); err != nil {
		t.Fatalf("SubscribeStreamEvents: %v", err)
	}
	if _, err := c.OnTransientMessage(func(ctx context.Context, m TransientMessage) error {
		mu.Lock()
		transient = append(transient, m)
		mu.Unlock()
		return nil
	}); err != nil {
		t.Fatalf("OnTransientMessage: %v", err)
	}
	c.OnError(func(err error) {
		mu.Lock()
		errs = append(errs, err)
		mu.Unlock()
	})

	fc := p.lastConn()
	group := "agv_rs1"
	p.pushStreamDelivery(fc, group, "m1", "c-m1", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 5})
	// 完全相同的原包静默去重；换messageId/时间则属于冲突。
	p.pushStreamDelivery(fc, group, "m1", "c-m1", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 5})
	p.pushStreamDelivery(fc, group, "m1b", "c-m1b", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 6})
	// 同seq不同元数据：MESSAGE_CONFLICT。非法phase/seq组合由共享codec向量覆盖。
	p.pushStreamDelivery(fc, group, "m1c", "c-m1c", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 13})
	p.pushStreamDelivery(fc, group, "m2", "c-m2", "user-9", streamData(map[string]any{"a": 2}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseDelta, Seq: 2, SeqString: "2", IssuedAtMs: 7})
	// Same seq, different content: MESSAGE_CONFLICT.
	p.pushStreamDelivery(fc, group, "m2b", "c-m2b", "user-9", streamData(map[string]any{"a": 22}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseDelta, Seq: 2, SeqString: "2", IssuedAtMs: 8})
	p.pushStreamDelivery(fc, group, "m3", "c-m3", "user-9", streamData(map[string]any{"a": 3}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseEnd, Seq: 3, SeqString: "3", IssuedAtMs: 9})
	// Any packet after end (new seq): MESSAGE_CONFLICT.
	p.pushStreamDelivery(fc, group, "m4", "c-m4", "user-9", streamData(map[string]any{"a": 4}),
		&StreamMeta{ID: "rx-stream", Phase: StreamPhaseDelta, Seq: 4, SeqString: "4", IssuedAtMs: 10})
	if !waitFor(t, 3*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(events) == 3 && len(errs) >= 4
	}) {
		mu.Lock()
		t.Fatalf("events=%d errors=%d", len(events), len(errs))
		mu.Unlock()
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 3 {
		t.Fatalf("stream events = %d, want 3 (duplicate must be dropped)", len(events))
	}
	wantPhases := []string{StreamPhaseStart, StreamPhaseDelta, StreamPhaseEnd}
	wantSeqs := []uint64{1, 2, 3}
	for i, e := range events {
		if e.Stream.Phase != wantPhases[i] || e.Stream.Seq != wantSeqs[i] || e.Stream.ID != "rx-stream" {
			t.Fatalf("event %d = %+v", i, e.Stream)
		}
		if e.GroupID != group || e.SenderUserID != "user-9" {
			t.Fatalf("event %d routing = %+v", i, e)
		}
		if e.Stream.IssuedAtMs <= 0 {
			t.Fatalf("event %d issuedAtMs = %d", i, e.Stream.IssuedAtMs)
		}
	}
	var decoded []map[string]any
	for _, e := range events {
		var m map[string]any
		if err := json.Unmarshal(e.Data, &m); err != nil {
			t.Fatalf("opaque data is not JSON: %v", err)
		}
		decoded = append(decoded, m)
	}
	if decoded[0]["a"] != float64(1) || decoded[1]["a"] != float64(2) || decoded[2]["a"] != float64(3) {
		t.Fatalf("opaque data mismatch: %v", decoded)
	}
	if len(transient) != 3 {
		t.Fatalf("transient deliveries = %d, want 3", len(transient))
	}
	for _, m := range transient {
		if m.Stream == nil {
			t.Fatalf("transient message lost its stream metadata: %+v", m)
		}
	}

	conflicts := 0
	for _, err := range errs {
		var ae *AGMessageError
		if errors.As(err, &ae) && ae.Code == CodeMessageConflict {
			conflicts++
		}
	}
	if conflicts < 4 {
		t.Fatalf("MESSAGE_CONFLICT reports = %d, want >= 4", conflicts)
	}

	// Stream deliveries never touch the durable inbox or its cursors.
	if store.receivedSeq(group) != 0 || store.appliedSeq(group) != 0 || store.inboxCount(group) != 0 {
		t.Fatalf("durable state was advanced: received=%d applied=%d inbox=%d",
			store.receivedSeq(group), store.appliedSeq(group), store.inboxCount(group))
	}
}

// ---------------------------------------------------------------------------
// read operations
// ---------------------------------------------------------------------------

func TestStreamReadOps(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	ctx := context.Background()

	p.setCallResult(OpStreamList, jsonData(map[string]any{
		"streams": []map[string]any{
			{"senderUserId": "user-9", "streamId": "a", "status": "active", "minSeq": "1", "maxSeq": "5", "updatedAtMs": 11, "expiresAtMs": 12},
			{"groupId": "agv_read", "senderUserId": "user-8", "streamId": "b", "status": "closed", "minSeq": "3", "maxSeq": "3", "updatedAtMs": 13, "expiresAtMs": 14},
		},
		"nextCursor": "cur-2",
	}))
	page, err := c.StreamList(ctx, "agv_read", "", 0)
	if err != nil {
		t.Fatalf("StreamList: %v", err)
	}
	if len(page.Streams) != 2 || page.NextCursor != "cur-2" {
		t.Fatalf("StreamList page = %+v", page)
	}
	if page.Streams[0].GroupID != "agv_read" || page.Streams[0].Status != StreamStatusActive || page.Streams[0].MinSeq != 1 || page.Streams[0].MaxSeq != 5 {
		t.Fatalf("StreamList[0] = %+v", page.Streams[0])
	}
	if page.Streams[1].SenderUserID != "user-8" || page.Streams[1].Status != StreamStatusClosed {
		t.Fatalf("StreamList[1] = %+v", page.Streams[1])
	}

	p.setCallResult(OpStreamState, jsonData(map[string]any{
		"groupId": "agv_read", "senderUserId": "user-9", "streamId": "a",
		"status": "closing", "minSeq": "2", "maxSeq": "7", "updatedAtMs": 21, "expiresAtMs": 22,
	}))
	info, err := c.StreamState(ctx, "agv_read", "user-9", "a")
	if err != nil {
		t.Fatalf("StreamState: %v", err)
	}
	if info.Status != StreamStatusClosing || info.MinSeq != 2 || info.MaxSeq != 7 || info.ExpiresAtMs != 22 {
		t.Fatalf("StreamState = %+v", info)
	}

	// not_found/closed carry no body; the status is the only signal.
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": "agv_read", "senderUserId": "user-9", "streamId": "gone",
		"status": "not_found", "minSeq": "0", "maxSeq": "0", "updatedAtMs": 0, "expiresAtMs": 0,
		"records": []map[string]any{}, "nextAfterSeq": "0", "more": false,
	}))
	nf, err := c.StreamHistory(ctx, "agv_read", "user-9", "gone", 0, 0)
	if err != nil {
		t.Fatalf("StreamHistory not_found: %v", err)
	}
	if nf.Status != StreamStatusNotFound || len(nf.Records) != 0 {
		t.Fatalf("not_found page = %+v", nf)
	}

	// A truncated window must never be fabricated into rows.
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": "agv_read", "senderUserId": "user-9", "streamId": "a",
		"status": "truncated", "minSeq": "9", "maxSeq": "12", "updatedAtMs": 31, "expiresAtMs": 32,
		"records": []map[string]any{}, "nextAfterSeq": "4", "more": false,
	}))
	tr, err := c.StreamHistory(ctx, "agv_read", "user-9", "a", 4, 10)
	if err != nil {
		t.Fatalf("StreamHistory truncated: %v", err)
	}
	if tr.Status != StreamStatusTruncated || len(tr.Records) != 0 || tr.MinSeq != 9 {
		t.Fatalf("truncated page = %+v", tr)
	}

	// Full records keep the nested stream metadata and the raw record.
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": "agv_read", "senderUserId": "user-9", "streamId": "a",
		"status": "closing", "minSeq": "1", "maxSeq": "2", "updatedAtMs": 41, "expiresAtMs": 42,
		"records": []map[string]any{
			{"t": "delivery", "groupId": "agv_read", "deliveryClass": "transient", "seq": nil, "messageId": "h1", "clientMessageId": "hc1", "senderUserId": "user-9",
				"stream": map[string]any{"id": "a", "phase": "start", "seq": "1", "issuedAtMs": 100},
				"data":   map[string]any{"type": "test.opaque", "a": 1}},
			{"t": "delivery", "groupId": "agv_read", "deliveryClass": "transient", "seq": nil, "messageId": "h2", "clientMessageId": "hc2", "senderUserId": "user-9",
				"stream": map[string]any{"id": "a", "phase": "end", "seq": "2", "issuedAtMs": 101},
				"data":   map[string]any{"type": "test.opaque", "a": 2}},
		},
		"nextAfterSeq": "2", "more": true,
	}))
	hpage, err := c.StreamHistory(ctx, "agv_read", "user-9", "a", 0, 5)
	if err != nil {
		t.Fatalf("StreamHistory records: %v", err)
	}
	if len(hpage.Records) != 2 || !hpage.More || hpage.NextAfterSeq != 2 {
		t.Fatalf("history page = %+v", hpage)
	}
	if hpage.Records[0].Seq != 1 || hpage.Records[0].Phase != StreamPhaseStart || hpage.Records[0].IssuedAtMs != 100 {
		t.Fatalf("record[0] = %+v", hpage.Records[0])
	}
	if hpage.Records[1].Seq != 2 || hpage.Records[1].Phase != StreamPhaseEnd {
		t.Fatalf("record[1] = %+v", hpage.Records[1])
	}
	if len(hpage.Records[0].Raw) == 0 || !strings.Contains(string(hpage.Records[0].Raw), `"stream"`) {
		t.Fatalf("raw record lost: %s", hpage.Records[0].Raw)
	}

	// Request shape: afterSeq travels as a decimal string; limits are explicit.
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": "agv_read", "senderUserId": "user-9", "streamId": "a",
		"status": "active", "minSeq": "1", "maxSeq": "1", "updatedAtMs": 1, "expiresAtMs": 2,
		"records": []map[string]any{}, "nextAfterSeq": "7", "more": false,
	}))
	if _, err := c.StreamHistory(ctx, "agv_read", "user-9", "a", 7, 5); err != nil {
		t.Fatalf("StreamHistory wire: %v", err)
	}
	var histReq map[string]any
	calls := p.framesOfType(frameCall)
	if len(calls) == 0 {
		t.Fatal("no call frames recorded")
	}
	foundHist := false
	for _, r := range calls {
		op, _ := r.f.text("operation")
		if op != OpStreamHistory {
			continue
		}
		if err := json.Unmarshal(r.f.rawField("request"), &histReq); err != nil {
			t.Fatalf("request not JSON: %v", err)
		}
		foundHist = true
	}
	if !foundHist {
		t.Fatal("stream_history call frame not found")
	}
	if v, ok := histReq["afterSeq"].(string); !ok || v != "7" {
		t.Fatalf("afterSeq wire form = %v", histReq["afterSeq"])
	}
	if v, ok := histReq["maxRecords"].(float64); !ok || v != 5 {
		t.Fatalf("maxRecords = %v", histReq["maxRecords"])
	}
	if histReq["groupId"] != "agv_read" || histReq["senderUserId"] != "user-9" || histReq["streamId"] != "a" {
		t.Fatalf("stream_history request = %v", histReq)
	}

	// Validation refusals happen before any frame is sent.
	if _, err := c.StreamList(ctx, "agv_read", "", StreamListMaxLimit+1); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("StreamList limit error = %v", err)
	}
	if _, err := c.StreamHistory(ctx, "agv_read", "user-9", "a", 0, StreamHistoryMaxRecords+1); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("StreamHistory maxRecords error = %v", err)
	}
	if _, err := c.StreamState(ctx, "agv_read", "", "a"); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("StreamState sender error = %v", err)
	}
	if _, err := c.StreamState(ctx, "agv_read", "user-9", "bad id"); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("StreamState id error = %v", err)
	}

	// An unknown status never decodes into a fabricated state.
	p.setCallResult(OpStreamState, jsonData(map[string]any{
		"groupId": "agv_read", "senderUserId": "user-9", "streamId": "a",
		"status": "expired", "minSeq": "0", "maxSeq": "0",
	}))
	if _, err := c.StreamState(ctx, "agv_read", "user-9", "a"); !isCode(err, CodeInvalidArgument) {
		t.Fatalf("unknown status error = %v", err)
	}

	// Infrastructure failures arrive as error frames and are propagated.
	p.setCallResult(OpStreamState, nil)
	p.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpStreamState {
			return false
		}
		fid, _ := f.text("frameId")
		fc.send(errorFrame(fid, "INTERNAL", "cache unavailable", true, ""))
		return true
	})
	if _, err := c.StreamState(ctx, "agv_read", "user-9", "a"); !isCode(err, CodeInternal) {
		t.Fatalf("infrastructure error = %v", err)
	}
}

// ---------------------------------------------------------------------------
// receive sequencing (replay_v1)
// ---------------------------------------------------------------------------

// A push gap (seq1 then seq3) is healed by replaying seq2 from stream_history
// on a replay worker; the buffered seq3 is then delivered right after seq2.
func TestStreamReceiveReplaysGapFromHistory(t *testing.T) {
	p := newFakePeer(t)
	store := newMemStore()
	c := connectStreamClient(t, p, store)
	rx := newRxCollector(t, c)

	group := "agv_rp1"
	streamID := "gap-stream"
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": group, "senderUserId": "user-9", "streamId": streamID,
		"status": "active", "minSeq": "1", "maxSeq": "3", "updatedAtMs": 1, "expiresAtMs": 2,
		"records": []map[string]any{
			{"t": "delivery", "groupId": group, "deliveryClass": "transient", "seq": nil, "messageId": "g2", "clientMessageId": "gc2", "senderUserId": "user-9",
				"stream": map[string]any{"id": streamID, "phase": "delta", "seq": "2", "issuedAtMs": 102},
				"data":   map[string]any{"type": "test.opaque", "a": 2}},
		},
		"nextAfterSeq": "2", "more": false,
	}))

	fc := p.lastConn()
	p.pushStreamDelivery(fc, group, "g1", "gc1", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 101})
	p.pushStreamDelivery(fc, group, "g3", "gc3", "user-9", streamData(map[string]any{"a": 3}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseEnd, Seq: 3, SeqString: "3", IssuedAtMs: 103})

	if !waitFor(t, 3*time.Second, func() bool {
		n, tn, _ := rx.counts()
		return n == 3 && tn == 3
	}) {
		n, tn, errs := rx.counts()
		t.Fatalf("events=%d transient=%d errs=%d, want 3/3", n, tn, len(errs))
	}
	events := rx.eventList()
	wantSeqs := []uint64{1, 2, 3}
	wantPhases := []string{StreamPhaseStart, StreamPhaseDelta, StreamPhaseEnd}
	for i, e := range events {
		if e.Stream.Seq != wantSeqs[i] || e.Stream.Phase != wantPhases[i] || e.Stream.ID != streamID {
			t.Fatalf("event %d stream = %+v", i, e.Stream)
		}
	}

	req := lastStreamHistoryRequest(t, p, streamID)
	if req["afterSeq"] != "1" {
		t.Fatalf("replay afterSeq = %v, want \"1\" (right after the contiguous prefix)", req["afterSeq"])
	}
	if req["groupId"] != group || req["senderUserId"] != "user-9" {
		t.Fatalf("stream_history request = %v", req)
	}
	if req["maxRecords"] != float64(StreamHistoryMaxRecords) {
		t.Fatalf("maxRecords = %v, want %d", req["maxRecords"], StreamHistoryMaxRecords)
	}

	// Stream replay never touches the durable inbox or its cursors.
	if store.receivedSeq(group) != 0 || store.appliedSeq(group) != 0 || store.inboxCount(group) != 0 {
		t.Fatalf("durable state was advanced: received=%d applied=%d inbox=%d",
			store.receivedSeq(group), store.appliedSeq(group), store.inboxCount(group))
	}
}

// When the missing range fell out of the replay window, the loss is surfaced
// as a visible NOT_FOUND lifecycle error; the stale buffered end and later
// packets are refused with MESSAGE_CONFLICT, never silently delivered.
func TestStreamReceiveUnrecoverableGapSurfacesError(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	rx := newRxCollector(t, c)

	group := "agv_rp2"
	streamID := "lost-stream"
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": group, "senderUserId": "user-9", "streamId": streamID,
		"status": "truncated", "minSeq": "3", "maxSeq": "3", "updatedAtMs": 1, "expiresAtMs": 2,
		"records": []map[string]any{}, "nextAfterSeq": "1", "more": false,
	}))

	fc := p.lastConn()
	p.pushStreamDelivery(fc, group, "t1", "tc1", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 101})
	p.pushStreamDelivery(fc, group, "t3", "tc3", "user-9", streamData(map[string]any{"a": 3}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseEnd, Seq: 3, SeqString: "3", IssuedAtMs: 103})

	if !waitFor(t, 3*time.Second, func() bool {
		n, _, errs := rx.counts()
		return n == 1 && countCode(errs, CodeNotFound) >= 1
	}) {
		n, _, errs := rx.counts()
		t.Fatalf("events=%d NOT_FOUND=%d, want a visible unrecoverable-loss report", n, countCode(errs, CodeNotFound))
	}

	// The buffered end can never be delivered once the gap is unrecoverable;
	// a later packet is refused visibly instead of silently succeeding.
	p.pushStreamDelivery(fc, group, "t2", "tc2", "user-9", streamData(map[string]any{"a": 2}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseDelta, Seq: 2, SeqString: "2", IssuedAtMs: 102})
	if !waitFor(t, 3*time.Second, func() bool {
		_, _, errs := rx.counts()
		return countCode(errs, CodeMessageConflict) >= 1
	}) {
		t.Fatal("packet after teardown was not reported as MESSAGE_CONFLICT")
	}
	if n, _, _ := rx.counts(); n != 1 {
		t.Fatalf("events=%d, want only the pre-gap seq 1", n)
	}
}

// The same Client keeps its in-memory stream cursors across a reconnect: the
// new connection proactively fetches the missing tail with no further push.
func TestStreamReceiveReconnectCatchupWithoutPush(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	rx := newRxCollector(t, c)

	group := "agv_rp3"
	streamID := "resume-stream"
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": group, "senderUserId": "user-9", "streamId": streamID,
		"status": "active", "minSeq": "1", "maxSeq": "3", "updatedAtMs": 1, "expiresAtMs": 2,
		"records": []map[string]any{
			{"t": "delivery", "groupId": group, "deliveryClass": "transient", "seq": nil, "messageId": "r3", "clientMessageId": "rc3", "senderUserId": "user-9",
				"stream": map[string]any{"id": streamID, "phase": "end", "seq": "3", "issuedAtMs": 103},
				"data":   map[string]any{"type": "test.opaque", "a": 3}},
		},
		"nextAfterSeq": "3", "more": false,
	}))

	fc := p.lastConn()
	p.pushStreamDelivery(fc, group, "r1", "rc1", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 101})
	p.pushStreamDelivery(fc, group, "r2", "rc2", "user-9", streamData(map[string]any{"a": 2}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseDelta, Seq: 2, SeqString: "2", IssuedAtMs: 102})
	if !waitFor(t, 3*time.Second, func() bool {
		n, _, _ := rx.counts()
		return n == 2
	}) {
		t.Fatal("initial delivery did not reach seq 2")
	}

	// Drop the link; no push follows. The reconnect must fetch seq 3 on its own.
	fc.closeNow()
	if !waitFor(t, 5*time.Second, func() bool {
		n, _, _ := rx.counts()
		return n == 3
	}) {
		n, _, errs := rx.counts()
		t.Fatalf("events=%d errs=%d after reconnect, want 3", n, len(errs))
	}
	events := rx.eventList()
	if last := events[len(events)-1]; last.Stream.Seq != 3 || last.Stream.Phase != StreamPhaseEnd {
		t.Fatalf("catchup event = %+v, want seq 3 end", last.Stream)
	}
	if got := p.connCount(); got < 2 {
		t.Fatalf("connections = %d, want a reconnect", got)
	}
	req := lastStreamHistoryRequest(t, p, streamID)
	if req["afterSeq"] != "2" {
		t.Fatalf("catchup afterSeq = %v, want \"2\"", req["afterSeq"])
	}
}

// The out-of-order buffer is bounded: beyond the cap packets are dropped with
// one OVERLOADED report per overflow episode, and a same-seq packet with a
// different phase or content is a MESSAGE_CONFLICT.
func TestStreamReceiveBoundedBufferAndMetadataConflict(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	rx := newRxCollector(t, c)

	group := "agv_rp4"
	streamID := "cap-stream"
	// An empty active window keeps every replay fetch silent and gap-open.
	p.setCallResult(OpStreamHistory, jsonData(map[string]any{
		"groupId": group, "senderUserId": "user-9", "streamId": streamID,
		"status": "active", "minSeq": "1", "maxSeq": "1", "updatedAtMs": 1, "expiresAtMs": 2,
		"records": []map[string]any{}, "nextAfterSeq": "1", "more": false,
	}))

	fc := p.lastConn()
	p.pushStreamDelivery(fc, group, "b1", "bc1", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 101})
	// 同seq改变标识或时间：MESSAGE_CONFLICT。
	p.pushStreamDelivery(fc, group, "b1c", "bc1c", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 104})
	// 同seq同正文也不能改原始messageId和时间。
	p.pushStreamDelivery(fc, group, "b1b", "bc1b", "user-9", streamData(map[string]any{"a": 1}),
		&StreamMeta{ID: streamID, Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 105})
	// seq 2 never arrives; every later packet piles up on the bounded buffer.
	for seq := uint64(3); seq < 3+maxStreamPendingPackets+40; seq++ {
		p.pushStreamDelivery(fc, group, fmt.Sprintf("b%d", seq), fmt.Sprintf("bc%d", seq), "user-9",
			streamData(map[string]any{"a": seq}),
			&StreamMeta{ID: streamID, Phase: StreamPhaseDelta, Seq: seq, SeqString: fmt.Sprintf("%d", seq), IssuedAtMs: 200})
	}

	if !waitFor(t, 5*time.Second, func() bool {
		n, _, errs := rx.counts()
		return n == 1 && countCode(errs, CodeMessageConflict) >= 1 && countCode(errs, CodeOverloaded) >= 1
	}) {
		n, _, errs := rx.counts()
		t.Fatalf("events=%d conflict=%d overloaded=%d", n, countCode(errs, CodeMessageConflict), countCode(errs, CodeOverloaded))
	}
	n, _, errs := rx.counts()
	if n != 1 {
		t.Fatalf("events=%d, want only the contiguous seq 1", n)
	}
	if got := countCode(errs, CodeOverloaded); got != 1 {
		t.Fatalf("OVERLOADED reports = %d, want exactly 1 per overflow episode", got)
	}
	if got := countCode(errs, CodeMessageConflict); got != 2 {
		t.Fatalf("MESSAGE_CONFLICT reports = %d, want 2 (changed metadata and phase)", got)
	}
}

type legacyStreamCapability interface {
	OnStreamEvent(StreamHandler) (func(), error)
	SubscribeStreamEvents(StreamHandler) (func(), error)
}

type legacyGroupSyncCapability interface {
	OnGroupSyncState(func(GroupSyncState)) func()
	SubscribeGroupSyncStates(func(GroupSyncState)) func()
}

var (
	_ legacyStreamCapability    = (*Client)(nil)
	_ legacyGroupSyncCapability = (*Client)(nil)
)

func TestLegacySubscriptionAliasesAndInterfaceAssertion(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())

	sc, ok := any(c).(interface {
		OnStreamEvent(StreamHandler) (func(), error)
	})
	if !ok {
		t.Fatal("Client does not satisfy legacy OnStreamEvent interface")
	}
	gs, ok := any(c).(interface {
		OnGroupSyncState(func(GroupSyncState)) func()
	})
	if !ok {
		t.Fatal("Client does not satisfy legacy OnGroupSyncState interface")
	}

	var mu sync.Mutex
	var got []StreamEvent
	stopStream, err := sc.OnStreamEvent(func(ctx context.Context, e StreamEvent) error {
		mu.Lock()
		got = append(got, e)
		mu.Unlock()
		return nil
	})
	if err != nil {
		t.Fatalf("OnStreamEvent: %v", err)
	}

	// Canonical and legacy aliases share the single stream outlet.
	if _, err := c.SubscribeStreamEvents(func(context.Context, StreamEvent) error { return nil }); err == nil {
		t.Fatal("expected CodeConflict on second stream subscription")
	} else {
		var ae *AGMessageError
		if !errors.As(err, &ae) || ae.Code != CodeConflict {
			t.Fatalf("second subscription error = %v, want CodeConflict", err)
		}
	}

	p.pushStreamDelivery(p.lastConn(), "agv_alias", "m1", "cm1", "user-9",
		streamData(map[string]any{"ok": true}),
		&StreamMeta{ID: "s-alias", Phase: StreamPhaseStart, Seq: 1, SeqString: "1", IssuedAtMs: 100})
	if !waitFor(t, 5*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) == 1 && got[0].Stream.Seq == 1
	}) {
		mu.Lock()
		t.Fatalf("legacy OnStreamEvent did not receive seq 1: %+v", got)
		mu.Unlock()
	}

	stopStream()
	stopStream2, err := c.SubscribeStreamEvents(func(context.Context, StreamEvent) error { return nil })
	if err != nil {
		t.Fatalf("SubscribeStreamEvents after legacy unsubscribe: %v", err)
	}
	stopStream2()

	stopSync := gs.OnGroupSyncState(func(GroupSyncState) {})
	stopSync()
}
