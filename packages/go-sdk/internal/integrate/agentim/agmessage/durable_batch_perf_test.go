package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// 只读扫描不能伪装成写事务；同时记录每次成功的原子提交次数。
type batchCountingStore struct {
	*batchMemoryStore
	writes, views int
	batchReads    int
}

type batchCountingTx struct {
	DurableBatchTx
	store *batchCountingStore
}

func (tx batchCountingTx) GetMany(keys []string) (map[string][]byte, error) {
	for _, key := range keys {
		if strings.HasPrefix(key, "batch/") {
			tx.store.batchReads++
		}
	}
	return tx.DurableBatchTx.GetMany(keys)
}

func (s *batchCountingStore) UpdateDurableBatch(ctx context.Context, fn func(DurableBatchTx) error) error {
	err := s.batchMemoryStore.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return fn(batchCountingTx{tx, s}) })
	if err == nil {
		s.writes++
	}
	return err
}
func (s *batchCountingStore) ViewDurableBatch(ctx context.Context, fn func(DurableBatchTx) error) error {
	s.batchMu.Lock()
	defer s.batchMu.Unlock()
	s.views++
	if err := ctx.Err(); err != nil {
		return err
	}
	return fn(&batchMemoryTx{kv: s.kv})
}

func TestDurableBatchFusedTransactionsAndReadonlyEnumeration(t *testing.T) {
	ctx := context.Background()
	s := &batchCountingStore{batchMemoryStore: newBatchMemoryStore()}
	cfg := DefaultConfig()
	cfg.Clock, cfg.IDs = realClock{}, uuidSource{}
	b := newDurableBatchSender(&Client{cfg: cfg}, s, DurableBatchConfig{MaxItems: 1, MaxBytes: 192 * 1024})
	b.user = "machine-owner"
	if err := s.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return b.lease(tx, b.now(), true) }); err != nil {
		t.Fatal(err)
	}
	group := "agv_" + strings.Repeat("a", 64)
	data, hash, err := canonicalBatchBusinessData(json.RawMessage(`{"type":"event","n":1}`))
	if err != nil {
		t.Fatal(err)
	}
	env := func(id string) OutboundEnvelope {
		return OutboundEnvelope{ClientMessageID: id, GroupID: group, ConversationID: "agc_" + strings.Repeat("a", 64), DeliveryClass: DeliveryClassDurable, Data: data, DataHash: hash}
	}
	before := s.writes
	if _, err := b.enqueueMany(ctx, []OutboundEnvelope{env("first"), env("second")}); err != nil {
		t.Fatal(err)
	}
	if s.writes != before+1 {
		t.Fatal("enqueue and initial freeze did not share one commit")
	}
	if s.batchReads != 1 {
		t.Fatal("enqueue redundantly copied whole batch per message", s.batchReads)
	}
	first, err2 := b.seal(ctx, group)
	if err2 != nil || len(first.Request.Items) != 1 || first.Request.Items[0].ClientMessageID != "first" {
		t.Fatal(first, err2)
	}
	for i := 0; i < 10; i++ {
		if _, err := b.groups(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := b.seal(ctx, group); err != nil {
			t.Fatal(err)
		}
	}
	if s.writes != before+1 || s.views < 20 {
		t.Fatal("enumeration or frozen batch read wrote state")
	}
	r := batchReceipt{State: "accepted"}
	r.Items = append(r.Items, struct {
		ClientMessageID string `json:"clientMessageId"`
		ServerMessageID string `json:"serverMessageId"`
	}{"first", "server-first"})
	if err := b.settle(ctx, first, r); err != nil {
		t.Fatal(err)
	}
	if s.writes != before+2 {
		t.Fatal("receipt and next freeze did not share one commit")
	}
	second, err2 := b.seal(ctx, group)
	if err2 != nil || len(second.Request.Items) != 1 || second.Request.Items[0].ClientMessageID != "second" {
		t.Fatal(second, err2)
	}
	if err := b.settle(ctx, first, r); err == nil {
		t.Fatal("late old receipt replaced next batch")
	}
	// 模拟另一写者接管，旧只读快路径也必须失败，不能绕过代际。
	if err := s.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		return tx.PutMany([]DurableBatchEntry{batchValue("lease", batchLease{Owner: "new", UserID: b.user, Generation: b.epoch.Load() + 1, UntilMs: b.now() + 10000})})
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.seal(ctx, group); err == nil {
		t.Fatal("stale readonly writer accepted")
	}
}

func TestDurableBatchNextFreezeFailureRollsBackReceipt(t *testing.T) {
	s := newBatchMemoryStore()
	cfg := DefaultConfig()
	cfg.Clock, cfg.IDs = realClock{}, uuidSource{}
	b := newDurableBatchSender(&Client{cfg: cfg}, s, DurableBatchConfig{MaxItems: 1, MaxBytes: 192 * 1024})
	b.user = "owner"
	ctx := context.Background()
	if err := s.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return b.lease(tx, b.now(), true) }); err != nil {
		t.Fatal(err)
	}
	group := "agv_" + strings.Repeat("b", 64)
	data, hash, _ := canonicalBatchBusinessData(json.RawMessage(`{"type":"x"}`))
	var envs []OutboundEnvelope
	for _, id := range []string{"one", "two"} {
		envs = append(envs, OutboundEnvelope{ClientMessageID: id, GroupID: group, DeliveryClass: DeliveryClassDurable, Data: data, DataHash: hash})
	}
	if _, err := b.enqueueMany(ctx, envs); err != nil {
		t.Fatal(err)
	}
	first, err := b.seal(ctx, group)
	if err != nil {
		t.Fatal(err)
	}
	// 第二条正文缺失时，不能先提交第一条accepted再丢掉下一批冻结边界。
	if err = s.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return tx.DeleteMany([]string{"outbound/two"}) }); err != nil {
		t.Fatal(err)
	}
	r := batchReceipt{}
	r.Items = append(r.Items, struct {
		ClientMessageID string `json:"clientMessageId"`
		ServerMessageID string `json:"serverMessageId"`
	}{"one", "server-one"})
	if err = b.settle(ctx, first, r); err == nil {
		t.Fatal("missing next body accepted")
	}
	got, ok, err := s.LoadOutbound(ctx, "one")
	if err != nil || !ok || got.Accepted {
		t.Fatal("partial acknowledgement committed", got, err)
	}
	still, err := b.seal(ctx, group)
	if err != nil || still.Request.BatchHash != first.Request.BatchHash {
		t.Fatal("original retry identity lost", err)
	}
}

func TestDurableBatchPreparedWireMatchesJCS(t *testing.T) {
	for _, raw := range []string{`{"type":"x","text":"<&>\u2028\u2029😀","n":-0}`, `{"type":"x","nested":{"𐀀":1,"\ue000":2},"e":1e21}`, `{"z":[true,null,"\u0000"],"type":"x"}`} {
		r := batchRequest{Version: 1, BatchID: "batch-1", GroupID: "agv_" + strings.Repeat("a", 64), Items: []batchItem{{"msg-1", json.RawMessage(raw)}}}
		wire, err := canonicalBatchRequest(&r, false)
		if err != nil {
			t.Fatal(err)
		}
		encoded, _ := json.Marshal(r)
		want, err := jcs.Canonicalize(encoded)
		if err != nil || !bytes.Equal(wire, want) {
			t.Fatal("wire differs from JCS", string(wire), string(want), err)
		}
		if _, err := canonicalBatchRequest(&r, true); err != nil {
			t.Fatal(err)
		}
		r.Items[0].Data = json.RawMessage(`{"type":"changed"}`)
		if _, err := canonicalBatchRequest(&r, true); err == nil {
			t.Fatal("changed frozen payload accepted")
		}
	}
	for _, raw := range []string{`{"TYPE":"x"}`, `{"type":"x","n":1e20}`, `{"type":"x","n":9007199254740992}`, `{"type":"x","type":"y"}`, `[]`} {
		if _, _, err := canonicalBatchBusinessData(json.RawMessage(raw)); err == nil {
			t.Fatal("unsafe data accepted", raw)
		}
	}
	if _, err := canonicalBatchRequest(&batchRequest{}, true); err == nil || errors.Is(err, context.Canceled) {
		t.Fatal("zero request accepted")
	}
}
