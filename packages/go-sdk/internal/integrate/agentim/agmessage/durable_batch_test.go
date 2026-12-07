package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

type batchMemoryStore struct {
	*memStore
	batchMu sync.Mutex
	kv      map[string][]byte
	order   []string
}
type batchMemoryTx struct {
	kv    map[string][]byte
	added []string
}

func newBatchMemoryStore() *batchMemoryStore {
	return &batchMemoryStore{memStore: newMemStore(), kv: map[string][]byte{}}
}
func (s *batchMemoryStore) UpdateDurableBatch(ctx context.Context, fn func(DurableBatchTx) error) error {
	s.batchMu.Lock()
	defer s.batchMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	copyKV := make(map[string][]byte, len(s.kv))
	for k, v := range s.kv {
		copyKV[k] = v
	}
	tx := &batchMemoryTx{kv: copyKV}
	if err := fn(tx); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	s.kv = copyKV
	s.order = append(s.order, tx.added...)
	return nil
}
func (tx *batchMemoryTx) GetMany(keys []string) (map[string][]byte, error) {
	out := map[string][]byte{}
	for _, key := range keys {
		out[key] = append([]byte(nil), tx.kv[key]...)
	}
	return out, nil
}
func (tx *batchMemoryTx) PutMany(items []DurableBatchEntry) error {
	for _, item := range items {
		if strings.HasPrefix(item.Key, "pending/") && tx.kv[item.Key] == nil {
			var v batchQueueIndex
			if err := json.Unmarshal(item.Value, &v); err != nil {
				return err
			}
			tx.added = append(tx.added, v.ID)
		}
		tx.kv[item.Key] = append([]byte(nil), item.Value...)
	}
	return nil
}
func (tx *batchMemoryTx) DeleteMany(keys []string) error {
	for _, key := range keys {
		delete(tx.kv, key)
	}
	return nil
}
func (tx *batchMemoryTx) Scan(prefix, after string, limit int) ([]DurableBatchEntry, error) {
	var keys []string
	for key := range tx.kv {
		if strings.HasPrefix(key, prefix) && key > after {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	if len(keys) > limit {
		keys = keys[:limit]
	}
	out := make([]DurableBatchEntry, len(keys))
	for i, key := range keys {
		out[i] = DurableBatchEntry{key, append([]byte(nil), tx.kv[key]...)}
	}
	return out, nil
}
func (s *batchMemoryStore) LoadOutbound(ctx context.Context, id string) (OutboundEnvelope, bool, error) {
	s.batchMu.Lock()
	defer s.batchMu.Unlock()
	var env OutboundEnvelope
	raw, ok := s.kv["outbound/"+id]
	if !ok {
		return env, false, nil
	}
	err := json.Unmarshal(raw, &env)
	return env, true, err
}

type batchPeer struct {
	peer     *fakePeer
	mu       sync.Mutex
	requests []batchRequest
	drop     int
	hold     bool
	partial  bool
	reject   bool
}

func newBatchPeer(t *testing.T) *batchPeer {
	b := &batchPeer{peer: newFakePeer(t)}
	b.peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		var welcome map[string]any
		_ = json.Unmarshal(welcomeFrame("batch-session", "machine"), &welcome)
		kind, _, _ := f.optText("identityKind")
		welcome["identityKind"] = kind
		welcome["receiveGroupMessages"], _ = f.boolean("receiveGroupMessages")
		if mode, ok, _ := f.optText("durableBatchMode"); ok {
			welcome["durableBatchMode"] = mode
			welcome["durableBatchOwnerUserId"] = "owner"
		}
		raw, _ := json.Marshal(welcome)
		fc.send(raw)
		return true
	})
	b.peer.onFrame(frameCall, func(fc *fakeConn, f *frame) bool {
		op, _ := f.text("operation")
		if op != durableBatchOperation {
			return false
		}
		var req batchRequest
		if err := json.Unmarshal(f.rawField("request"), &req); err != nil {
			t.Error(err)
			return true
		}
		b.mu.Lock()
		b.requests = append(b.requests, req)
		hold := b.hold
		drop := b.drop > 0
		if drop {
			b.drop--
		}
		partial := b.partial
		reject := b.reject
		b.mu.Unlock()
		if reject {
			id, _ := f.text("frameId")
			raw, _ := json.Marshal(map[string]any{"t": "error", "frameId": id, "code": "INVALID_ARGUMENT", "message": "invalid batch", "retryable": false})
			fc.send(raw)
			return true
		}
		if hold || drop {
			return true
		}
		var items []map[string]string
		for _, item := range req.Items {
			items = append(items, map[string]string{"clientMessageId": item.ClientMessageID, "serverMessageId": "sm-" + item.ClientMessageID})
		}
		if partial && len(items) > 0 {
			items = items[:len(items)-1]
		}
		result := map[string]any{"version": 1, "batchId": req.BatchID, "groupId": req.GroupID, "batchHash": req.BatchHash, "state": "accepted", "items": items}
		id, _ := f.text("frameId")
		raw, _ := json.Marshal(map[string]any{"t": "call_result", "frameId": id, "operation": op, "result": result})
		fc.send(raw)
		return true
	})
	return b
}
func (b *batchPeer) snapshot() []batchRequest {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]batchRequest(nil), b.requests...)
}
func batchClient(t *testing.T, p *batchPeer, store *batchMemoryStore) *Client {
	t.Helper()
	cfg := testConfig(p.peer, store)
	cfg.Role = RoleMachine
	cfg.ReceiveMode = ReceivePublishOnly
	cfg.AcceptTimeout = 40 * time.Millisecond
	cfg.DurableBatch = &DurableBatchConfig{Enabled: true, MaxDelay: 2 * time.Millisecond}
	c, err := New(cfg, &staticProvider{cred: Credential{Token: "token-for-machine"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	return c
}
func batchEventually(t *testing.T, fn func() bool) {
	t.Helper()
	until := time.Now().Add(4 * time.Second)
	for time.Now().Before(until) {
		if fn() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("batch condition deadline")
}

func TestDurableBatchConcurrentCoalescingAndOrder(t *testing.T) {
	p := newBatchPeer(t)
	s := newBatchMemoryStore()
	c := batchClient(t, p, s)
	group := "agv_" + strings.Repeat("a", 64)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < 64; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			r, e := c.PublishDurable(ctx, group, "", fmt.Sprintf("msg-%03d", i), json.RawMessage(`{"type":"event","value":1}`))
			if e != nil || r.State != PublishStateAccepted || r.Seq != nil {
				t.Errorf("receipt %v %v", r, e)
			}
		}(i)
	}
	close(start)
	wg.Wait()
	requests := p.snapshot()
	if len(requests) < 2 || len(requests) >= 64 {
		t.Fatalf("not coalesced: %d", len(requests))
	}
	var ids []string
	for _, r := range requests {
		if len(r.Items) > 32 {
			t.Fatal("batch bound")
		}
		copy := r
		if err := finishBatchRequest(&copy); err != nil || copy.BatchHash != r.BatchHash {
			t.Fatal("batch hash")
		}
		for _, item := range r.Items {
			ids = append(ids, item.ClientMessageID)
		}
	}
	s.batchMu.Lock()
	ordered := append([]string(nil), s.order...)
	s.batchMu.Unlock()
	if fmt.Sprint(ids) != fmt.Sprint(ordered) {
		t.Fatal("batch overtook durable local queue")
	}
	if p.peer.frameCount(framePublish) != 0 {
		t.Fatal("fell back to single publish")
	}
}

func TestDurableBatchAckLossRetriesOriginalBeforeNext(t *testing.T) {
	p := newBatchPeer(t)
	p.drop = 1
	s := newBatchMemoryStore()
	c := batchClient(t, p, s)
	group := "agv_" + strings.Repeat("a", 64)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err := c.PublishDurable(ctx, group, "", "one", json.RawMessage(`{"type":"first"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := c.PublishDurable(ctx, group, "", "two", json.RawMessage(`{"type":"second"}`)); err != nil {
		t.Fatal(err)
	}
	r := p.snapshot()
	if len(r) != 3 || r[0].BatchID != r[1].BatchID || r[0].BatchHash != r[1].BatchHash || r[2].Items[0].ClientMessageID != "two" {
		t.Fatal("retry changed or next overtook")
	}
}

func TestDurableBatchRestartAndOldWriterFence(t *testing.T) {
	p := newBatchPeer(t)
	p.hold = true
	s := newBatchMemoryStore()
	first := batchClient(t, p, s)
	group := "agv_" + strings.Repeat("a", 64)
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
	_, err := first.PublishDurable(ctx, group, "", "old", json.RawMessage(`{"type":"old"}`))
	cancel()
	if err == nil {
		t.Fatal("held call succeeded")
	}
	batchEventually(t, func() bool { return len(p.snapshot()) > 0 })
	original := p.snapshot()[0]
	_ = first.Close()
	p.mu.Lock()
	p.hold = false
	p.mu.Unlock()
	second := batchClient(t, p, s)
	batchEventually(t, func() bool { env, ok, _ := s.LoadOutbound(context.Background(), "old"); return ok && env.Accepted })
	r := p.snapshot()
	if len(r) < 2 || r[1].BatchID != original.BatchID || r[1].BatchHash != original.BatchHash {
		t.Fatal("restart did not replay original batch")
	}
	err = first.batchSender.store.UpdateDurableBatch(context.Background(), func(tx DurableBatchTx) error { return first.batchSender.lease(tx, time.Now().UnixMilli(), false) })
	if err == nil {
		t.Fatal("old writer not fenced")
	}
	ctx, cancel = context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if _, err = second.PublishDurable(ctx, group, "", "new", json.RawMessage(`{"type":"new"}`)); err != nil {
		t.Fatal(err)
	}
	r = p.snapshot()
	if r[len(r)-1].Items[0].ClientMessageID != "new" {
		t.Fatal("new overtook recovery")
	}
}

func TestDurableBatchPartialReceiptNeverSettles(t *testing.T) {
	p := newBatchPeer(t)
	p.partial = true
	s := newBatchMemoryStore()
	c := batchClient(t, p, s)
	group := "agv_" + strings.Repeat("a", 64)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, publishErr := c.PublishDurable(ctx, group, "", "unresolved", json.RawMessage(`{"type":"event"}`))
	failure, ok := publishErr.(*AGMessageError)
	if !ok || failure.Code != CodePersistenceUnknown || !failure.Retryable || failure.Retry == nil || failure.Retry.ClientMessageID != "unresolved" {
		t.Fatalf("partial receipt must retain a retryable frozen batch: %v", publishErr)
	}
	env, ok, err := s.LoadOutbound(context.Background(), "unresolved")
	if err != nil || !ok || env.Accepted {
		t.Fatal("unresolved data lost or accepted")
	}
	s.batchMu.Lock()
	var batch storedBatch
	_ = json.Unmarshal(s.kv["batch/"+group], &batch)
	s.batchMu.Unlock()
	if len(batch.Request.Items) != 1 || !bytes.Equal(batch.Request.Items[0].Data, env.Data) {
		t.Fatal("original batch missing")
	}
}

func TestDurableBatchDefiniteRejectionPausesButRetainsOriginal(t *testing.T) {
	p := newBatchPeer(t)
	p.reject = true
	s := newBatchMemoryStore()
	c := batchClient(t, p, s)
	group := "agv_" + strings.Repeat("a", 64)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := c.PublishDurable(ctx, group, "", "rejected", json.RawMessage(`{"type":"event"}`)); err == nil {
		t.Fatal("rejection became accepted")
	}
	if len(p.snapshot()) != 1 {
		t.Fatal("definite refusal retried unnecessarily")
	}
	s.batchMu.Lock()
	retained := len(s.kv["batch/"+group]) > 0
	s.batchMu.Unlock()
	if !retained {
		t.Fatal("rejection deleted unresolved batch")
	}
	if _, err := c.PublishDurable(ctx, group, "", "later", json.RawMessage(`{"type":"later"}`)); err == nil {
		t.Fatal("later batch overtook rejection")
	}
	if len(p.snapshot()) != 1 {
		t.Fatal("paused queue sent later batch")
	}
}

func TestDurableBatchRejectsHumanOrMissingAtomicStore(t *testing.T) {
	p := newFakePeer(t)
	cfg := testConfig(p, newMemStore())
	cfg.Role = RoleMachine
	cfg.DurableBatch = &DurableBatchConfig{Enabled: true}
	if _, err := New(cfg, &staticProvider{}); err == nil {
		t.Fatal("non-atomic store accepted")
	}
	cfg.Store = newBatchMemoryStore()
	cfg.Role = RoleHuman
	if _, err := New(cfg, &staticProvider{}); err == nil {
		t.Fatal("human restricted by machine mode")
	}
}

// 同一Store在开启发送前绑定已验证机器+OWNER，拒绝把A的未决记录交给B。
func TestDurableBatchOwnerBindingAndIndependentAG(t *testing.T) {
	ctx := context.Background()
	p := newBatchPeer(t)
	s := newBatchMemoryStore()
	c := batchClient(t, p, s)
	if err := c.batchSender.activate(ctx, "machine\x00other-owner"); err == nil {
		t.Fatal("same client accepted owner switch")
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	other := newDurableBatchSender(c, s, c.batchSender.cfg)
	other.user = "machine\x00other-owner"
	if err := s.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return other.lease(tx, time.Now().UnixMilli(), true) }); err == nil {
		t.Fatal("different owner reused persistent queue")
	}
	// 同一OWNER的另一台AG使用独立Store，因此不与前一台争写权。
	otherStore := newBatchMemoryStore()
	other = newDurableBatchSender(c, otherStore, c.batchSender.cfg)
	other.user = "machine-b\x00owner"
	if err := otherStore.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return other.lease(tx, time.Now().UnixMilli(), true) }); err != nil {
		t.Fatal(err)
	}
}
