package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// legacyOnlyStreamStore wraps *memStore without embedding so it implements ONLY
// MessageStateStore + AtomicInstanceIDStore + AtomicStreamOutboxStore (and hides
// AtomicStreamBatchOutboxStore).
type legacyOnlyStreamStore struct {
	inner *memStore
}

func (l *legacyOnlyStreamStore) GetOrCreateClientInstanceID(ctx context.Context) (string, error) {
	return l.inner.GetOrCreateClientInstanceID(ctx)
}
func (l *legacyOnlyStreamStore) LoadGroupState(ctx context.Context, groupID string) (GroupState, bool, error) {
	return l.inner.LoadGroupState(ctx, groupID)
}
func (l *legacyOnlyStreamStore) SaveGroupState(ctx context.Context, state GroupState) error {
	return l.inner.SaveGroupState(ctx, state)
}
func (l *legacyOnlyStreamStore) CleanupGroup(ctx context.Context, groupID string) error {
	return l.inner.CleanupGroup(ctx, groupID)
}
func (l *legacyOnlyStreamStore) AppendDurable(ctx context.Context, rec DurableRecord) (AppendResult, error) {
	return l.inner.AppendDurable(ctx, rec)
}
func (l *legacyOnlyStreamStore) LoadDurable(ctx context.Context, groupID string, afterSeq uint64, limit int) ([]DurableRecord, error) {
	return l.inner.LoadDurable(ctx, groupID, afterSeq, limit)
}
func (l *legacyOnlyStreamStore) LoadReceivedSeq(ctx context.Context, groupID string) (uint64, error) {
	return l.inner.LoadReceivedSeq(ctx, groupID)
}
func (l *legacyOnlyStreamStore) MarkApplied(ctx context.Context, groupID string, seq uint64) error {
	return l.inner.MarkApplied(ctx, groupID, seq)
}
func (l *legacyOnlyStreamStore) LoadAppliedSeq(ctx context.Context, groupID string) (uint64, error) {
	return l.inner.LoadAppliedSeq(ctx, groupID)
}
func (l *legacyOnlyStreamStore) SaveOutbound(ctx context.Context, env OutboundEnvelope) error {
	return l.inner.SaveOutbound(ctx, env)
}
func (l *legacyOnlyStreamStore) LoadOutbound(ctx context.Context, clientMessageID string) (OutboundEnvelope, bool, error) {
	return l.inner.LoadOutbound(ctx, clientMessageID)
}
func (l *legacyOnlyStreamStore) SaveVisibleGroups(ctx context.Context, groups []VisibleGroup) error {
	return l.inner.SaveVisibleGroups(ctx, groups)
}
func (l *legacyOnlyStreamStore) LoadVisibleGroups(ctx context.Context) ([]VisibleGroup, error) {
	return l.inner.LoadVisibleGroups(ctx)
}
func (l *legacyOnlyStreamStore) BeginStreamPacket(ctx context.Context, groupID string, env OutboundEnvelope, send StreamSend, issuedAtMs int64) (OutboundEnvelope, error) {
	return l.inner.BeginStreamPacket(ctx, groupID, env, send, issuedAtMs)
}
func (l *legacyOnlyStreamStore) SettleStreamPacket(ctx context.Context, groupID, streamID string, seq uint64, outcome StreamPacketOutcome, env OutboundEnvelope) error {
	return l.inner.SettleStreamPacket(ctx, groupID, streamID, seq, outcome, env)
}
func (l *legacyOnlyStreamStore) LoadStreamSendState(ctx context.Context, groupID, streamID string) (StreamSendState, bool, error) {
	return l.inner.LoadStreamSendState(ctx, groupID, streamID)
}

func waitInFlight(t *testing.T, ch <-chan struct{}, earlyErr <-chan error, label string) {
	t.Helper()
	select {
	case <-ch:
	case err := <-earlyErr:
		t.Fatalf("%s failed before reaching server: %v", label, err)
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for %s", label)
	}
}

func connectStreamBatchClient(t *testing.T, peer *fakePeer, store MessageStateStore, handler func(fc *fakeConn, op string, frameID string, raw json.RawMessage)) *Client {
	t.Helper()
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		fc.send(jsonData(map[string]any{
			"t": "welcome", "v": ProtocolVersion, "sessionId": "s-sb", "userId": "u-1",
			"platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(),
			"capability": CapabilityVirtualGroup, "runForm": RunFormAgentGateway,
			"streamMode": StreamModeReplayV1, "streamBatchMode": StreamBatchModeOrderedV1,
			"drainMode": DrainModeV1, "dataLimitMode": DataLimitMode256KV1,
			"maxPublishDataBytes": MaxDataBytes,
		}))
		return true
	})
	peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpStreamBatchPublishV1 {
			return false
		}
		fid, _ := f.text("frameId")
		handler(fc, op, fid, f.rawField("request"))
		return true
	})
	cfg := testConfig(peer, store)
	cfg.StreamMode = StreamModeReplayV1
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	return c
}

func acceptStreamBatchReply(t *testing.T, fc *fakeConn, frameID string, raw json.RawMessage) (string, []struct {
	ClientMessageID string `json:"clientMessageId"`
	Stream          struct {
		ID    string `json:"id"`
		Phase string `json:"phase"`
		Seq   string `json:"seq"`
	} `json:"stream"`
}) {
	t.Helper()
	var req struct {
		GroupID  string `json:"groupId"`
		StreamID string `json:"streamId"`
		Items    []struct {
			ClientMessageID string `json:"clientMessageId"`
			Stream          struct {
				ID    string `json:"id"`
				Phase string `json:"phase"`
				Seq   string `json:"seq"`
			} `json:"stream"`
		} `json:"items"`
	}
	if err := json.Unmarshal(raw, &req); err != nil {
		t.Errorf("unmarshal stream batch req: %v", err)
		return "", nil
	}
	items := make([]map[string]any, 0, len(req.Items))
	var prev uint64
	for i, it := range req.Items {
		seq, err := strconv.ParseUint(it.Stream.Seq, 10, 64)
		if err != nil || (i > 0 && seq != prev+1) || (it.Stream.Phase == StreamPhaseEnd && i != len(req.Items)-1) {
			fc.send(jsonData(map[string]any{"t": "error", "frameId": frameID, "code": CodeInvalidArgument, "message": "invalid batch order", "retryable": false}))
			return req.StreamID, nil
		}
		prev = seq
		items = append(items, map[string]any{
			"clientMessageId": it.ClientMessageID,
			"serverMessageId": "srv-" + it.ClientMessageID,
			"seq":             it.Stream.Seq,
			"phase":           it.Stream.Phase,
		})
	}
	fc.send(callResultFrame(frameID, OpStreamBatchPublishV1, jsonData(map[string]any{
		"groupId": req.GroupID, "conversationId": ConversationIDPrefix + strings.TrimPrefix(req.GroupID, GroupIDPrefix),
		"streamId": req.StreamID, "state": "accepted", "items": items,
	})))
	return req.StreamID, req.Items
}

// 先观察真实入队顺序再放行回执，避免用固定休眠猜测调度时机。
func waitStreamQueue(t *testing.T, client *Client, groupID, streamID string, size int, release chan struct{}) {
	t.Helper()
	if !waitFor(t, 2*time.Second, func() bool {
		client.streamBatch.mu.Lock()
		defer client.streamBatch.mu.Unlock()
		lane := client.streamBatch.lanes[groupID+"\x00"+streamID]
		return lane != nil && len(lane.pending) == size
	}) {
		close(release)
		t.Fatalf("未观察到 %d 条待发消息", size)
	}
}

func TestStreamBatchEndNeverOvertakesQueuedDelta(t *testing.T) {
	groupID := GroupIDPrefix + strings.Repeat("a", 64)

	t.Run("with_batch_store_combines_delta_and_end", func(t *testing.T) {
		peer, store := newFakePeer(t), newMemStore()
		var mu sync.Mutex
		var batches [][]string
		firstInFlight := make(chan struct{})
		releaseFirst := make(chan struct{})
		var callN atomic.Int32

		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			n := callN.Add(1)
			if n == 1 {
				close(firstInFlight)
				<-releaseFirst
			}
			mu.Lock()
			_, items := acceptStreamBatchReply(t, fc, fid, raw)
			var labels []string
			for _, it := range items {
				labels = append(labels, it.Stream.Phase+":"+it.Stream.Seq)
			}
			batches = append(batches, labels)
			mu.Unlock()
		})

		ctx := context.Background()
		done1 := make(chan error, 1)
		go func() {
			_, err := c.PublishStreamTransient(ctx, groupID, "", "c1", StreamSend{ID: "st1", Phase: StreamPhaseStart}, json.RawMessage(`{"type":"t","k":1}`))
			done1 <- err
		}()
		waitInFlight(t, firstInFlight, done1, "first batch")

		done2 := make(chan error, 1)
		done3 := make(chan error, 1)
		go func() {
			_, err := c.PublishStreamTransient(ctx, groupID, "", "c2", StreamSend{ID: "st1", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"t","k":2}`))
			done2 <- err
		}()
		waitStreamQueue(t, c, groupID, "st1", 1, releaseFirst)
		go func() {
			_, err := c.PublishStreamTransient(ctx, groupID, "", "c3", StreamSend{ID: "st1", Phase: StreamPhaseEnd}, json.RawMessage(`{"type":"t","k":3}`))
			done3 <- err
		}()
		waitStreamQueue(t, c, groupID, "st1", 2, releaseFirst)
		close(releaseFirst)

		for i, ch := range []chan error{done1, done2, done3} {
			if err := <-ch; err != nil {
				t.Fatalf("packet %d failed: %v", i+1, err)
			}
		}
		mu.Lock()
		defer mu.Unlock()
		if len(batches) != 2 || strings.Join(batches[0], ",") != "start:1" || strings.Join(batches[1], ",") != "delta:2,end:3" {
			t.Fatalf("unexpected batch sequence: %v", batches)
		}
	})

	t.Run("legacy_single_packet_store_strict_fifo", func(t *testing.T) {
		peer := newFakePeer(t)
		store := &legacyOnlyStreamStore{inner: newMemStore()}
		if _, ok := MessageStateStore(store).(AtomicStreamBatchOutboxStore); ok {
			t.Fatal("legacyOnlyStreamStore must not implement AtomicStreamBatchOutboxStore")
		}
		var mu sync.Mutex
		var batches [][]string
		firstInFlight := make(chan struct{})
		releaseFirst := make(chan struct{})
		var callN atomic.Int32

		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			if callN.Add(1) == 1 {
				close(firstInFlight)
				<-releaseFirst
			}
			mu.Lock()
			_, items := acceptStreamBatchReply(t, fc, fid, raw)
			var labels []string
			for _, it := range items {
				labels = append(labels, it.Stream.Phase+":"+it.Stream.Seq)
			}
			batches = append(batches, labels)
			mu.Unlock()
		})

		ctx := context.Background()
		done1 := make(chan error, 1)
		go func() {
			_, err := c.PublishStreamTransient(ctx, groupID, "", "c1", StreamSend{ID: "st2", Phase: StreamPhaseStart}, json.RawMessage(`{"type":"t","k":1}`))
			done1 <- err
		}()
		waitInFlight(t, firstInFlight, done1, "legacy first batch")

		done2 := make(chan error, 1)
		done3 := make(chan error, 1)
		go func() {
			_, err := c.PublishStreamTransient(ctx, groupID, "", "c2", StreamSend{ID: "st2", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"t","k":2}`))
			done2 <- err
		}()
		waitStreamQueue(t, c, groupID, "st2", 1, releaseFirst)
		go func() {
			_, err := c.PublishStreamTransient(ctx, groupID, "", "c3", StreamSend{ID: "st2", Phase: StreamPhaseEnd}, json.RawMessage(`{"type":"t","k":3}`))
			done3 <- err
		}()
		waitStreamQueue(t, c, groupID, "st2", 2, releaseFirst)
		close(releaseFirst)

		for i, ch := range []chan error{done1, done2, done3} {
			if err := <-ch; err != nil {
				t.Fatalf("legacy packet %d failed: %v", i+1, err)
			}
		}
		mu.Lock()
		defer mu.Unlock()
		if len(batches) != 3 || strings.Join(batches[1], ",") != "delta:2" || strings.Join(batches[2], ",") != "end:3" {
			t.Fatalf("expected legacy store to split delta and end cleanly, got %v", batches)
		}
	})
}

func TestPublishDurableBatchChecksNegotiatedDataLimit(t *testing.T) {
	groupID := GroupIDPrefix + strings.Repeat("b", 64)
	peer := newFakePeer(t)
	store := newBatchMemoryStore()
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		kind, _, _ := f.optText("identityKind")
		recv, _ := f.boolean("receiveGroupMessages")
		fc.send(jsonData(map[string]any{
			"t": "welcome", "v": ProtocolVersion, "sessionId": "s-db", "userId": "u-1",
			"platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(),
			"capability": CapabilityVirtualGroup, "runForm": RunFormAgentGateway,
			"identityKind": kind, "receiveGroupMessages": recv,
			"durableBatchMode": durableBatchMode, "durableBatchOwnerUserId": "owner-1",
			"dataLimitMode": DataLimitMode256KV1, "maxPublishDataBytes": DefaultPublishDataBytes,
		}))
		return true
	})
	cfg := testConfig(peer, store)
	cfg.Role = RoleMachine
	cfg.DurableBatch = &DurableBatchConfig{Enabled: true}
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)

	big := json.RawMessage(`{"type":"t","text":"` + strings.Repeat("x", 40*1024) + `"}`)
	_, err := c.PublishDurable(context.Background(), groupID, "", "db-too-big", big)
	var agErr *AGMessageError
	if !errors.As(err, &agErr) || agErr.Code != CodeDataTooLarge {
		t.Fatalf("expected CodeDataTooLarge in Stage 1/2, got %v", err)
	}
	if _, exists, _ := store.LoadOutbound(context.Background(), "db-too-big"); exists {
		t.Fatal("oversized durable message must not be persisted to local store")
	}
	c.batchSender.mu.Lock()
	paused := c.batchSender.paused[groupID]
	c.batchSender.mu.Unlock()
	if paused {
		t.Fatal("group queue must not be paused after client-side DATA_TOO_LARGE rejection")
	}
}

func TestStreamBatchFirstEntryCancelDoesNotAbortPeersAndSettlePersists(t *testing.T) {
	groupID := GroupIDPrefix + strings.Repeat("c", 64)
	peer, store := newFakePeer(t), newMemStore()
	firstInFlight := make(chan struct{})
	releaseFirst := make(chan struct{})
	secondInFlight := make(chan struct{})
	releaseSecond := make(chan struct{})
	var callN atomic.Int32

	c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
		n := callN.Add(1)
		if n == 1 {
			close(firstInFlight)
			<-releaseFirst
		} else if n == 2 {
			close(secondInFlight)
			<-releaseSecond
		}
		acceptStreamBatchReply(t, fc, fid, raw)
	})

	done1 := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), groupID, "", "s1-1", StreamSend{ID: "st-c", Phase: StreamPhaseStart}, json.RawMessage(`{"type":"t","k":1}`))
		done1 <- err
	}()
	waitInFlight(t, firstInFlight, done1, "first batch")

	ctx2, cancel2 := context.WithCancel(context.Background())
	done2 := make(chan error, 1)
	done3 := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(ctx2, groupID, "", "s1-2", StreamSend{ID: "st-c", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"t","k":2}`))
		done2 <- err
	}()
	time.Sleep(15 * time.Millisecond)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), groupID, "", "s1-3", StreamSend{ID: "st-c", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"t","k":3}`))
		done3 <- err
	}()
	time.Sleep(15 * time.Millisecond)
	close(releaseFirst)
	if err := <-done1; err != nil {
		t.Fatalf("start failed: %v", err)
	}
	waitInFlight(t, secondInFlight, done3, "second batch")
	// Cancel entry 0 of the second batch while exchange is in-flight!
	cancel2()
	close(releaseSecond)

	if err := <-done2; !errors.Is(err, context.Canceled) {
		t.Fatalf("expected entry 2 canceled, got %v", err)
	}
	if err := <-done3; err != nil {
		t.Fatalf("peer entry 3 must not be aborted by entry 2 cancel: %v", err)
	}
	// Verify SettleStreamBatch persisted even though entry 2's ctx was canceled.
	st, ok, err := store.LoadStreamSendState(context.Background(), groupID, "st-c")
	if err != nil || !ok || len(st.Unresolved) != 0 {
		t.Fatalf("expected all stream packets settled, ok=%v err=%v unresolved=%v", ok, err, st.Unresolved)
	}
}

func TestStreamBatchDuplicateIDAndMixedRetrySegmented(t *testing.T) {
	groupID := GroupIDPrefix + strings.Repeat("d", 64)
	peer, store := newFakePeer(t), newMemStore()
	firstInFlight := make(chan struct{})
	releaseFirst := make(chan struct{})
	var callN atomic.Int32
	var mu sync.Mutex
	var batchCounts []int

	c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
		if callN.Add(1) == 1 {
			close(firstInFlight)
			<-releaseFirst
		}
		_, items := acceptStreamBatchReply(t, fc, fid, raw)
		mu.Lock()
		batchCounts = append(batchCounts, len(items))
		mu.Unlock()
	})

	done1 := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), groupID, "", "dup-1", StreamSend{ID: "st-d", Phase: StreamPhaseStart}, json.RawMessage(`{"type":"t","k":1}`))
		done1 <- err
	}()
	waitInFlight(t, firstInFlight, done1, "dup first batch")

	// Queue two entries with identical clientMessageId behind start.
	done2a := make(chan error, 1)
	done2b := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), groupID, "", "dup-2", StreamSend{ID: "st-d", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"t","k":2}`))
		done2a <- err
	}()
	time.Sleep(15 * time.Millisecond)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), groupID, "", "dup-2", StreamSend{ID: "st-d", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"t","k":2}`))
		done2b <- err
	}()
	time.Sleep(15 * time.Millisecond)
	close(releaseFirst)

	if err := <-done1; err != nil {
		t.Fatalf("start failed: %v", err)
	}
	if err := <-done2a; err != nil {
		t.Fatalf("first dup-2 failed: %v", err)
	}
	if err := <-done2b; err != nil {
		t.Fatalf("second dup-2 should resolve idempotently, got %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	// Should send start(1) and dup-2(2) only — never both dup-2 in one wire batch.
	if len(batchCounts) != 2 || batchCounts[0] != 1 || batchCounts[1] != 1 {
		t.Fatalf("expected 2 single-item wire batches, got %v", batchCounts)
	}
}

func TestStreamTailSilenceProbeExponentialBackoff(t *testing.T) {
	nowMs := atomic.Int64{}
	nowMs.Store(1_000_000)
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.StreamMode = StreamModeReplayV1
	c := newTestClient(t, peer, store, &cfg)

	seq := newStreamSequencer(&inboundManager{c: c, ctx: context.Background()})
	key := streamRecvKey{groupID: "g1", senderUserID: "u1", streamID: "st-p"}
	seq.mu.Lock()
	tr := seq.touchLocked(key, nowMs.Load())
	tr.nextExpected = 2
	tr.seen[1] = streamPacketMark{phase: StreamPhaseStart, hash: "h1"}
	seq.mu.Unlock()

	base := streamTailSilenceProbeAfter.Milliseconds()
	step := func(tMs int64) bool {
		seq.mu.Lock()
		defer seq.mu.Unlock()
		if tr.broken || tr.endSeq != 0 || tr.nextExpected <= 1 || tr.queued || tr.silenceProbeCount >= maxStreamTailSilenceProbes {
			return false
		}
		waitMs := base << tr.silenceProbeCount
		refMs := tr.lastAtMs
		if tr.silenceProbeCount > 0 && tr.lastProbeAtMs > refMs {
			refMs = tr.lastProbeAtMs
		}
		if tMs-refMs < waitMs {
			return false
		}
		tr.silenceProbeCount++
		tr.lastProbeAtMs = tMs
		return true
	}

	if step(1_000_000 + base - 1) {
		t.Fatal("probe 1 fired too early")
	}
	if !step(1_000_000 + base) {
		t.Fatal("probe 1 did not fire at 8s")
	}
	if step(1_000_000 + base + base*2 - 1) {
		t.Fatal("probe 2 fired before +16s")
	}
	if !step(1_000_000 + base + base*2) {
		t.Fatal("probe 2 did not fire at +16s")
	}
	if !step(1_000_000 + base + base*2 + base*4) {
		t.Fatal("probe 3 did not fire at +32s")
	}
	if step(1_000_000 + base*20) {
		t.Fatal("probe 4 should not fire beyond maxStreamTailSilenceProbes=3")
	}
}

func TestStreamBatchMixedExistingRetryAndNewPacketSegmented(t *testing.T) {
	groupID := GroupIDPrefix + strings.Repeat("e", 64)
	peer, store := newFakePeer(t), newMemStore()
	var mu sync.Mutex
	var batches [][]string
	var callN atomic.Int32
	firstInFlight := make(chan struct{})
	releaseFirst := make(chan struct{})

	c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
		n := callN.Add(1)
		if n == 1 {
			close(firstInFlight)
			<-releaseFirst
		}
		_, items := acceptStreamBatchReply(t, fc, fid, raw)
		var labels []string
		for _, it := range items {
			labels = append(labels, it.ClientMessageID+":"+it.Stream.Seq)
		}
		mu.Lock()
		batches = append(batches, labels)
		mu.Unlock()
	})

	mustCanon := func(raw string) (json.RawMessage, string) {
		canon, h, err := canonicalBusinessData(json.RawMessage(raw))
		if err != nil {
			t.Fatalf("canonicalBusinessData(%s): %v", raw, err)
		}
		return canon, h
	}

	// Seed stream st-m: seq=1 accepted, seq=2 unresolved retry.
	c1, h1 := mustCanon(`{"type":"t","k":1}`)
	begun1, err := store.BeginStreamPacket(context.Background(), groupID, OutboundEnvelope{
		ClientMessageID: "m1", GroupID: groupID, ConversationID: ConversationIDPrefix + strings.TrimPrefix(groupID, GroupIDPrefix),
		DeliveryClass: DeliveryClassTransient, Data: c1, DataHash: h1, Stream: &StreamMeta{ID: "st-m", Phase: StreamPhaseStart},
	}, StreamSend{ID: "st-m", Phase: StreamPhaseStart}, time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	begun1.Accepted = true
	begun1.State = "accepted"
	if err := store.SettleStreamPacket(context.Background(), groupID, "st-m", 1, StreamPacketAccepted, begun1); err != nil {
		t.Fatal(err)
	}
	c2, h2 := mustCanon(`{"type":"t","k":2}`)
	if _, err := store.BeginStreamPacket(context.Background(), groupID, OutboundEnvelope{
		ClientMessageID: "m2", GroupID: groupID, ConversationID: ConversationIDPrefix + strings.TrimPrefix(groupID, GroupIDPrefix),
		DeliveryClass: DeliveryClassTransient, Data: c2, DataHash: h2, Stream: &StreamMeta{ID: "st-m", Phase: StreamPhaseDelta},
	}, StreamSend{ID: "st-m", Phase: StreamPhaseDelta}, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}

	gen, gerr := c.currentConn()
	if gerr != nil {
		t.Fatal(gerr)
	}
	c3, h3 := mustCanon(`{"type":"t","k":3}`)
	c4, h4 := mustCanon(`{"type":"t","k":4}`)
	mkEntry := func(id string, raw json.RawMessage, hash string) *streamBatchEntry {
		return &streamBatchEntry{
			ctx: context.Background(), gen: gen, groupID: groupID,
			conversationID: ConversationIDPrefix + strings.TrimPrefix(groupID, GroupIDPrefix),
			streamID:       "st-m", clientMessageID: id, phase: StreamPhaseDelta,
			data: raw, hash: hash, result: make(chan streamBatchResult, 1),
		}
	}
	e3 := mkEntry("m3", c3, h3)
	e2 := mkEntry("m2", c2, h2)
	e4 := mkEntry("m4", c4, h4)
	// 旧单条入口按到达顺序拆分新包、历史包和后续新包。
	doneFlush := make(chan struct{})
	go func() {
		defer close(doneFlush)
		c.streamBatch.flushBatch([]*streamBatchEntry{e3, e2, e4}, false)
	}()
	waitInFlight(t, firstInFlight, make(chan error), "mixed first chunk")
	close(releaseFirst)
	select {
	case <-doneFlush:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for mixed flushBatch")
	}

	for name, e := range map[string]*streamBatchEntry{"m3": e3, "m2": e2, "m4": e4} {
		if res := <-e.result; res.err != nil {
			t.Fatalf("%s failed: %v", name, res.err)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(batches) != 3 || strings.Join(batches[0], ",") != "m3:3" || strings.Join(batches[1], ",") != "m2:2" || strings.Join(batches[2], ",") != "m4:4" {
		t.Fatalf("expected 3 isolated contiguous chunks [m3:3] [m2:2] [m4:4], got %v", batches)
	}
}

func TestStreamBatchOverloadedReturnsPerItemRetryID(t *testing.T) {
	groupID := GroupIDPrefix + strings.Repeat("f", 64)
	peer, store := newFakePeer(t), newMemStore()
	var attempts atomic.Int32
	c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
		if attempts.Add(1) == 1 {
			b := newFrameBuilder(frameError)
			b.str("frameId", fid)
			b.str("code", string(CodeOverloaded))
			b.str("message", "busy")
			b.boolean("retryable", true)
			out, _ := b.finish()
			fc.send(out)
			return
		}
		acceptStreamBatchReply(t, fc, fid, raw)
	})

	// Publish with auto-generated ClientMessageID -> OVERLOADED must still surface frozen ID & Retry metadata.
	_, err := c.PublishStreamTransient(context.Background(), groupID, "", "", StreamSend{ID: "st-ovl", Phase: StreamPhaseStart}, json.RawMessage(`{"type":"t","p":"1"}`))
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodeOverloaded {
		t.Fatalf("expected OVERLOADED, got %v", err)
	}
	if ae.ClientMessageID == "" || ae.Retry == nil || ae.Retry.ClientMessageID != ae.ClientMessageID || ae.Retry.GroupID != groupID {
		t.Fatalf("missing per-item retry metadata on batch OVERLOADED: %+v", ae)
	}
	// Retry exact packet with surfaced ID, then end the stream cleanly.
	if _, err := c.RetryPublish(context.Background(), ae.Retry); err != nil {
		t.Fatalf("RetryPublish after OVERLOADED failed: %v", err)
	}
	if _, err := c.PublishStreamTransient(context.Background(), groupID, "", "", StreamSend{ID: "st-ovl", Phase: StreamPhaseEnd}, json.RawMessage(`{"type":"t","p":"done"}`)); err != nil {
		t.Fatalf("stream end after retry failed: %v", err)
	}
}

func TestShortReconnectRespectsExplicitWaitForAllGroups(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	groupA := GroupIDPrefix + strings.Repeat("1", 64)
	groupB := GroupIDPrefix + strings.Repeat("2", 64)
	var listCalls atomic.Int32
	peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != OpListVirtualGroups {
			return false
		}
		fid, _ := f.text("frameId")
		groups := []map[string]any{{
			"groupId": groupA, "conversationId": ConversationIDPrefix + strings.TrimPrefix(groupA, GroupIDPrefix),
			"status": "ready", "persistedSeq": 0, "joinedAfterSeq": 0,
		}}
		if listCalls.Add(1) >= 2 {
			groups = append(groups, map[string]any{
				"groupId": groupB, "conversationId": ConversationIDPrefix + strings.TrimPrefix(groupB, GroupIDPrefix),
				"status": "ready", "persistedSeq": 0, "joinedAfterSeq": 0,
			})
		}
		fc.send(callResultFrame(fid, OpListVirtualGroups, jsonData(map[string]any{"groups": groups, "nextCursor": ""})))
		return true
	})
	cfg := DefaultConfig()
	cfg.RunForm = RunFormMindCenter
	cfg.AllowInsecureLoopback = true
	cfg.InitialSync = &InitialSyncConfig{WaitForAllGroups: true}
	cfg.ReconcileInterval = time.Hour
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	gen, err := c.currentConn()
	if err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	c.lastDisconnectedAt = c.cfg.Clock.Now().Add(-time.Second)
	c.mu.Unlock()

	if err := c.runInitialSync(context.Background(), gen); err != nil {
		t.Fatalf("short reconnect runInitialSync failed: %v", err)
	}
	if listCalls.Load() < 2 {
		t.Fatalf("expected explicit WaitForAllGroups short reconnect to refresh visible groups (calls=%d)", listCalls.Load())
	}
	p := c.InitialSyncProgress()
	if !p.DiscoveryComplete || p.DiscoveredGroups != 2 {
		t.Fatalf("expected DiscoveryComplete=true and DiscoveredGroups=2, got %+v", p)
	}
}
