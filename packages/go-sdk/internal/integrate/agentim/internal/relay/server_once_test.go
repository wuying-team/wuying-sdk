package relay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"nhooyr.io/websocket"
)

// onceTestConn 只替换网络IO，真实解析、指纹、入站队列、业务调度和回收仍全部执行。
// 它不模拟 Kafka/Redis/IM 一次投递闸，不能作为十万条真实网络全链路证据。
type onceTestConn struct {
	written atomic.Int64
	onWrite func([]byte)
}

func (c *onceTestConn) Read(ctx context.Context) ([]byte, error) { <-ctx.Done(); return nil, ctx.Err() }
func (c *onceTestConn) Write(_ context.Context, b []byte) error {
	c.written.Add(1)
	if c.onWrite != nil {
		c.onWrite(b)
	}
	return nil
}
func (*onceTestConn) Ping(context.Context) error      { return nil }
func (*onceTestConn) CloseWithCode(int, string) error { return nil }

func onceTestManager(t *testing.T, mode string) (*Client, *activeConn, *onceTestConn) {
	t.Helper()
	cfg := DefaultConfig()
	cfg.Clock, cfg.IDs = realClock{}, uuidSource{}
	cfg.URL, cfg.PeerKind = "ws://127.0.0.1:1/relay/v1/ws", PeerKindDesktop
	c := &Client{cfg: cfg, errSubs: map[uint64]func(error){}}
	c.inbound = newInboundManager(c)
	ctx, cancel := context.WithCancel(context.Background())
	conn := &onceTestConn{}
	gen := &activeConn{client: c, ctx: ctx, cancel: cancel, conn: conn, sessionID: "once-session", authUserID: "agi-1", deliveryDedupMode: mode, requestFenceMode: requestFenceSessionSeq}
	gen.writer = newFrameWriter(conn, time.Second)
	go gen.writer.run(ctx)
	t.Cleanup(func() { cancel(); gen.writer.close(errors.New("test finished")) })
	return c, gen, conn
}

func waitOnceIdle(t *testing.T, m *inboundManager) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		m.mu.Lock()
		n := len(m.entries)
		m.mu.Unlock()
		if n == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("hot entries did not retire: %d", n)
		}
		runtime.Gosched()
	}
}

func TestServerOnceProcesses100000WithoutCompletedCapacity(t *testing.T) {
	c, gen, conn := onceTestManager(t, deliveryDedupServerOnce)
	var handled atomic.Int64
	c.messageHandler = func(context.Context, RelayMessage) error { handled.Add(1); return nil }
	var busy atomic.Int64
	c.OnError(func(e error) {
		var re *RelayError
		if errors.As(e, &re) && re.Code == CodeBusy {
			busy.Add(1)
		}
	})
	started := time.Now()
	const count = 100000
	// 每轮最多16个在途，避免压测自身超出真实在途容量；累计数量远大于1024。
	for start := 0; start < count; start += 16 {
		for i := start; i < start+16 && i < count; i++ {
			f, err := decodeFrame(protectedDeliveryRaw("once-"+itoaForTest(i)), DirectionInbound)
			if err != nil {
				t.Fatal(err)
			}
			c.inbound.handleDelivery(gen, f)
		}
		waitOnceIdle(t, c.inbound)
		// delivery_release走真实有界写队列，等上一轮写完再进入下一批。
		deadline := time.Now().Add(time.Second)
		want := int64(start + 16)
		if want > count {
			want = count
		}
		for conn.written.Load() < want {
			if time.Now().After(deadline) {
				t.Fatal("writer did not drain")
			}
			runtime.Gosched()
		}
	}
	if handled.Load() != count || busy.Load() != 0 {
		t.Fatalf("handled=%d busy=%d", handled.Load(), busy.Load())
	}
	c.inbound.mu.Lock()
	remaining, order := len(c.inbound.entries), len(c.inbound.order)
	c.inbound.mu.Unlock()
	if remaining != 0 || order != 0 {
		t.Fatalf("historical memory retained: entries=%d order=%d", remaining, order)
	}
	elapsed := time.Since(started)
	t.Logf("scope=real_inbound_pipeline_fake_transport count=%d busy=0 elapsed=%s throughput=%.1f/s hot_entries=%d history_order=%d", count, elapsed, float64(count)/elapsed.Seconds(), remaining, order)
}

func TestServerOnceNegotiatesAndLegacyWelcomeStaysLegacy(t *testing.T) {
	for _, mode := range []string{"", deliveryDedupServerOnce} {
		t.Run("mode="+mode, func(t *testing.T) {
			peer := newFakePeer(t)
			peer.deliveryDedupMode = mode
			c := newTestClient(t, peer, "desktop", testClientOptions{})
			connectClient(t, c)
			c.mu.Lock()
			got := c.conn.deliveryDedupMode
			c.mu.Unlock()
			if got != mode {
				t.Fatalf("mode=%q want=%q", got, mode)
			}
			hello := peer.framesOfType(frameHello)[0].f
			if value, _, _ := hello.optText("deliveryDedupMode"); value != deliveryDedupServerOnce {
				t.Fatalf("hello mode=%q", value)
			}
		})
	}
}

func TestServerOnceLegacyStrictHelloRetriesOnce(t *testing.T) {
	peer := newFakePeer(t)
	var refused atomic.Int64
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		if !f.has("deliveryDedupMode") {
			return false
		}
		refused.Add(1)
		frameID, _ := f.text("frameId")
		raw, _ := json.Marshal(map[string]any{"version": 1, "type": "error", "frameId": frameID, "error": map[string]any{"code": "PROTOCOL_ERROR", "message": "frame-field-unknown: deliveryDedupMode"}, "data": nil})
		fc.sendBytes(raw)
		return true
	})
	c := newTestClient(t, peer, "desktop", testClientOptions{})
	connectClient(t, c)
	if refused.Load() != 1 {
		t.Fatalf("fallback attempts=%d", refused.Load())
	}
	c.mu.Lock()
	mode := c.conn.deliveryDedupMode
	c.mu.Unlock()
	if mode != "" {
		t.Fatal("legacy server enabled new retirement")
	}
}

func TestServerOnceKeepsRunningDuplicateAndConflict(t *testing.T) {
	c, gen, _ := onceTestManager(t, deliveryDedupServerOnce)
	entered, finish := make(chan struct{}), make(chan struct{})
	var handled atomic.Int64
	c.messageHandler = func(context.Context, RelayMessage) error { handled.Add(1); close(entered); <-finish; return nil }
	raw := protectedDeliveryRaw("dup")
	f, err := decodeFrame(raw, DirectionInbound)
	if err != nil {
		t.Fatal(err)
	}
	c.inbound.handleDelivery(gen, f)
	<-entered
	c.inbound.handleDelivery(gen, f)
	conflict, _ := decodeFrame([]byte(strings.Replace(string(raw), `"data":null`, `"data":{"changed":true}`, 1)), DirectionInbound)
	c.inbound.handleDelivery(gen, conflict)
	if handled.Load() != 1 {
		t.Fatalf("handler called=%d", handled.Load())
	}
	close(finish)
	waitOnceIdle(t, c.inbound)
}

func TestServerOnceResponseAckLossNeverReinvokesHandler(t *testing.T) {
	peer := newFakePeer(t)
	peer.deliveryDedupMode = deliveryDedupServerOnce
	peer.requestFenceMode = requestFenceSessionSeq
	peer.suppressResponseAck = true
	c := newTestClient(t, peer, "desktop", testClientOptions{})
	c.cfg.ResponseAckWait = 10 * time.Millisecond
	c.cfg.ResponseAckRetries = 1
	var handled atomic.Int64
	c.OnRequest(func(context.Context, RelayRequest) (json.RawMessage, error) {
		handled.Add(1)
		return json.RawMessage(`true`), nil
	})
	connectClient(t, c)
	c.mu.Lock()
	gen := c.conn
	c.mu.Unlock()
	raw := []byte(strings.Replace(string(protectedDeliveryRaw("ack-loss")), `"mode":"async"`, `"mode":"sync","timeoutMs":30000,"timeoutPolicy":"continue","deadlineAt":1790000030000`, 1))
	f, err := decodeFrame(raw, DirectionInbound)
	if err != nil {
		t.Fatal(err)
	}
	c.inbound.handleDelivery(gen, f)
	if !waitFor(t, time.Second, func() bool { return peer.count(frameResponse) >= 1 }) {
		t.Fatal("no response")
	}
	c.inbound.handleDelivery(gen, f) // ACK尚未确认，重复投递只能重发响应。
	waitOnceIdle(t, c.inbound)
	if handled.Load() != 1 {
		t.Fatalf("handler executed=%d", handled.Load())
	}
	if peer.count(frameResponse) < 2 {
		t.Fatal("same response was not retried")
	}
}

func TestServerOnceBusyRespondsAndReturnsCredit(t *testing.T) {
	c, gen, conn := onceTestManager(t, deliveryDedupServerOnce)
	for i := 0; i < cap(c.inbound.slots); i++ {
		c.inbound.slots <- struct{}{}
	}
	var response, release atomic.Int64
	conn.onWrite = func(raw []byte) {
		f, e := decodeFrame(raw, DirectionOutbound)
		if e != nil {
			t.Error(e)
			return
		}
		if f.Type == frameResponse {
			r, e := parseResponseFrame(f)
			if e != nil || r.Error == nil || r.Error.Code != CodeBusy {
				t.Errorf("invalid busy response %v %v", r, e)
			}
			response.Add(1)
		}
		if f.Type == frameDeliveryRelese {
			release.Add(1)
		}
	}
	raw := []byte(strings.Replace(string(protectedDeliveryRaw("busy")), `"mode":"async"`, `"mode":"sync","timeoutMs":30000,"timeoutPolicy":"continue","deadlineAt":1790000030000`, 1))
	f, err := decodeFrame(raw, DirectionInbound)
	if err != nil {
		t.Fatal(err)
	}
	c.inbound.handleDelivery(gen, f)
	if !waitFor(t, time.Second, func() bool { return response.Load() == 1 && release.Load() == 1 }) {
		t.Fatalf("response=%d release=%d", response.Load(), release.Load())
	}
	c.inbound.mu.Lock()
	n := len(c.inbound.entries)
	c.inbound.mu.Unlock()
	if n != 0 {
		t.Fatalf("refused entry retained: %d", n)
	}
}

// 同步累计验收保留真实响应编码、有界发送和 ACK 匹配，网络仍由受控 Transport 替代。
func TestServerOnceSyncProcesses100000WithAcknowledgements(t *testing.T) {
	c, gen, conn := onceTestManager(t, deliveryDedupServerOnce)
	var handled, acks atomic.Int64
	c.requestHandler = func(context.Context, RelayRequest) (json.RawMessage, error) {
		handled.Add(1)
		return json.RawMessage(`{"ok":true}`), nil
	}
	conn.onWrite = func(raw []byte) {
		f, e := decodeFrame(raw, DirectionOutbound)
		if e != nil {
			t.Error(e)
			return
		}
		if f.Type != frameResponse {
			return
		}
		delivery, _ := f.text("deliveryId")
		request, _ := f.text("requestId")
		ack, e := decodeFrame(responseAckFrame(delivery, request), DirectionInbound)
		if e != nil {
			t.Error(e)
			return
		}
		c.inbound.handleResponseAck(ack)
		acks.Add(1)
	}
	const count = 100000
	started := time.Now()
	for start := 0; start < count; start += 16 {
		for i := start; i < start+16 && i < count; i++ {
			raw := strings.Replace(string(protectedDeliveryRaw("sync-"+itoaForTest(i))), `"mode":"async"`, `"mode":"sync","timeoutMs":30000,"timeoutPolicy":"continue","deadlineAt":1790000030000`, 1)
			f, e := decodeFrame([]byte(raw), DirectionInbound)
			if e != nil {
				t.Fatal(e)
			}
			c.inbound.handleDelivery(gen, f)
		}
		waitOnceIdle(t, c.inbound)
	}
	if handled.Load() != count || acks.Load() != count {
		t.Fatalf("handled=%d acks=%d", handled.Load(), acks.Load())
	}
	elapsed := time.Since(started)
	t.Logf("scope=real_sync_pipeline_fake_transport count=%d acks=%d elapsed=%s throughput=%.1f/s", count, acks.Load(), elapsed, float64(count)/elapsed.Seconds())
}

// 短暂完成登记失败保留磁盘 pending，但不能锁死新模式的热容量。
type onceFailCompletionStore struct {
	*testDedupStore
	failCompletion atomic.Bool
}

func (s *onceFailCompletionStore) CompleteRelayDelivery(ctx context.Context, key string, r DedupRecord) error {
	if s.failCompletion.Load() {
		return errors.New("completion store unavailable")
	}
	return s.testDedupStore.CompleteRelayDelivery(ctx, key, r)
}

func TestServerOncePersistentCompletionFailureRecoversWithoutBlocking(t *testing.T) {
	c, gen, conn := onceTestManager(t, deliveryDedupServerOnce)
	c.cfg.InboundCapacity = 2
	store := &onceFailCompletionStore{testDedupStore: &testDedupStore{rows: map[string]DedupRecord{}}}
	store.failCompletion.Store(true)
	c.cfg.DedupStore = store
	var handled atomic.Int64
	c.messageHandler = func(context.Context, RelayMessage) error { handled.Add(1); return nil }
	deliver := func(id string) {
		f, e := decodeFrame(protectedDeliveryRaw(id), DirectionInbound)
		if e != nil {
			t.Fatal(e)
		}
		c.inbound.handleDelivery(gen, f)
	}
	// 失败次数达到并超过容量，逐条完成后不留永久占位。
	for i := 0; i < 4; i++ {
		deliver("store-fail-" + itoaForTest(i))
		waitOnceIdle(t, c.inbound)
	}
	if handled.Load() != 4 {
		t.Fatalf("handled before recovery=%d", handled.Load())
	}
	store.mu.Lock()
	if len(store.rows) != 4 {
		t.Fatalf("pending rows=%d", len(store.rows))
	}
	for _, row := range store.rows {
		if row.Completed {
			t.Fatal("failed completion fabricated a terminal record")
		}
	}
	store.mu.Unlock()
	store.failCompletion.Store(false)
	deliver("after-recovery")
	waitOnceIdle(t, c.inbound)
	if handled.Load() != 5 {
		t.Fatalf("new work did not recover: handled=%d", handled.Load())
	}
	beforeRelease := conn.written.Load()
	deliver("store-fail-0")
	waitOnceIdle(t, c.inbound)
	if handled.Load() != 5 {
		t.Fatal("pending old business was executed twice")
	}
	if !waitFor(t, time.Second, func() bool { return conn.written.Load() > beforeRelease }) {
		t.Fatal("suppressed pending delivery did not return credit")
	}
	store.mu.Lock()
	defer store.mu.Unlock()
	old := store.rows[dedupKey(gen.authUserID, "human-1", "store-fail-0")]
	if old.Completed || old.ClaimID == "" {
		t.Fatal("uncertain durable claim was deleted or falsely completed")
	}
}

func TestServerOnceDurableClaimFailureReturnsCreditAndRecovers(t *testing.T) {
	c, gen, conn := onceTestManager(t, deliveryDedupServerOnce)
	store := &testDedupStore{rows: map[string]DedupRecord{}, fail: true}
	c.cfg.DedupStore = store
	var handled atomic.Int64
	c.messageHandler = func(context.Context, RelayMessage) error { handled.Add(1); return nil }
	f, e := decodeFrame(protectedDeliveryRaw("claim-failed"), DirectionInbound)
	if e != nil {
		t.Fatal(e)
	}
	c.inbound.handleDelivery(gen, f)
	waitOnceIdle(t, c.inbound)
	if handled.Load() != 0 {
		t.Fatal("handler ran without durable claim")
	}
	if !waitFor(t, time.Second, func() bool { return conn.written.Load() == 1 }) {
		t.Fatal("claim failure did not release its credit")
	}
	store.mu.Lock()
	store.fail = false
	store.mu.Unlock()
	next, _ := decodeFrame(protectedDeliveryRaw("claim-recovered"), DirectionInbound)
	c.inbound.handleDelivery(gen, next)
	waitOnceIdle(t, c.inbound)
	if handled.Load() != 1 {
		t.Fatal("new work did not recover after claim store recovered")
	}
}

func TestServerOnceResponseAckMustMatchRequestAndSession(t *testing.T) {
	c, gen, conn := onceTestManager(t, deliveryDedupServerOnce)
	c.requestHandler = func(context.Context, RelayRequest) (json.RawMessage, error) { return json.RawMessage(`true`), nil }
	sent := make(chan struct{}, 1)
	conn.onWrite = func(raw []byte) {
		f, e := decodeFrame(raw, DirectionOutbound)
		if e == nil && f.Type == frameResponse {
			select {
			case sent <- struct{}{}:
			default:
			}
		}
	}
	raw := []byte(strings.Replace(string(protectedDeliveryRaw("ack-identity")), `"mode":"async"`, `"mode":"sync","timeoutMs":30000,"timeoutPolicy":"continue","deadlineAt":1790000030000`, 1))
	f, e := decodeFrame(raw, DirectionInbound)
	if e != nil {
		t.Fatal(e)
	}
	c.inbound.handleDelivery(gen, f)
	select {
	case <-sent:
	case <-time.After(time.Second):
		t.Fatal("no response")
	}
	wrongRequest, _ := decodeFrame(responseAckFrame("ack-identity", "wrong-request"), DirectionInbound)
	c.inbound.handleResponseAck(wrongRequest, gen)
	valid, _ := decodeFrame(responseAckFrame("ack-identity", "req-ack-identity"), DirectionInbound)
	c.inbound.handleResponseAck(valid, &activeConn{sessionID: "old-session"})
	c.inbound.mu.Lock()
	entry := c.inbound.entries["ack-identity"]
	queued := 0
	if entry != nil {
		queued = len(entry.ackCh)
	}
	c.inbound.mu.Unlock()
	if entry == nil || queued != 0 {
		t.Fatal("invalid ack released frozen delivery")
	}
	c.inbound.handleResponseAck(valid, gen)
	waitOnceIdle(t, c.inbound)
}

func TestServerOnceMalformedWelcomeNeverDowngrades(t *testing.T) {
	for _, mode := range []any{nil, "unsupported_v2", true} {
		t.Run(fmt.Sprint(mode), func(t *testing.T) {
			peer := newFakePeer(t)
			peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
				id, _ := f.text("frameId")
				var fields map[string]any
				_ = json.Unmarshal(welcomeFrame(id, "bad-welcome", "desktop", peer.epoch), &fields)
				fields["deliveryDedupMode"] = mode
				raw, _ := json.Marshal(fields)
				// 故意绕过 fake sendBytes 的合法性断言，发送非法 welcome 给真实客户端。
				_ = fc.ws.Write(fc.ctx, websocket.MessageText, raw)
				return true
			})
			c := newTestClient(t, peer, "desktop", testClientOptions{})
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			err := c.Connect(ctx)
			if err == nil {
				t.Fatal("malformed welcome was accepted")
			}
			c.mu.Lock()
			legacy := c.legacyDedupHello
			c.mu.Unlock()
			if legacy {
				t.Fatal("local welcome decode error triggered legacy downgrade")
			}
			_ = c.Close()
		})
	}
}

func TestServerOnceLegacyRealUnknownEnvelopeWithoutFrameID(t *testing.T) {
	peer := newFakePeer(t)
	var refused atomic.Int64
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		if !f.has("deliveryDedupMode") {
			return false
		}
		refused.Add(1)
		raw, _ := json.Marshal(map[string]any{"version": 1, "type": "error", "error": map[string]any{"code": "PROTOCOL_ERROR", "message": "envelope-unknown-field: deliveryDedupMode"}, "data": nil})
		fc.sendBytes(raw)
		return true
	})
	c := newTestClient(t, peer, "desktop", testClientOptions{})
	connectClient(t, c)
	c.mu.Lock()
	legacy, mode := c.legacyDedupHello, c.conn.deliveryDedupMode
	c.mu.Unlock()
	if refused.Load() != 1 || !legacy || mode != "" {
		t.Fatalf("refused=%d legacy=%v mode=%q", refused.Load(), legacy, mode)
	}
}

func TestServerOnceConflictingHelloErrorFrameIDNeverDowngrades(t *testing.T) {
	peer := newFakePeer(t)
	peer.deliveryDedupMode = deliveryDedupServerOnce
	peer.requestFenceMode = requestFenceSessionSeq
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		raw, _ := json.Marshal(map[string]any{"version": 1, "type": "error", "frameId": "another-hello", "error": map[string]any{"code": "PROTOCOL_ERROR", "message": "envelope-unknown-field: deliveryDedupMode"}, "data": nil})
		fc.sendBytes(raw)
		return false // 随后发送匹配当前 hello 的有效 welcome。
	})
	c := newTestClient(t, peer, "desktop", testClientOptions{})
	connectClient(t, c)
	c.mu.Lock()
	legacy, mode := c.legacyDedupHello, c.conn.deliveryDedupMode
	c.mu.Unlock()
	if legacy || mode != deliveryDedupServerOnce {
		t.Fatalf("legacy=%v mode=%q", legacy, mode)
	}
}

// 来源凭据仅由测试IM构造；真实SDK接收端不自行补齐缺失凭据。
func protectedDeliveryRaw(id string) []byte {
	raw := asyncDeliveryRaw(id)
	return append(append(raw[:len(raw)-1:len(raw)-1], []byte(`,"requestFence":{"sessionId":"source-session","sequence":1}`)...), '}')
}
