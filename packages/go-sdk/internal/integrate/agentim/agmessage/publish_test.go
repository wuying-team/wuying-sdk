package agmessage

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestPublishDurablePersistedAndLocalMerge(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	data := jsonData(map[string]any{"type": "entity_upsert", "payload": float64(1)})
	receipt, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-1", data)
	if err != nil {
		t.Fatalf("PublishDurable: %v", err)
	}
	if receipt.State != PublishStatePersisted || !receipt.Persisted || receipt.Seq == nil || *receipt.Seq != 1 {
		t.Fatalf("receipt = %+v", receipt)
	}
	if receipt.ClientMessageID != "cm-1" || receipt.DeliveryClass != DeliveryClassDurable {
		t.Fatalf("receipt identity = %+v", receipt)
	}
	if !waitFor(t, 2*time.Second, func() bool { return store.receivedSeq("agv_test") == 1 }) {
		t.Fatalf("receivedSeq = %d, want 1 (source local merge)", store.receivedSeq("agv_test"))
	}
	if !waitFor(t, 2*time.Second, func() bool { return store.appliedSeq("agv_test") == 1 }) {
		t.Fatalf("appliedSeq = %d, want 1", store.appliedSeq("agv_test"))
	}
	recs, _ := store.LoadDurable(context.Background(), "agv_test", 0, 10)
	if len(recs) != 1 || !recs[0].LocalOrigin {
		t.Fatalf("local merge records = %+v", recs)
	}
	if string(recs[0].Data) != string(data) {
		t.Fatalf("local merge data = %s, want %s", recs[0].Data, data)
	}
}

func TestPublishTransientReceiptAndNoInbox(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	receipt, err := c.PublishTransient(context.Background(), "agv_test", "", "cm-t1", jsonData(map[string]any{"type": "tick"}))
	if err != nil {
		t.Fatalf("PublishTransient: %v", err)
	}
	if receipt.DeliveryClass != DeliveryClassTransient || receipt.Seq != nil || receipt.Persisted {
		t.Fatalf("transient receipt = %+v", receipt)
	}
	if receipt.State != PublishStateAccepted && receipt.State != PublishStateInternal {
		t.Fatalf("transient state = %s", receipt.State)
	}
	time.Sleep(50 * time.Millisecond)
	if store.receivedSeq("agv_test") != 0 || store.inboxCount("agv_test") != 0 {
		t.Fatal("transient publish must never touch the durable inbox")
	}
}

func TestPublishConflictSameClientMessageID(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	if _, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-x", jsonData(map[string]any{"type": "a"})); err != nil {
		t.Fatalf("first publish: %v", err)
	}
	// Same id, different data hash.
	_, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-x", jsonData(map[string]any{"type": "b"}))
	if !isCode(err, CodeMessageConflict) {
		t.Fatalf("conflict error = %v, want MESSAGE_CONFLICT", err)
	}
	// Same id, different group.
	store.seedGroup("agv_other", "conv-2")
	_, err = c.PublishDurable(context.Background(), "agv_other", "", "cm-x", jsonData(map[string]any{"type": "a"}))
	if !isCode(err, CodeMessageConflict) {
		t.Fatalf("group conflict error = %v, want MESSAGE_CONFLICT", err)
	}
	if got := peer.frameCount(framePublish); got != 1 {
		t.Fatalf("publish frames = %d, want 1 (conflict must not hit the wire)", got)
	}
}

func TestPersistenceUnknownPreservesClientMessageID(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	cfg := testConfig(peer, store)
	cfg.AcceptTimeout = 150 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)

	peer.mu.Lock()
	peer.suppressPubRes = true
	peer.mu.Unlock()

	data := jsonData(map[string]any{"type": "entity_upsert"})
	_, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-unknown", data)
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodePersistenceUnknown {
		t.Fatalf("error = %v, want PERSISTENCE_UNKNOWN", err)
	}
	if !ae.Retryable {
		t.Fatal("retained unknown publish must be retryable")
	}
	if ae.ClientMessageID != "cm-unknown" || ae.Retry == nil || ae.Retry.ClientMessageID != "cm-unknown" {
		t.Fatalf("unknown error lost the clientMessageId: %+v", ae)
	}
	if ae.Retry.DataHash == "" {
		t.Fatal("retry handle has no data hash")
	}
	if !errors.Is(err, &AGMessageError{Code: CodePersistenceUnknown}) {
		t.Fatal("errors.Is by code failed")
	}
	env, ok := store.outboundFor("cm-unknown")
	if !ok || env.ClientMessageID != "cm-unknown" || env.Persisted {
		t.Fatalf("stored envelope = %+v ok=%v", env, ok)
	}

	// A state query must reuse the original clientMessageId and recover the
	// persisted fact from the entry.
	state, err := c.GetPublishState(context.Background(), "cm-unknown")
	if err != nil {
		t.Fatalf("GetPublishState: %v", err)
	}
	if state != PublishStatePersisted {
		t.Fatalf("state = %s, want persisted", state)
	}
	queries := peer.framesOfType(framePublishStateGet)
	if len(queries) != 1 {
		t.Fatalf("publish_state_get frames = %d, want 1", len(queries))
	}
	cmid, _ := queries[0].f.text("clientMessageId")
	if cmid != "cm-unknown" {
		t.Fatalf("state query used %q, want the original id", cmid)
	}
}

func TestGetPublishStateNotAcceptedAndRetry(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	state, err := c.GetPublishState(context.Background(), "never-sent")
	if err != nil || state != PublishStateNotAccepted {
		t.Fatalf("state = %s err = %v", state, err)
	}
	if got := peer.frameCount(framePublishStateGet); got != 0 {
		t.Fatalf("not_accepted must be answered locally, sent %d queries", got)
	}

	// A retry without a stored envelope fails closed with INVALID_ARGUMENT.
	_, rerr := c.RetryPublish(context.Background(), &PublishRetry{ClientMessageID: "never-sent"})
	if !isCode(rerr, CodeInvalidArgument) {
		t.Fatalf("retry error = %v, want INVALID_ARGUMENT", rerr)
	}
}

func TestPublishDurableAcceptedNotPersisted(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	peer.onFrame(framePublish, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		cmid, _ := f.text("clientMessageId")
		raw := publishResultFrame(frameID, "agv_test", "", cmid, "sm-accepted", DeliveryClassDurable, nil, false, "accepted")
		peer.mu.Lock()
		peer.publishResults[cmid] = raw
		peer.mu.Unlock()
		fc.send(raw)
		return true
	})
	receipt, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-acc", jsonData(map[string]any{"type": "a"}))
	if err != nil {
		t.Fatalf("PublishDurable: %v", err)
	}
	if receipt.State != PublishStateAccepted || receipt.Persisted || receipt.Seq != nil {
		t.Fatalf("accepted-not-persisted receipt = %+v", receipt)
	}
	state, err := c.GetPublishState(context.Background(), "cm-acc")
	if err != nil || state != PublishStateAccepted {
		t.Fatalf("GetPublishState = %s err=%v, want accepted", state, err)
	}
}

func TestDurableBrokerAcceptanceIsIdempotentAndOwnHistoryDoesNotInvokeHandler(t *testing.T) {
	peer := newFakePeer(t)
	peer.durableAccepted = true
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	var handlerCalls atomic.Int64
	if _, err := c.OnDurableMessage(func(context.Context, DurableMessage) error {
		handlerCalls.Add(1)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	connectClientCtx(t, c)
	data := jsonData(map[string]any{"type": "accepted_test"})
	first, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-accepted", data)
	if err != nil || first.State != PublishStateAccepted || first.Persisted || first.Seq != nil {
		t.Fatalf("Kafka acceptance = %+v err=%v", first, err)
	}
	second, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-accepted", data)
	if err != nil || second.State != PublishStateAccepted || peer.frameCount(framePublish) != 1 {
		t.Fatalf("accepted retry must not enqueue twice: %+v err=%v frames=%d", second, err, peer.frameCount(framePublish))
	}
	state, found, err := store.LoadGroupState(context.Background(), "agv_test")
	if err != nil || !found {
		t.Fatalf("group state: found=%v err=%v", found, err)
	}
	peer.setHistory("agv_test", []historyRecord{{
		Seq: 1, MessageID: "sm-1", ClientMessageID: "cm-accepted", SenderUserID: c.UserID(), Data: data,
	}})
	c.backfillGroup(context.Background(), "agv_test")
	if !waitFor(t, 2*time.Second, func() bool { return store.appliedSeq("agv_test") == 1 }) {
		t.Fatal("own durable history did not advance appliedSeq")
	}
	records, err := store.LoadDurable(context.Background(), "agv_test", 0, 1)
	if err != nil || len(records) != 1 || !records[0].LocalOrigin || handlerCalls.Load() != 0 {
		t.Fatalf("own accepted history was treated as remote: records=%+v calls=%d err=%v", records, handlerCalls.Load(), err)
	}
	state, found, err = store.LoadGroupState(context.Background(), "agv_test")
	if err != nil || !found || state.PersistedSeq != 0 {
		t.Fatalf("Redis-pending history was mislabeled OTS persisted: state=%+v found=%v err=%v", state, found, err)
	}
}

func TestPublishServerConflictSurfaces(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	peer.onFrame(framePublish, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		cmid, _ := f.text("clientMessageId")
		fc.send(errorFrame(frameID, string(CodeMessageConflict), "already used", false, cmid))
		return true
	})
	_, err := c.PublishDurable(context.Background(), "agv_test", "", "cm-c", jsonData(map[string]any{"type": "a"}))
	if !isCode(err, CodeMessageConflict) {
		t.Fatalf("error = %v, want MESSAGE_CONFLICT", err)
	}
}

func TestPublishOverloadedIsDefiniteRejection(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.seedGroup("agv_test", "conv-1")
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	peer.onFrame(framePublish, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		cmid, _ := f.text("clientMessageId")
		fc.send(errorFrame(frameID, string(CodeOverloaded), "transient queue is full", false, cmid))
		return true
	})
	_, err := c.PublishTransient(context.Background(), "agv_test", "", "cm-o", jsonData(map[string]any{"type": "a"}))
	if !isCode(err, CodeOverloaded) {
		t.Fatalf("error = %v, want OVERLOADED", err)
	}
	if isCode(err, CodePersistenceUnknown) {
		t.Fatal("OVERLOADED is a definite rejection, never PERSISTENCE_UNKNOWN")
	}
}
