package relay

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

	"nhooyr.io/websocket"
)

func newFencePeer(t *testing.T) *fakePeer {
	p := newFakePeer(t)
	p.deliveryDedupMode = deliveryDedupServerOnce
	p.requestFenceMode = requestFenceSessionSeq
	return p
}

func TestRequestFenceConcurrentSequenceMatchesWireEnqueue(t *testing.T) {
	peer := newFencePeer(t)
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	const workers, each = 16, 100
	var wg sync.WaitGroup
	failures := make(chan error, workers)
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < each; i++ {
				pad := "x"
				if w%2 == 0 {
					pad = strings.Repeat("x", 32<<10)
				}
				data, _ := json.Marshal(map[string]any{"index": i, "pad": pad})
				_, err := c.Send(context.Background(), SendOptions{RequestID: fmt.Sprintf("order-%d-%d", w, i), TargetUserID: "desktop", Data: data})
				if err != nil {
					failures <- err
					return
				}
			}
		}(worker)
	}
	wg.Wait()
	close(failures)
	for err := range failures {
		t.Fatal(err)
	}
	frames := peer.framesOfType(frameRequest)
	if len(frames) != workers*each {
		t.Fatalf("frames=%d", len(frames))
	}
	c.mu.Lock()
	sid := c.conn.sessionID
	c.mu.Unlock()
	for i, recorded := range frames {
		fence, err := recorded.f.parseRequestFence()
		if err != nil || fence == nil || fence.SessionID != sid || fence.Sequence != int64(i+1) {
			t.Fatalf("wire frame %d has wrong fence: %v %v", i, fence, err)
		}
	}
}

// sem-request-fence-old-session-query-only：重连只保持旧meta重试，不换成新SID/seq。
func TestRequestFenceUnknownRetryRetainsOriginalAcrossReconnect(t *testing.T) {
	peer := newFencePeer(t)
	peer.suppressAck = true
	c := newTestClient(t, peer, "human", testClientOptions{acceptTimeout: 20 * time.Millisecond})
	connectClient(t, c)
	_, err := c.Send(context.Background(), SendOptions{RequestID: "unknown-fenced", TargetUserID: "desktop", Data: json.RawMessage(`{"value":1}`)})
	var relayErr *RelayError
	if !errors.As(err, &relayErr) || relayErr.RetryEnvelope == nil || relayErr.RetryEnvelope.RequestFence == nil {
		t.Fatal("unknown result lost internal requestFence")
	}
	frozen := *relayErr.RetryEnvelope
	originalFence := *frozen.RequestFence
	peer.mu.Lock()
	peer.suppressAck = false
	peer.mu.Unlock()
	old := peer.connFor("human")
	old.closeNow()
	if !waitFor(t, 3*time.Second, func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.conn != nil && c.conn.sessionID != "" && c.conn.sessionID != originalFence.SessionID
	}) {
		t.Fatal("did not reconnect")
	}
	if _, err := c.Retry(context.Background(), frozen); err != nil {
		t.Fatal(err)
	}
	frames := peer.framesOfType(frameRequest)
	if len(frames) != 2 {
		t.Fatalf("retry frames=%d", len(frames))
	}
	replay, err2 := frames[1].f.parseRequestFence()
	if err2 != nil || replay == nil || *replay != originalFence {
		t.Fatalf("retry changed fence: %v %v", replay, err2)
	}
	issued, _ := frames[1].f.integer("issuedAt")
	epoch, _ := frames[1].f.text("dedupEpoch")
	if issued != frozen.IssuedAt || epoch != frozen.DedupEpoch {
		t.Fatal("retry changed immutable original timing")
	}
	receipt, err := c.Send(context.Background(), SendOptions{RequestID: "fresh-after-reconnect", TargetUserID: "desktop", Data: json.RawMessage(`null`)})
	if err != nil {
		t.Fatal(err)
	}
	newFence := receipt.RetryEnvelope.RequestFence
	if newFence == nil || newFence.SessionID == originalFence.SessionID || newFence.Sequence != 1 {
		t.Fatalf("new connection sequence did not restart: %v", newFence)
	}
}

// sem-request-fence-legacy-retry-query-only：旧保存数据不补fence，IM仅能查询原状态。
func TestRequestFenceSavedLegacyRetryDoesNotMintNewCredential(t *testing.T) {
	peer := newFencePeer(t)
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	env := RetryEnvelope{RequestID: "old-saved", TargetUserID: "desktop", Mode: ModeAsync, IssuedAt: 1790000000000, DedupEpoch: "old-epoch", Data: json.RawMessage(`{"legacy":true}`)}
	if _, err := c.Retry(context.Background(), env); err != nil {
		t.Fatal(err)
	}
	frames := peer.framesOfType(frameRequest)
	if len(frames) != 1 || frames[0].f.has("requestFence") {
		t.Fatal("old retry was promoted to a new fenced request")
	}
	c.mu.Lock()
	seq := c.conn.requestSequence
	c.mu.Unlock()
	if seq != 0 {
		t.Fatalf("legacy retry consumed sequence=%d", seq)
	}
}

// sem-request-fence-no-downgrade：携带原fence的重试不能剥掉凭据发给旧服务端。
func TestRequestFenceRetryCannotDowngrade(t *testing.T) {
	peer := newFakePeer(t)
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	env := RetryEnvelope{RequestID: "saved-fenced", TargetUserID: "desktop", Mode: ModeAsync, IssuedAt: 1790000000000, DedupEpoch: "epoch", Data: json.RawMessage(`null`), RequestFence: &requestFence{SessionID: "old-sid", Sequence: 17}}
	_, err := c.Retry(context.Background(), env)
	var re *RelayError
	if !errors.As(err, &re) || re.Code != CodeUnsupportedVersion || re.RetryEnvelope == nil || re.RetryEnvelope.RequestFence == nil || re.RetryEnvelope.RequestFence.Sequence != 17 {
		t.Fatalf("wrong downgrade result: %v", err)
	}
	if peer.count(frameRequest) != 0 {
		t.Fatal("fenced retry reached unsupported server")
	}
}

// sem-request-fence-per-frame-legacy-isolation / sem-request-fence-receive-gc-boundary。
func TestRequestFenceLegacyFullCannotBlockProtectedDeliveries(t *testing.T) {
	c, gen, _ := onceTestManager(t, deliveryDedupServerOnce)
	fillInbound(t, c.inbound, "legacy-done", maxInboundEntries, time.Hour)
	var handled atomic.Int64
	c.messageHandler = func(context.Context, RelayMessage) error { handled.Add(1); return nil }
	f, err := decodeFrame(protectedDeliveryRaw("protected-new"), DirectionInbound)
	if err != nil {
		t.Fatal(err)
	}
	c.inbound.handleDelivery(gen, f)
	if !waitFor(t, time.Second, func() bool {
		c.inbound.mu.Lock()
		defer c.inbound.mu.Unlock()
		return c.inbound.entries["protected-new"] == nil
	}) {
		t.Fatal("protected record not retired")
	}
	c.inbound.mu.Lock()
	legacy := len(c.inbound.entries)
	c.inbound.mu.Unlock()
	if handled.Load() != 1 || legacy != maxInboundEntries {
		t.Fatalf("handled=%d legacy=%d", handled.Load(), legacy)
	}
	// 同一已协商连接的无fence来源仍不能放弃旧防重窗口。
	plain, _ := decodeFrame(asyncDeliveryRaw("legacy-overflow"), DirectionInbound)
	c.inbound.handleDelivery(gen, plain)
	if handled.Load() != 1 {
		t.Fatal("unprotected legacy delivery bypassed full dedup window")
	}
}

func TestRequestFenceDeliveryRequiresBothModesAndPerFrameProof(t *testing.T) {
	for _, tc := range []struct {
		name, deliveryMode, fenceMode string
		protected, wantForget         bool
	}{
		{"both-with-proof", deliveryDedupServerOnce, requestFenceSessionSeq, true, true},
		{"both-no-proof", deliveryDedupServerOnce, requestFenceSessionSeq, false, false},
		{"old-mode-only", deliveryDedupServerOnce, "", true, false},
		{"fence-mode-only", "", requestFenceSessionSeq, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, gen, _ := onceTestManager(t, tc.deliveryMode)
			gen.requestFenceMode = tc.fenceMode
			c.messageHandler = func(context.Context, RelayMessage) error { return nil }
			raw := asyncDeliveryRaw("boundary")
			if tc.protected {
				raw = protectedDeliveryRaw("boundary")
			}
			f, e := decodeFrame(raw, DirectionInbound)
			if e != nil {
				t.Fatal(e)
			}
			c.inbound.handleDelivery(gen, f)
			if !waitFor(t, time.Second, func() bool {
				c.inbound.mu.Lock()
				defer c.inbound.mu.Unlock()
				e := c.inbound.entries["boundary"]
				return e == nil || e.state == entryDone
			}) {
				t.Fatal("handler did not settle")
			}
			c.inbound.mu.Lock()
			entry := c.inbound.entries["boundary"]
			c.inbound.mu.Unlock()
			if (entry == nil) != tc.wantForget {
				t.Fatalf("forgot=%v want=%v", entry == nil, tc.wantForget)
			}
		})
	}
}

// sem-request-fence-immutable-business-hash：来源meta变更不改变现有业务语义指纹。
func TestRequestFenceDoesNotChangeBusinessFingerprint(t *testing.T) {
	plain, _ := decodeFrame(asyncDeliveryRaw("hash-stable"), DirectionInbound)
	protected, _ := decodeFrame(protectedDeliveryRaw("hash-stable"), DirectionInbound)
	a, _ := parseDeliveryFrame(plain)
	b, _ := parseDeliveryFrame(protected)
	hashA, e := deliveryHash(a)
	if e != nil {
		t.Fatal(e)
	}
	hashB, e := deliveryHash(b)
	if e != nil {
		t.Fatal(e)
	}
	if hashA != hashB {
		t.Fatal("internal fence changed business fingerprint")
	}
}

func TestRequestFenceModeLegacyFallbackOmitsBothCapabilities(t *testing.T) {
	peer := newFakePeer(t)
	var refused atomic.Int64
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		if !f.has("requestFenceMode") {
			if f.has("deliveryDedupMode") {
				t.Error("fallback retained unsafe old mode")
			}
			return false
		}
		refused.Add(1)
		raw, _ := json.Marshal(map[string]any{"version": 1, "type": "error", "error": map[string]any{"code": "PROTOCOL_ERROR", "message": "envelope-unknown-field: requestFenceMode"}, "data": nil})
		fc.sendBytes(raw)
		return true
	})
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	if refused.Load() != 1 {
		t.Fatalf("fallback attempts=%d", refused.Load())
	}
	c.mu.Lock()
	delivery, fence := c.conn.deliveryDedupMode, c.conn.requestFenceMode
	c.mu.Unlock()
	if delivery != "" || fence != "" {
		t.Fatal("legacy fallback retained mode")
	}
}

func TestRequestFenceMalformedWelcomeNeverDowngrades(t *testing.T) {
	for _, mode := range []any{nil, "unsupported_v2", true} {
		t.Run(fmt.Sprint(mode), func(t *testing.T) {
			peer := newFakePeer(t)
			peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("frameId")
				var fields map[string]any
				_ = json.Unmarshal(welcomeFrame(id, "bad-welcome", "human", peer.epoch), &fields)
				fields["requestFenceMode"] = mode
				raw, _ := json.Marshal(fields)
				_ = fc.ws.Write(fc.ctx, websocket.MessageText, raw)
				return true
			})
			c := newTestClient(t, peer, "human", testClientOptions{})
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			if err := c.Connect(ctx); err == nil {
				t.Fatal("malformed fence welcome accepted")
			}
			c.mu.Lock()
			legacy := c.legacyDedupHello
			c.mu.Unlock()
			if legacy {
				t.Fatal("malformed welcome triggered capability downgrade")
			}
			_ = c.Close()
		})
	}
}

func TestRequestFenceDuplicateCallCannotRemoveOriginalPending(t *testing.T) {
	peer := newFencePeer(t)
	peer.suppressAck = true
	c := newTestClient(t, peer, "human", testClientOptions{acceptTimeout: time.Second})
	connectClient(t, c)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.Send(ctx, SendOptions{RequestID: "same-active", TargetUserID: "desktop", Data: json.RawMessage(`null`)})
		done <- err
	}()
	if !waitFor(t, time.Second, func() bool { return peer.count(frameRequest) == 1 }) {
		t.Fatal("first request did not enqueue")
	}
	c.mu.Lock()
	original := c.pendingAsync["same-active"]
	c.mu.Unlock()
	_, err := c.Send(context.Background(), SendOptions{RequestID: "same-active", TargetUserID: "desktop", Data: json.RawMessage(`null`)})
	var re *RelayError
	if !errors.As(err, &re) || re.Code != CodeRequestConflict {
		t.Fatalf("duplicate result=%v", err)
	}
	c.mu.Lock()
	remaining := c.pendingAsync["same-active"]
	c.mu.Unlock()
	if original == nil || remaining != original {
		t.Fatal("rejected duplicate stole the original pending request")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("first request did not end")
	}
}

func TestRequestFenceSequenceExhaustionCannotReuseNumber(t *testing.T) {
	peer := newFencePeer(t)
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	c.mu.Lock()
	gen := c.conn
	c.mu.Unlock()
	gen.requestMu.Lock()
	gen.requestSequence = maxRequestFenceSequence
	gen.requestMu.Unlock()
	_, err := c.Send(context.Background(), SendOptions{RequestID: "sequence-exhausted", TargetUserID: "desktop", Data: json.RawMessage(`null`)})
	var re *RelayError
	if !errors.As(err, &re) || re.Code != CodeBusy {
		t.Fatalf("exhausted result=%v", err)
	}
	if peer.count(frameRequest) != 0 {
		t.Fatal("exhausted session reused or overflowed a sequence")
	}
}
