package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func durableBatchGroupID(tag byte) string {
	return GroupIDPrefix + strings.Repeat(string(tag), 64)
}

func makeDurableItems(prefix string, n int) []DurablePublishItem {
	items := make([]DurablePublishItem, n)
	for i := 0; i < n; i++ {
		items[i] = DurablePublishItem{
			ClientMessageID: fmt.Sprintf("%s-%03d", prefix, i),
			Data:            json.RawMessage(fmt.Sprintf(`{"type":"msg","seq":%d}`, i)),
		}
	}
	return items
}

func makeStreamItems(prefix string, deltas int, withEnd bool) []StreamPublishItem {
	items := make([]StreamPublishItem, 0, deltas+2)
	items = append(items, StreamPublishItem{
		ClientMessageID: fmt.Sprintf("%s-start", prefix),
		Phase:           StreamPhaseStart,
		Data:            json.RawMessage(`{"type":"s","k":0}`),
	})
	for i := 1; i <= deltas; i++ {
		items = append(items, StreamPublishItem{
			ClientMessageID: fmt.Sprintf("%s-d-%03d", prefix, i),
			Phase:           StreamPhaseDelta,
			Data:            json.RawMessage(fmt.Sprintf(`{"type":"s","k":%d}`, i)),
		})
	}
	if withEnd {
		items = append(items, StreamPublishItem{
			ClientMessageID: fmt.Sprintf("%s-end", prefix),
			Phase:           StreamPhaseEnd,
			Data:            json.RawMessage(fmt.Sprintf(`{"type":"s","k":%d}`, deltas+1)),
		})
	}
	return items
}

func newConfiguredBatchClient(t *testing.T, bp *batchPeer, store MessageStateStore, cfgMod func(*Config)) *Client {
	t.Helper()
	cfg := testConfig(bp.peer, store)
	cfg.Role = RoleMachine
	cfg.ReceiveMode = ReceivePublishOnly
	cfg.DurableBatch = &DurableBatchConfig{Enabled: true, MaxDelay: 5 * time.Millisecond}
	if cfgMod != nil {
		cfgMod(&cfg)
	}
	c := newTestClient(t, bp.peer, store, &cfg)
	connectClientCtx(t, c)
	return c
}

func TestPublishDurableBatchCoalesces10SmallMessagesInOneRequest(t *testing.T) {
	group := durableBatchGroupID('1')
	bp := newBatchPeer(t)
	store := newBatchMemoryStore()
	c := newConfiguredBatchClient(t, bp, store, nil)

	items := makeDurableItems("db10", 10)
	res, err := c.PublishDurableBatch(context.Background(), group, "", items)
	if err != nil {
		t.Fatalf("PublishDurableBatch failed: %v", err)
	}
	if res.ConfirmedPrefix != 10 || len(res.Items) != 10 {
		t.Fatalf("expected ConfirmedPrefix=10 len=10, got prefix=%d len=%d", res.ConfirmedPrefix, len(res.Items))
	}
	bp.mu.Lock()
	defer bp.mu.Unlock()
	if len(bp.requests) != 1 || len(bp.requests[0].Items) != 10 {
		t.Fatalf("expected exactly 1 network request with 10 items, got %d requests", len(bp.requests))
	}
	for i, it := range res.Items {
		if it.ClientMessageID != items[i].ClientMessageID || it.Err != nil || it.Receipt.State != PublishStateAccepted {
			t.Fatalf("unexpected item[%d]: %+v", i, it)
		}
		if bp.requests[0].Items[i].ClientMessageID != items[i].ClientMessageID {
			t.Fatalf("order mismatch at %d: wire=%s want=%s", i, bp.requests[0].Items[i].ClientMessageID, items[i].ClientMessageID)
		}
	}
}

func TestPublishDurableBatchSplits32_33_AndByByteLimit(t *testing.T) {
	t.Run("exact_32_single_request", func(t *testing.T) {
		group := durableBatchGroupID('2')
		bp := newBatchPeer(t)
		store := newBatchMemoryStore()
		c := newConfiguredBatchClient(t, bp, store, nil)

		res, err := c.PublishDurableBatch(context.Background(), group, "", makeDurableItems("d32", 32))
		if err != nil || res.ConfirmedPrefix != 32 {
			t.Fatalf("expected 32 confirmed nil err, got prefix=%d err=%v", res.ConfirmedPrefix, err)
		}
		bp.mu.Lock()
		defer bp.mu.Unlock()
		if len(bp.requests) != 1 || len(bp.requests[0].Items) != 32 {
			t.Fatalf("expected 1x32 request, got %d requests", len(bp.requests))
		}
	})

	t.Run("33_splits_32_and_1", func(t *testing.T) {
		group := durableBatchGroupID('3')
		bp := newBatchPeer(t)
		store := newBatchMemoryStore()
		c := newConfiguredBatchClient(t, bp, store, nil)

		items := makeDurableItems("d33", 33)
		res, err := c.PublishDurableBatch(context.Background(), group, "", items)
		if err != nil || res.ConfirmedPrefix != 33 {
			t.Fatalf("expected 33 confirmed nil err, got prefix=%d err=%v", res.ConfirmedPrefix, err)
		}
		bp.mu.Lock()
		defer bp.mu.Unlock()
		if len(bp.requests) != 2 || len(bp.requests[0].Items) != 32 || len(bp.requests[1].Items) != 1 {
			t.Fatalf("expected 32+1 split, got %d requests", len(bp.requests))
		}
		var got []string
		for _, req := range bp.requests {
			for _, it := range req.Items {
				got = append(got, it.ClientMessageID)
			}
		}
		for i, it := range items {
			if got[i] != it.ClientMessageID {
				t.Fatalf("order mismatch at %d: got %s want %s", i, got[i], it.ClientMessageID)
			}
		}
	})

	t.Run("byte_budget_splits_cleanly", func(t *testing.T) {
		group := durableBatchGroupID('4')
		bp := newBatchPeer(t)
		origHello := bp.peer.hooks[frameHello]
		bp.peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
			fc.ws.SetReadLimit(MaxFrameBytes)
			return origHello(fc, f)
		})
		store := newBatchMemoryStore()
		c := newConfiguredBatchClient(t, bp, store, func(cfg *Config) {
			cfg.DurableBatch = &DurableBatchConfig{Enabled: true, MaxBytes: 64 * 1024}
		})

		big := json.RawMessage(`{"type":"big","body":"` + strings.Repeat("a", 28*1024) + `"}`)
		items := []DurablePublishItem{
			{ClientMessageID: "bb-1", Data: big},
			{ClientMessageID: "bb-2", Data: big},
			{ClientMessageID: "bb-3", Data: big},
		}
		res, err := c.PublishDurableBatch(context.Background(), group, "", items)
		if err != nil || res.ConfirmedPrefix != 3 {
			t.Fatalf("expected 3 confirmed nil err, got prefix=%d err=%v cause=%v reqs=%d", res.ConfirmedPrefix, err, errors.Unwrap(err), len(bp.requests))
		}
		bp.mu.Lock()
		defer bp.mu.Unlock()
		if len(bp.requests) < 2 {
			t.Fatalf("expected byte-budget split into >=2 requests, got %d", len(bp.requests))
		}
	})
}

func TestPublishDurableBatchPartialSuccessAndRetryRecovery(t *testing.T) {
	group := durableBatchGroupID('5')
	bp := newBatchPeer(t)
	store := newBatchMemoryStore()
	bp.peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != durableBatchOperation {
			return false
		}
		fid, _ := f.text("frameId")
		var req batchRequest
		if err := json.Unmarshal(f.rawField("request"), &req); err != nil {
			return true
		}
		bp.mu.Lock()
		bp.requests = append(bp.requests, req)
		drop := bp.drop
		if drop > 0 {
			bp.drop--
		}
		bp.mu.Unlock()
		if len(req.Items) == 18 && drop > 0 {
			// 模拟第二批连续超时，重试耗尽后暂停该群。
			fc.send(jsonData(map[string]any{"t": "error", "frameId": fid, "code": CodePersistenceUnknown, "message": "timeout", "retryable": true}))
			return true
		}
		items := make([]map[string]string, len(req.Items))
		for i, it := range req.Items {
			items[i] = map[string]string{"clientMessageId": it.ClientMessageID, "serverMessageId": "srv-" + it.ClientMessageID}
		}
		fc.send(callResultFrame(fid, durableBatchOperation, jsonData(map[string]any{
			"version": 1, "batchId": req.BatchID, "groupId": req.GroupID, "batchHash": req.BatchHash, "state": "accepted", "items": items,
		})))
		return true
	})

	bp.mu.Lock()
	bp.drop = 10
	bp.mu.Unlock()

	c := newConfiguredBatchClient(t, bp, store, func(cfg *Config) {
		cfg.AcceptTimeout = 500 * time.Millisecond
	})
	items := makeDurableItems("part", 50)
	res, err := c.PublishDurableBatch(context.Background(), group, "", items)
	if err == nil {
		t.Fatal("expected error when second batch times out")
	}
	if !isCode(err, CodePersistenceUnknown) {
		t.Fatalf("expected CodePersistenceUnknown, got %v", err)
	}
	if res.ConfirmedPrefix != 32 {
		t.Fatalf("expected ConfirmedPrefix=32, got %d", res.ConfirmedPrefix)
	}
	for i := 0; i < 32; i++ {
		if res.Items[i].Err != nil || res.Items[i].Receipt.State != PublishStateAccepted {
			t.Fatalf("expected item[%d] accepted, got %+v", i, res.Items[i])
		}
	}
	for i := 32; i < 50; i++ {
		if !isCode(res.Items[i].Err, CodePersistenceUnknown) {
			t.Fatalf("expected item[%d] PERSISTENCE_UNKNOWN, got %+v", i, res.Items[i])
		}
		var agErr *AGMessageError
		if !errors.As(res.Items[i].Err, &agErr) || agErr.Retry == nil || agErr.Retry.ClientMessageID != items[i].ClientMessageID {
			t.Fatalf("item[%d] missing retry handle: %v", i, res.Items[i].Err)
		}
	}

	// 通过公开重试句柄恢复暂停的群，再重提整批验证幂等。
	bp.mu.Lock()
	bp.drop = 0
	bp.mu.Unlock()
	var pending *AGMessageError
	if !errors.As(res.Items[32].Err, &pending) || pending.Retry == nil {
		t.Fatal("缺少第一个未确认项的重试句柄")
	}
	// 数据摘要相同但群或投递类型不符的句柄，不能解开原群的暂停。
	for _, field := range []string{"group", "conversation", "class"} {
		mismatched := *pending.Retry
		switch field {
		case "group":
			mismatched.GroupID = durableBatchGroupID('a')
		case "conversation":
			mismatched.ConversationID = ConversationIDPrefix + strings.Repeat("a", 64)
		case "class":
			mismatched.DeliveryClass = DeliveryClassTransient
		}
		if _, err := c.RetryPublish(context.Background(), &mismatched); !isCode(err, CodeMessageConflict) {
			t.Fatalf("重试句柄的 %s 不匹配却未被拒绝，错误 %v", field, err)
		}
	}
	receipt, retryErr := c.RetryPublish(context.Background(), pending.Retry)
	if retryErr != nil || receipt.ClientMessageID != items[32].ClientMessageID || receipt.State != PublishStateAccepted {
		t.Fatalf("未恢复原批次，回执为 %+v，错误为 %v", receipt, retryErr)
	}

	res2, err2 := c.PublishDurableBatch(context.Background(), group, "", items)
	if err2 != nil || res2.ConfirmedPrefix != 50 {
		t.Fatalf("expected full idempotent recovery (prefix=50), got prefix=%d err=%v", res2.ConfirmedPrefix, err2)
	}
	for i := 0; i < 50; i++ {
		if res2.Items[i].Err != nil || res2.Items[i].Receipt.State != PublishStateAccepted {
			t.Fatalf("recovered item[%d] unexpected: %+v", i, res2.Items[i])
		}
	}
}

func TestPublishDurableBatchCancelAtomicallyRemovesUnsealedSuffix(t *testing.T) {
	group := durableBatchGroupID('6')
	bp := newBatchPeer(t)
	store := newBatchMemoryStore()
	firstArrived := make(chan struct{}, 1)
	releaseFirst := make(chan struct{})
	var reqCount atomic.Int32

	bp.peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != durableBatchOperation {
			return false
		}
		fid, _ := f.text("frameId")
		var req batchRequest
		if err := json.Unmarshal(f.rawField("request"), &req); err != nil {
			return true
		}
		if reqCount.Add(1) == 1 {
			firstArrived <- struct{}{}
			<-releaseFirst
		}
		items := make([]map[string]string, len(req.Items))
		for i, it := range req.Items {
			items[i] = map[string]string{"clientMessageId": it.ClientMessageID, "serverMessageId": "srv-" + it.ClientMessageID}
		}
		fc.send(callResultFrame(fid, durableBatchOperation, jsonData(map[string]any{
			"version": 1, "batchId": req.BatchID, "groupId": req.GroupID, "batchHash": req.BatchHash, "state": "accepted", "items": items,
		})))
		return true
	})

	c := newConfiguredBatchClient(t, bp, store, nil)
	ctx, cancel := context.WithCancel(context.Background())
	items := makeDurableItems("can", 50)
	done := make(chan struct{})
	var res BatchPublishResult
	var err error
	go func() {
		defer close(done)
		res, err = c.PublishDurableBatch(ctx, group, "", items)
	}()

	select {
	case <-firstArrived:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for first batch in flight")
	}
	cancel()
	<-done
	close(releaseFirst)

	if err == nil {
		t.Fatal("expected error after cancel")
	}
	if len(res.Items) != 50 {
		t.Fatalf("expected 50 items returned, got %d", len(res.Items))
	}
	for i := 0; i < 32; i++ {
		if !isCode(res.Items[i].Err, CodePersistenceUnknown) {
			t.Fatalf("sealed item[%d] should be PERSISTENCE_UNKNOWN while in flight, got %+v", i, res.Items[i])
		}
	}
	for i := 32; i < 50; i++ {
		if !errors.Is(res.Items[i].Err, context.Canceled) || res.Items[i].Receipt.State != PublishStateNotAccepted {
			t.Fatalf("unsealed suffix item[%d] should be atomically cancelled (not_accepted), got %+v", i, res.Items[i])
		}
	}
	// 等待首批结算，确认撤销的后缀没有残留计数。
	batchEventually(t, func() bool {
		store.batchMu.Lock()
		defer store.batchMu.Unlock()
		var meta batchQueueMeta
		return json.Unmarshal(store.kv["meta"], &meta) == nil && meta.Count == 0 && meta.Bytes == 0 && meta.Groups == 0
	})
}

func TestPublishDurableBatchAndSingleMixedNoInterleaving(t *testing.T) {
	group := durableBatchGroupID('7')
	bp := newBatchPeer(t)
	store := newBatchMemoryStore()
	c := newConfiguredBatchClient(t, bp, store, nil)

	const numBatches = 5
	const batchLen = 10
	var wg sync.WaitGroup
	errs := make(chan error, numBatches+10)

	for b := 0; b < numBatches; b++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			res, err := c.PublishDurableBatch(context.Background(), group, "", makeDurableItems(fmt.Sprintf("b%d", idx), batchLen))
			if err != nil || res.ConfirmedPrefix != batchLen {
				errs <- fmt.Errorf("batch %d failed: prefix=%d err=%v", idx, res.ConfirmedPrefix, err)
			}
		}(b)
	}
	for s := 0; s < 10; s++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, err := c.PublishDurable(context.Background(), group, "", fmt.Sprintf("single-%d", idx), json.RawMessage(`{"type":"single"}`))
			if err != nil {
				errs <- fmt.Errorf("single %d failed: %v", idx, err)
			}
		}(s)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	bp.mu.Lock()
	defer bp.mu.Unlock()
	var wireOrder []string
	for _, req := range bp.requests {
		for _, it := range req.Items {
			wireOrder = append(wireOrder, it.ClientMessageID)
		}
	}
	for b := 0; b < numBatches; b++ {
		prefix := fmt.Sprintf("b%d-", b)
		firstPos := -1
		for i, id := range wireOrder {
			if id == prefix+"000" {
				firstPos = i
				break
			}
		}
		if firstPos < 0 || firstPos+batchLen > len(wireOrder) {
			t.Fatalf("batch %d start not found contiguously in %v", b, wireOrder)
		}
		for k := 0; k < batchLen; k++ {
			want := fmt.Sprintf("%s%03d", prefix, k)
			if wireOrder[firstPos+k] != want {
				t.Fatalf("batch %d was interleaved at offset %d: got %s want %s", b, k, wireOrder[firstPos+k], want)
			}
		}
	}
}

func TestPublishStreamBatchStartDeltasEndSingleAndLegacyStore(t *testing.T) {
	t.Run("atomic_batch_store_single_request", func(t *testing.T) {
		group := durableBatchGroupID('8')
		peer, store := newFakePeer(t), newMemStore()
		var mu sync.Mutex
		var batches [][]string
		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			mu.Lock()
			_, items := acceptStreamBatchReply(t, fc, fid, raw)
			var labels []string
			for _, it := range items {
				labels = append(labels, it.Stream.Phase+":"+it.Stream.Seq)
			}
			batches = append(batches, labels)
			mu.Unlock()
		})

		res, err := c.PublishStreamBatch(context.Background(), group, "", "st-one", makeStreamItems("so", 10, true))
		if err != nil || res.ConfirmedPrefix != 12 {
			t.Fatalf("expected 12 confirmed nil err, got prefix=%d err=%v", res.ConfirmedPrefix, err)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(batches) != 1 || len(batches[0]) != 12 {
			t.Fatalf("expected 1 wire request with 12 packets, got %v", batches)
		}
		st, ok, err := store.LoadStreamSendState(context.Background(), group, "st-one")
		if err != nil || !ok || !st.Ended || len(st.Unresolved) != 0 {
			t.Fatalf("unexpected stream state: ok=%v err=%v st=%+v", ok, err, st)
		}
	})

	t.Run("legacy_store_splits_before_end", func(t *testing.T) {
		group := durableBatchGroupID('9')
		peer := newFakePeer(t)
		store := &legacyOnlyStreamStore{inner: newMemStore()}
		var mu sync.Mutex
		var batches [][]string
		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			mu.Lock()
			_, items := acceptStreamBatchReply(t, fc, fid, raw)
			var labels []string
			for _, it := range items {
				labels = append(labels, it.Stream.Phase+":"+it.Stream.Seq)
			}
			batches = append(batches, labels)
			mu.Unlock()
		})

		res, err := c.PublishStreamBatch(context.Background(), group, "", "st-leg", makeStreamItems("sl", 10, true))
		if err != nil || res.ConfirmedPrefix != 12 {
			t.Fatalf("expected 12 confirmed nil err, got prefix=%d err=%v", res.ConfirmedPrefix, err)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(batches) != 2 || len(batches[0]) != 11 || len(batches[1]) != 1 || batches[1][0] != "end:12" {
			t.Fatalf("expected [11, end:12] split, got %v", batches)
		}
	})
}

func TestPublishStreamBatchMixedWithSingleNoInterleaving(t *testing.T) {
	group := durableBatchGroupID('e')
	peer, store := newFakePeer(t), newMemStore()
	firstInFlight := make(chan struct{})
	releaseFirst := make(chan struct{})
	var callN atomic.Int32
	var mu sync.Mutex
	var wireIDs []string

	c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
		if callN.Add(1) == 1 {
			close(firstInFlight)
			<-releaseFirst
		}
		mu.Lock()
		_, items := acceptStreamBatchReply(t, fc, fid, raw)
		for _, it := range items {
			wireIDs = append(wireIDs, it.ClientMessageID)
		}
		mu.Unlock()
	})

	startDone := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), group, "", "mix-start", StreamSend{ID: "st-mix", Phase: StreamPhaseStart}, json.RawMessage(`{"type":"s","k":0}`))
		startDone <- err
	}()
	waitInFlight(t, firstInFlight, startDone, "mix start")

	var wg sync.WaitGroup
	errs := make(chan error, 10)
	for b := 0; b < 3; b++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			items := make([]StreamPublishItem, 4)
			for i := 0; i < 4; i++ {
				items[i] = StreamPublishItem{
					ClientMessageID: fmt.Sprintf("mb%d-%02d", idx, i),
					Phase:           StreamPhaseDelta,
					Data:            json.RawMessage(fmt.Sprintf(`{"type":"s","b":%d,"i":%d}`, idx, i)),
				}
			}
			res, err := c.PublishStreamBatch(context.Background(), group, "", "st-mix", items)
			if err != nil || res.ConfirmedPrefix != 4 {
				errs <- fmt.Errorf("stream batch %d failed: prefix=%d err=%v", idx, res.ConfirmedPrefix, err)
			}
		}(b)
	}
	for s := 0; s < 3; s++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, err := c.PublishStreamTransient(context.Background(), group, "", fmt.Sprintf("ms-%d", idx), StreamSend{ID: "st-mix", Phase: StreamPhaseDelta}, json.RawMessage(`{"type":"s"}`))
			if err != nil {
				errs <- err
			}
		}(s)
	}
	time.Sleep(25 * time.Millisecond)
	close(releaseFirst)
	if err := <-startDone; err != nil {
		t.Fatalf("start failed: %v", err)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}

	mu.Lock()
	defer mu.Unlock()
	for b := 0; b < 3; b++ {
		prefix := fmt.Sprintf("mb%d-", b)
		pos := -1
		for i, id := range wireIDs {
			if id == prefix+"00" {
				pos = i
				break
			}
		}
		if pos < 0 || pos+4 > len(wireIDs) {
			t.Fatalf("stream batch %d not contiguous in %v", b, wireIDs)
		}
		for k := 0; k < 4; k++ {
			want := fmt.Sprintf("%s%02d", prefix, k)
			if wireIDs[pos+k] != want {
				t.Fatalf("stream batch %d interleaved at %d: got %s want %s", b, k, wireIDs[pos+k], want)
			}
		}
	}
}

type failingSettleStreamStore struct {
	*memStore
	failSettle atomic.Bool
}

func (f *failingSettleStreamStore) SettleStreamBatch(ctx context.Context, groupID, streamID string, outcome StreamPacketOutcome, envs []OutboundEnvelope) error {
	if f.failSettle.Load() {
		return errors.New("injected disk full")
	}
	return f.memStore.SettleStreamBatch(ctx, groupID, streamID, outcome, envs)
}

func TestPublishStreamBatchStopsOnFailureAndSurfacesSettleError(t *testing.T) {
	t.Run("first_32_timeout_prevents_tail_seq_allocation", func(t *testing.T) {
		group := durableBatchGroupID('a')
		peer, store := newFakePeer(t), newMemStore()
		var reqCount atomic.Int32
		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, _ json.RawMessage) {
			reqCount.Add(1)
			fc.send(jsonData(map[string]any{"t": "error", "frameId": fid, "code": CodePersistenceUnknown, "message": "timeout", "retryable": true}))
		})

		items := makeStreamItems("sb50", 48, true) // 50 packets: 32 + 18
		res, err := c.PublishStreamBatch(context.Background(), group, "", "st-halt", items)
		if err == nil || res.ConfirmedPrefix != 0 {
			t.Fatalf("expected prefix=0 and err, got prefix=%d err=%v", res.ConfirmedPrefix, err)
		}
		if reqCount.Load() != 1 {
			t.Fatalf("tail sub-batch must never be sent after first sub-batch fails, got %d requests", reqCount.Load())
		}
		for i := 0; i < 32; i++ {
			if !isCode(res.Items[i].Err, CodePersistenceUnknown) {
				t.Fatalf("item[%d] expected PERSISTENCE_UNKNOWN, got %+v", i, res.Items[i])
			}
		}
		for i := 32; i < 50; i++ {
			if res.Items[i].Receipt.State != PublishStateNotAccepted || res.Items[i].Err == nil {
				t.Fatalf("tail item[%d] must stay not_accepted, got %+v", i, res.Items[i])
			}
			if _, exists, _ := store.LoadOutbound(context.Background(), items[i].ClientMessageID); exists {
				t.Fatalf("tail item[%d] must not be persisted/allocated seq", i)
			}
		}
		st, ok, _ := store.LoadStreamSendState(context.Background(), group, "st-halt")
		if !ok || st.NextSeq != 33 {
			t.Fatalf("expected NextSeq=33 (tail untouched), got ok=%v NextSeq=%d", ok, st.NextSeq)
		}
	})

	t.Run("mid_batch_conflict_never_skips_failed_item", func(t *testing.T) {
		group := durableBatchGroupID('b')
		peer, store := newFakePeer(t), newMemStore()
		var mu sync.Mutex
		var sentSeqs []string
		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			mu.Lock()
			_, items := acceptStreamBatchReply(t, fc, fid, raw)
			for _, it := range items {
				sentSeqs = append(sentSeqs, it.ClientMessageID+":"+it.Stream.Seq)
			}
			mu.Unlock()
		})

		// 让中间项与既有持久消息冲突，检查后续包不能越过它。
		_ = store.SaveOutbound(context.Background(), OutboundEnvelope{
			ClientMessageID: "mid-d-002",
			GroupID:         group,
			ConversationID:  ConversationIDPrefix + group[len(GroupIDPrefix):],
			DeliveryClass:   DeliveryClassDurable, // conflicts with transient stream
			DataHash:        "different",
		})
		items := makeStreamItems("mid", 4, true)
		res, err := c.PublishStreamBatch(context.Background(), group, "", "st-mid", items)
		if err == nil || !isCode(errors.Unwrap(err), CodeMessageConflict) {
			t.Fatalf("expected top error wrapping CodeMessageConflict, got %v cause=%v", err, errors.Unwrap(err))
		}
		if res.ConfirmedPrefix != 0 {
			t.Fatalf("expected ConfirmedPrefix=0, got %d", res.ConfirmedPrefix)
		}
		if res.Items[0].Receipt.State != PublishStateNotAccepted || res.Items[1].Receipt.State != PublishStateNotAccepted {
			t.Fatalf("leading unsent items must stay not_accepted: %+v %+v", res.Items[0], res.Items[1])
		}
		if !isCode(res.Items[2].Err, CodeMessageConflict) {
			t.Fatalf("item[2] expected CodeMessageConflict, got %+v", res.Items[2])
		}
		if res.Items[3].Receipt.State != PublishStateNotAccepted || res.Items[4].Receipt.State != PublishStateNotAccepted {
			t.Fatalf("trailing items must not be accepted: %+v %+v", res.Items[3], res.Items[4])
		}
		mu.Lock()
		defer mu.Unlock()
		if len(sentSeqs) != 0 {
			t.Fatalf("no packets should be sent when chunk validation fails before allocation, got %v", sentSeqs)
		}
	})

	t.Run("settle_failure_returns_persistence_unknown", func(t *testing.T) {
		group := durableBatchGroupID('c')
		peer := newFakePeer(t)
		store := &failingSettleStreamStore{memStore: newMemStore()}
		store.failSettle.Store(true)
		c := connectStreamBatchClient(t, peer, store, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			acceptStreamBatchReply(t, fc, fid, raw)
		})

		items := makeStreamItems("sf", 2, true)
		res, err := c.PublishStreamBatch(context.Background(), group, "", "st-sf", items)
		if err == nil || !isCode(err, CodePersistenceUnknown) || res.ConfirmedPrefix != 0 {
			t.Fatalf("expected prefix=0 PERSISTENCE_UNKNOWN on settle error, got prefix=%d err=%v", res.ConfirmedPrefix, err)
		}
		for i, it := range res.Items {
			var agErr *AGMessageError
			if !errors.As(it.Err, &agErr) || agErr.Code != CodePersistenceUnknown || agErr.Retry == nil {
				t.Fatalf("item[%d] expected PERSISTENCE_UNKNOWN with retry handle, got %+v", i, it)
			}
		}
	})
}

func TestPublishBatchPreValidationAndCapabilityGuards(t *testing.T) {
	group := durableBatchGroupID('f')

	t.Run("durable_duplicate_empty_oversize_and_human_role", func(t *testing.T) {
		bp := newBatchPeer(t)
		store := newBatchMemoryStore()
		c := newConfiguredBatchClient(t, bp, store, nil)

		if _, err := c.PublishDurableBatch(context.Background(), group, "", nil); !isCode(err, CodeInvalidArgument) {
			t.Fatalf("expected empty batch rejected, got %v", err)
		}
		if _, err := c.PublishDurableBatch(context.Background(), group, "", makeDurableItems("big", MaxBatchPublishItems+1)); !isCode(err, CodeInvalidArgument) {
			t.Fatalf("expected >MaxBatchPublishItems rejected, got %v", err)
		}
		dups := []DurablePublishItem{
			{ClientMessageID: "same", Data: json.RawMessage(`{"type":"m","a":1}`)},
			{ClientMessageID: "same", Data: json.RawMessage(`{"type":"m","a":2}`)},
		}
		if _, err := c.PublishDurableBatch(context.Background(), group, "", dups); !isCode(err, CodeInvalidArgument) {
			t.Fatalf("expected duplicate ID rejected, got %v", err)
		}
		huge := []DurablePublishItem{
			{ClientMessageID: "ok-1", Data: json.RawMessage(`{"type":"m"}`)},
			{ClientMessageID: "too-big", Data: json.RawMessage(`{"type":"m","s":"` + strings.Repeat("x", MaxDataBytes+10) + `"}`)},
		}
		if _, err := c.PublishDurableBatch(context.Background(), group, "", huge); !isCode(err, CodeDataTooLarge) {
			t.Fatalf("expected oversize rejected, got %v", err)
		}
		bp.mu.Lock()
		reqN := len(bp.requests)
		bp.mu.Unlock()
		if reqN != 0 {
			t.Fatalf("pre-validation rejections must send 0 wire requests, got %d", reqN)
		}
		// 人端不能走机器专用的持久合批入口。
		hPeer := newFakePeer(t)
		hStore := newMemStore()
		hCfg := testConfig(hPeer, hStore)
		hCfg.Role = RoleHuman
		hc := newTestClient(t, hPeer, hStore, &hCfg)
		if _, err := hc.PublishDurableBatch(context.Background(), group, "", makeDurableItems("h", 1)); !isCode(err, CodeUnsupportedVersion) {
			t.Fatalf("expected RoleHuman PublishDurableBatch rejected with UNSUPPORTED_VERSION, got %v", err)
		}
	})

	t.Run("stream_unnegotiated_and_phase_validation", func(t *testing.T) {
		peer, store := newFakePeer(t), newMemStore()
		peer.onFrame(frameHello, func(fc *fakeConn, _ *frame) bool {
			fc.send(jsonData(map[string]any{
				"t": "welcome", "v": ProtocolVersion, "sessionId": "s-nb", "userId": "u-1",
				"platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(),
				"capability": CapabilityVirtualGroup, "runForm": RunFormAgentGateway,
				"streamMode": StreamModeReplayV1,
			}))
			return true
		})
		cfg := testConfig(peer, store)
		cfg.StreamMode = StreamModeReplayV1
		c := newTestClient(t, peer, store, &cfg)
		connectClientCtx(t, c)

		if _, err := c.PublishStreamBatch(context.Background(), group, "", "st-no", makeStreamItems("sn", 1, true)); !isCode(err, CodeUnsupportedVersion) {
			t.Fatalf("expected UNSUPPORTED_VERSION when streamBatchMode not negotiated, got %v", err)
		}
		// 协商成功后仍需在入队前拦截重复 ID 和无效的阶段顺序。
		peer2, store2 := newFakePeer(t), newMemStore()
		c2 := connectStreamBatchClient(t, peer2, store2, func(fc *fakeConn, _ string, fid string, raw json.RawMessage) {
			acceptStreamBatchReply(t, fc, fid, raw)
		})
		if _, err := c2.PublishStreamBatch(context.Background(), group, "", "st-p", []StreamPublishItem{
			{ClientMessageID: "p1", Phase: StreamPhaseEnd, Data: json.RawMessage(`{"type":"s"}`)},
			{ClientMessageID: "p2", Phase: StreamPhaseDelta, Data: json.RawMessage(`{"type":"s"}`)},
		}); !isCode(err, CodeInvalidArgument) {
			t.Fatalf("expected end-before-delta rejected, got %v", err)
		}
		if _, err := c2.PublishStreamBatch(context.Background(), group, "", "st-p", []StreamPublishItem{
			{ClientMessageID: "p1", Phase: StreamPhaseDelta, Data: json.RawMessage(`{"type":"s"}`)},
			{ClientMessageID: "p2", Phase: StreamPhaseStart, Data: json.RawMessage(`{"type":"s"}`)},
		}); !isCode(err, CodeInvalidArgument) {
			t.Fatalf("expected mid-batch start rejected, got %v", err)
		}
		if _, err := c2.PublishStreamBatch(context.Background(), group, "", "st-p", []StreamPublishItem{
			{ClientMessageID: "dup", Phase: StreamPhaseStart, Data: json.RawMessage(`{"type":"s"}`)},
			{ClientMessageID: "dup", Phase: StreamPhaseDelta, Data: json.RawMessage(`{"type":"s"}`)},
		}); !isCode(err, CodeInvalidArgument) {
			t.Fatalf("expected duplicate ID rejected, got %v", err)
		}
		_ = strconv.Itoa(0)
	})
}
