package relay

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type testDedupStore struct {
	mu   sync.Mutex
	rows map[string]DedupRecord
	fail bool
}

func (s *testDedupStore) ClaimRelayDelivery(_ context.Context, key string, proposed DedupRecord) (DedupRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return DedupRecord{}, false, errors.New("disk failure")
	}
	if r, ok := s.rows[key]; ok {
		return r, false, nil
	}
	s.rows[key] = proposed
	return proposed, true, nil
}
func (s *testDedupStore) CompleteRelayDelivery(_ context.Context, key string, record DedupRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return errors.New("disk failure")
	}
	if old := s.rows[key]; old.ClaimID != record.ClaimID || old.Hash != record.Hash {
		return errors.New("stale writer")
	}
	s.rows[key] = record
	return nil
}
func (s *testDedupStore) PruneRelayDeliveries(context.Context, int64, int) error { return nil }

func TestDurableDedupPassesOldCapacityAndSurvivesClientReplacement(t *testing.T) {
	peer := newFakePeer(t)
	store := &testDedupStore{rows: map[string]DedupRecord{}}
	var handled atomic.Int64
	makeReceiver := func() *Client {
		c := newTestClient(t, peer, "desktop", testClientOptions{})
		c.cfg.DedupStore = store
		_, _ = c.OnMessage(func(context.Context, RelayMessage) error { handled.Add(1); return nil })
		connectClient(t, c)
		return c
	}
	receiver := makeReceiver()
	deliver := func(c *Client, id string) {
		f, err := decodeFrame(asyncDeliveryRaw(id), DirectionInbound)
		if err != nil {
			t.Fatal(err)
		}
		c.mu.Lock()
		gen := c.conn
		c.mu.Unlock()
		c.inbound.handleDelivery(gen, f)
	}
	for i := 0; i < 1200; i++ {
		deliver(receiver, "business-"+itoaForTest(i))
		if !waitFor(t, time.Second, func() bool {
			receiver.inbound.mu.Lock()
			defer receiver.inbound.mu.Unlock()
			return len(receiver.inbound.entries) == 0
		}) {
			t.Fatal("completed delivery retained in hot map")
		}
	}
	if handled.Load() != 1200 {
		t.Fatalf("handled %d", handled.Load())
	}
	deliver(receiver, "business-0")
	if handled.Load() != 1200 {
		t.Fatal("completed business delivery executed twice")
	}
	_ = receiver.Close()
	restarted := makeReceiver()
	deliver(restarted, "business-0")
	if handled.Load() != 1200 {
		t.Fatal("client replacement lost durable replay protection")
	}
}

func TestEphemeralProbeDoesNotUseLongRetentionEvenWhenLegacyCacheIsFull(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "desktop", testClientOptions{})
	receiver.cfg.EphemeralRequest = func(req RelayRequest) bool { return string(req.Data) == `"probe"` }
	_, _ = receiver.OnRequest(func(context.Context, RelayRequest) (json.RawMessage, error) { return json.RawMessage(`true`), nil })
	connectClient(t, receiver)
	fillInbound(t, receiver.inbound, "business", maxInboundEntries, time.Hour)
	sender := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, sender)
	for i := 0; i < 1100; i++ {
		if _, err := sender.Request(context.Background(), RequestOptions{SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`"probe"`)}, Timeout: time.Second}); err != nil {
			t.Fatalf("probe %d: %v", i, err)
		}
	}
	if !waitFor(t, time.Second, func() bool {
		receiver.inbound.mu.Lock()
		defer receiver.inbound.mu.Unlock()
		return len(receiver.inbound.entries) == maxInboundEntries
	}) {
		receiver.inbound.mu.Lock()
		defer receiver.inbound.mu.Unlock()
		extras := []string{}
		for id, entry := range receiver.inbound.entries {
			if entry.ephemeral {
				extras = append(extras, id)
			}
		}
		t.Fatalf("probe retained after completion: entries=%d ephemeral=%v", len(receiver.inbound.entries), extras)
	}
}

func TestDurableClaimFailureAndUncertainReplayNeverRunHandler(t *testing.T) {
	peer := newFakePeer(t)
	c := newTestClient(t, peer, "desktop", testClientOptions{})
	store := &testDedupStore{rows: map[string]DedupRecord{}, fail: true}
	c.cfg.DedupStore = store
	var handled atomic.Int64
	_, _ = c.OnMessage(func(context.Context, RelayMessage) error { handled.Add(1); return nil })
	connectClient(t, c)
	f, _ := decodeFrame(asyncDeliveryRaw("uncertain"), DirectionInbound)
	c.mu.Lock()
	gen := c.conn
	c.mu.Unlock()
	c.inbound.handleDelivery(gen, f)
	if handled.Load() != 0 {
		t.Fatal("storage failure allowed execution")
	}
	req, _ := parseDeliveryFrame(f)
	hash, _ := deliveryHash(req)
	store.mu.Lock()
	store.fail = false
	store.rows[dedupKey(gen.authUserID, req.SenderUserID, req.DeliveryID)] = DedupRecord{Hash: hash, ClaimID: "previous-process", ExpiresAtMs: time.Now().Add(-time.Hour).UnixMilli()}
	store.mu.Unlock()
	c.inbound.handleDelivery(gen, f)
	if handled.Load() != 0 {
		t.Fatal("uncertain previous execution was replayed")
	}
}
