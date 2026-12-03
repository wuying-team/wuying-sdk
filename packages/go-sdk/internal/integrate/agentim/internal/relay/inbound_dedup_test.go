// Copyright © 2026 Alibaba Cloud. All rights reserved.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

package relay

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// The local dedup cache must keep the promise the server makes: while a
// delivery is inside its dedup window, a replay of it may not reach the handler.
// Eviction is therefore allowed only for finished entries whose window ended,
// and a cache full of live entries refuses new work instead of dropping them.

func fillInbound(t *testing.T, m *inboundManager, prefix string, count int, expiresIn time.Duration) {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := 0; i < count; i++ {
		deliveryID := prefix + "-" + itoaForTest(i)
		m.entries[deliveryID] = &inboundEntry{
			deliveryID:     deliveryID,
			state:          entryDone,
			dedupExpiresAt: time.Now().Add(expiresIn),
		}
		m.order = append(m.order, deliveryID)
	}
}

func itoaForTest(i int) string {
	if i == 0 {
		return "0"
	}
	var digits []byte
	for i > 0 {
		digits = append([]byte{byte('0' + i%10)}, digits...)
		i /= 10
	}
	return string(digits)
}

func TestInboundEvictionNeverDropsDeliveriesInsideTheirDedupWindow(t *testing.T) {
	client := &Client{cfg: Config{DedupTTL: time.Hour}}
	manager := newInboundManager(client)
	fillInbound(t, manager, "live", maxInboundEntries, time.Hour)

	if !manager.evictLocked() {
		t.Fatal("a cache exactly at the bound still has no need to evict")
	}
	// The new delivery has just been inserted, taking the cache over its bound.
	fillInbound(t, manager, "incoming", 1, time.Hour)
	if manager.evictLocked() {
		t.Fatal("a cache of unexpired entries must report that it has no room")
	}
	if len(manager.entries) != maxInboundEntries+1 {
		t.Fatalf("unexpired entries were dropped: have %d, want %d", len(manager.entries), maxInboundEntries+1)
	}
}

func TestInboundEvictionDropsExpiredEntriesOnly(t *testing.T) {
	client := &Client{cfg: Config{DedupTTL: time.Hour}}
	manager := newInboundManager(client)
	// Oldest half expired, newest half still inside the window.
	fillInbound(t, manager, "expired", maxInboundEntries/2, -time.Minute)
	expiredIDs := append([]string(nil), manager.order...)
	fillInbound(t, manager, "live", maxInboundEntries/2, time.Hour)

	if !manager.evictLocked() {
		t.Fatal("expired entries must free room inside the bound")
	}
	for _, deliveryID := range expiredIDs {
		if _, present := manager.entries[deliveryID]; present {
			t.Fatalf("expired entry %s was kept", deliveryID)
		}
	}
	if len(manager.entries) != maxInboundEntries/2 {
		t.Fatalf("live entries were touched: have %d, want %d", len(manager.entries), maxInboundEntries/2)
	}
}

func TestInboundEvictionKeepsRunningEntries(t *testing.T) {
	client := &Client{cfg: Config{DedupTTL: time.Hour}}
	manager := newInboundManager(client)
	fillInbound(t, manager, "expired", maxInboundEntries, -time.Minute) // all expired...
	manager.mu.Lock()
	// ...except the newest one, which is still running.
	running := manager.order[len(manager.order)-1]
	manager.entries[running] = &inboundEntry{
		deliveryID:     running,
		state:          entryRunning,
		dedupExpiresAt: time.Now().Add(-time.Minute),
	}
	manager.mu.Unlock()

	manager.evictLocked()
	if _, present := manager.entries[running]; !present {
		t.Fatal("a running entry must never be evicted")
	}
}

// TestInboundFullCacheRefusesNewDelivery covers the review requirement that Go
// matches Node: a cache full of unexpired deliveries refuses the new delivery and
// reports a local error instead of silently evicting dedup state.
func TestInboundFullCacheRefusesNewDelivery(t *testing.T) {
	client := &Client{
		cfg:       Config{DedupTTL: time.Hour},
		errSubs:   map[uint64]func(error){},
		nextSubID: 1,
	}
	var (
		mu       sync.Mutex
		reported []error
	)
	unsubscribe := client.OnError(func(err error) {
		mu.Lock()
		defer mu.Unlock()
		reported = append(reported, err)
	})
	defer unsubscribe()

	manager := newInboundManager(client)
	handled := 0
	client.handlerMu.Lock()
	client.messageHandler = func(context.Context, RelayMessage) error {
		handled++
		return nil
	}
	client.handlerMu.Unlock()

	fillInbound(t, manager, "live", maxInboundEntries, time.Hour)

	frame, decodeErr := decodeFrame(asyncDeliveryRaw("new-delivery"), DirectionInbound)
	if decodeErr != nil {
		t.Fatalf("build delivery frame: %v", decodeErr)
	}
	manager.handleDelivery(&activeConn{sessionID: "sess-1"}, frame)

	if handled != 0 {
		t.Fatal("a refused delivery must not reach the handler")
	}
	mu.Lock()
	defer mu.Unlock()
	if len(reported) == 0 {
		t.Fatal("a refused delivery must be reported as a local error")
	}
	var relayErr *RelayError
	if !errors.As(reported[len(reported)-1], &relayErr) {
		t.Fatalf("reported error is not a RelayError: %v", reported[len(reported)-1])
	}
	if relayErr.Code != CodeBusy {
		t.Fatalf("expected BUSY, got %s", relayErr.Code)
	}
	if _, present := manager.entries["new-delivery"]; present {
		t.Fatal("a refused delivery must not stay in the cache")
	}
}

// asyncDeliveryRaw builds a minimal async delivery frame with the required
// immutable fields, so the refusal path is exercised through the real decoder.
func asyncDeliveryRaw(deliveryID string) []byte {
	return []byte(`{"version":1,"type":"delivery","requestId":"req-` + deliveryID + `",` +
		`"senderUserId":"human-1","targetUserId":"agi-1","groupId":"rlg_x",` +
		`"deliveryId":"` + deliveryID + `","acceptedAt":1790000000000,"mode":"async",` +
		`"issuedAt":1790000000000,"dedupEpoch":"epoch-1","data":null}`)
}
