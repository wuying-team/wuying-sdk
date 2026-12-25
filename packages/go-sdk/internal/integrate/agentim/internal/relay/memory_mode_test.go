package relay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func memoryWelcomeFrame(frameID, sessionID, userID, epoch, endpointID string, expiresAtMs int64, resumeToken string) []byte {
	now := time.Now().UnixMilli()
	b := newFrameBuilder(frameWelcome)
	b.str("frameId", frameID)
	b.str("sessionId", sessionID)
	b.str("userId", userID)
	b.integer("serverTime", now)
	b.str("dedupEpoch", epoch)
	b.str("deliveryDedupMode", deliveryDedupServerOnce)
	b.str("requestFenceMode", requestFenceSessionSeq)
	b.str("deliveryMode", memoryDeliveryMode)
	b.str("returnEndpointId", endpointID)
	b.integer("returnEndpointExpiresAt", expiresAtMs)
	b.str("resumeToken", resumeToken)
	b.rawField("limits", []byte(`{"dataBytes":10485760,"frameBytes":21233664,"maxSyncTimeoutMs":120000}`))
	b.null("data")
	raw, _ := b.finish()
	return raw
}

func TestResumeTokenByteLimit(t *testing.T) {
	multibyte := strings.Repeat("中", 682) + "ab"
	// 登录令牌与恢复令牌的上限独立，不能把 auth.token 一并缩到 2048 字节。
	credential := Credential{Token: strings.Repeat("a", 4096)}
	for _, test := range []struct {
		name    string
		token   string
		allowed bool
	}{
		{"ascii_limit", strings.Repeat("x", 2048), true},
		{"ascii_over", strings.Repeat("x", 2049), false},
		{"utf8_limit", multibyte, true},
		{"utf8_over", multibyte + "c", false},
	} {
		t.Run(test.name, func(t *testing.T) {
			hello, encodeErr := encodeHelloWithMemoryModes("hello", credential, PeerKindHuman, "instance", 4, 16,
				nil, deliveryDedupServerOnce, requestFenceSessionSeq, memoryDeliveryMode, test.token)
			if (encodeErr == nil) != test.allowed {
				t.Errorf("hello 编码结果不符，恢复令牌 %d 字节，错误 %v", len(test.token), encodeErr)
			}
			// 独立构造超限帧，避免编码器提前拒绝掩盖解码器的边界错误。
			if !test.allowed {
				hello = []byte(fmt.Sprintf(`{"version":1,"type":"hello","frameId":"f","auth":{"token":"a"},"peerKind":"human","clientInstanceId":"instance","requestFenceMode":"session_seq_v1","deliveryMode":"memory_wait_v1","resumeToken":%q,"data":null}`, test.token))
			}
			if _, err := decodeFrame(hello, DirectionOutbound); (err == nil) != test.allowed {
				t.Errorf("hello 校验结果不符，恢复令牌 %d 字节，错误 %v", len(test.token), err)
			}
			welcome := memoryWelcomeFrame("hello", "session", "human", "epoch", "endpoint", time.Now().Add(time.Minute).UnixMilli(), test.token)
			if _, err := decodeFrame(welcome, DirectionInbound); (err == nil) != test.allowed {
				t.Errorf("welcome 校验结果不符，恢复令牌 %d 字节，错误 %v", len(test.token), err)
			}
		})
	}
}

func TestMemoryModeProtocolValidation(t *testing.T) {
	now := time.Now().UnixMilli()
	validWelcome := memoryWelcomeFrame("f1", "s1", "human", "ep1", "ep-1", now+60_000, "private-tok")
	if _, err := decodeFrame(validWelcome, DirectionInbound); err != nil {
		t.Fatalf("valid memory welcome rejected: %v", err)
	}
	// 恢复字段不完整时不能建立可恢复的会话。
	badWelcome := strings.Replace(string(validWelcome), `"returnEndpointId":"ep-1",`, "", 1)
	if _, err := decodeFrame([]byte(badWelcome), DirectionInbound); err == nil {
		t.Fatal("memory welcome missing returnEndpointId must be rejected")
	}
	// 回复保留期限不能早于请求到期时间。
	goodQueued := []byte(`{"version":1,"type":"queued","requestId":"r1","requestExpiresAt":100,"replyExpiresAt":200,"dedupExpiresAt":300,"data":null}`)
	if _, err := decodeFrame(goodQueued, DirectionInbound); err != nil {
		t.Fatalf("valid queued frame rejected: %v", err)
	}
	badQueued := []byte(`{"version":1,"type":"queued","requestId":"r1","requestExpiresAt":300,"replyExpiresAt":200,"dedupExpiresAt":300,"data":null}`)
	if _, err := decodeFrame(badQueued, DirectionInbound); err == nil {
		t.Fatal("queued with requestExpiresAt > replyExpiresAt must be rejected")
	}
}

func TestMemoryModeNegotiationAndPrivacy(t *testing.T) {
	peer := newFakePeer(t)
	secretTok := "super-private-resume-token-xyz"
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		mode, ok, _ := f.optText("deliveryMode")
		if !ok || mode != memoryDeliveryMode {
			t.Errorf("expected deliveryMode=memory_wait_v1 in hello, got %q ok=%v", mode, ok)
		}
		fc.sendBytes(memoryWelcomeFrame(id, "sess-1", "human", peer.epoch, "ret-ep-1", time.Now().UnixMilli()+3600_000, secretTok))
		return true
	})
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	if c.DeliveryMode() != memoryDeliveryMode || c.ReturnEndpointID() != "ret-ep-1" {
		t.Fatalf("unexpected memory state: mode=%q ep=%q", c.DeliveryMode(), c.ReturnEndpointID())
	}
	// 用本地取消验证重试信封和错误文本都不会泄露恢复令牌。
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := c.Request(ctx, RequestOptions{
		SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"ping"}`)},
	})
	var re *RelayError
	if !errors.As(err, &re) {
		t.Fatalf("expected *RelayError, got %v", err)
	}
	if strings.Contains(re.Error(), secretTok) {
		t.Fatal("resumeToken leaked into RelayError.Error()")
	}
	rawEnv, _ := json.Marshal(re.RetryEnvelope)
	if strings.Contains(string(rawEnv), secretTok) {
		t.Fatal("resumeToken leaked into RetryEnvelope JSON")
	}
	if re.RetryEnvelope.DeliveryMode != memoryDeliveryMode || re.RetryEnvelope.ReturnEndpointID != "ret-ep-1" {
		t.Fatalf("unexpected RetryEnvelope route: %+v", re.RetryEnvelope)
	}
}

func TestMemoryModeLegacyDowngrade(t *testing.T) {
	t.Run("unknown_field_protocol_error", func(t *testing.T) {
		peer := newFakePeer(t)
		var hellos atomic.Int32
		peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
			id, _ := f.text("frameId")
			if hellos.Add(1) == 1 {
				b := newFrameBuilder(frameError)
				b.str("frameId", id)
				b.rawField("error", []byte(`{"code":"PROTOCOL_ERROR","message":"envelope-unknown-field: deliveryMode"}`))
				b.null("data")
				raw, _ := b.finish()
				fc.sendBytes(raw)
				return true
			}
			if f.has("deliveryMode") {
				t.Error("downgraded hello must omit deliveryMode")
			}
			fc.sendBytes(welcomeFrame(id, "s-leg", "human", peer.epoch))
			return true
		})
		c := newTestClient(t, peer, "human", testClientOptions{})
		connectClient(t, c)
		if c.DeliveryMode() != "" || hellos.Load() != 2 {
			t.Fatalf("expected clean downgrade after 2 hellos, mode=%q hellos=%d", c.DeliveryMode(), hellos.Load())
		}
	})

	t.Run("forbidden_negotiation_rejected", func(t *testing.T) {
		peer := newFakePeer(t)
		var hellos atomic.Int32
		peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
			id, _ := f.text("frameId")
			if hellos.Add(1) == 1 {
				b := newFrameBuilder(frameError)
				b.str("frameId", id)
				b.rawField("error", []byte(`{"code":"FORBIDDEN","message":"relay delivery mode negotiation rejected"}`))
				b.null("data")
				raw, _ := b.finish()
				fc.sendBytes(raw)
				return true
			}
			fc.sendBytes(welcomeFrame(id, "s-leg2", "human", peer.epoch))
			return true
		})
		c := newTestClient(t, peer, "human", testClientOptions{})
		connectClient(t, c)
		if c.DeliveryMode() != "" || hellos.Load() != 2 {
			t.Fatalf("expected clean downgrade on FORBIDDEN rejection, mode=%q hellos=%d", c.DeliveryMode(), hellos.Load())
		}
	})
}

func TestMemoryModeReconnectResumeZeroLossAndRejection(t *testing.T) {
	t.Run("mid_flight_queued_disconnect_and_resume", func(t *testing.T) {
		peer := newFakePeer(t)
		var mu sync.Mutex
		var conns []*fakeConn
		var sawResume atomic.Bool
		var savedReqID string
		queuedSent := make(chan struct{})

		peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
			id, _ := f.text("frameId")
			mu.Lock()
			conns = append(conns, fc)
			n := len(conns)
			mu.Unlock()
			if n == 2 {
				tok, ok, _ := f.optText("resumeToken")
				if !ok || tok != "tok-resume-1" {
					t.Errorf("reconnect hello missing resumeToken, got %q", tok)
				}
				sawResume.Store(true)
			}
			fc.sendBytes(memoryWelcomeFrame(id, "sess-"+string(rune('0'+n)), "human", peer.epoch, "ret-ep-keep", time.Now().UnixMilli()+3600_000, "tok-resume-1"))
			return true
		})
		peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
			reqID, _ := f.text("requestId")
			mu.Lock()
			savedReqID = reqID
			mu.Unlock()
			now := time.Now().UnixMilli()
			b := newFrameBuilder(frameQueued)
			b.str("requestId", reqID)
			b.integer("requestExpiresAt", now+10_000)
			b.integer("replyExpiresAt", now+20_000)
			b.integer("dedupExpiresAt", now+30_000)
			b.null("data")
			raw, _ := b.finish()
			fc.sendBytes(raw)
			close(queuedSent)
			return true
		})

		c := newTestClient(t, peer, "human", testClientOptions{})
		connectClient(t, c)

		done := make(chan struct {
			resp *Response
			err  error
		}, 1)
		go func() {
			r, err := c.Request(context.Background(), RequestOptions{
				SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"slow"}`)},
				Timeout:     10 * time.Second,
			})
			done <- struct {
				resp *Response
				err  error
			}{r, err}
		}()

		<-queuedSent
		// 请求仍在队列中时断开原连接。
		mu.Lock()
		first := conns[0]
		mu.Unlock()
		first.closeNow()

		if !waitFor(t, 5*time.Second, func() bool { return sawResume.Load() && c.State() == StateConnected }) {
			t.Fatal("client did not resume memory endpoint on reconnect")
		}
		if c.ReturnEndpointID() != "ret-ep-keep" {
			t.Fatalf("expected preserved endpoint ret-ep-keep, got %q", c.ReturnEndpointID())
		}
		mu.Lock()
		second := conns[1]
		reqID := savedReqID
		mu.Unlock()
		b := newFrameBuilder(frameResponse)
		b.str("requestId", reqID)
		b.str("deliveryId", "deliv-1")
		b.str("groupId", "rlg_test")
		b.str("senderUserId", "desktop")
		b.str("status", "completed")
		b.boolean("persisted", false)
		b.rawField("data", []byte(`{"ok":true,"resumed":true}`))
		raw, _ := b.finish()
		second.sendBytes(raw)

		res := <-done
		if res.err != nil || res.resp == nil || !strings.Contains(string(res.resp.Data), `"resumed":true`) {
			t.Fatalf("expected resumed response, got resp=%+v err=%v", res.resp, res.err)
		}
	})

	t.Run("resume_rejected_loses_endpoint_and_reconnects_fresh", func(t *testing.T) {
		peer := newFakePeer(t)
		var mu sync.Mutex
		var conns []*fakeConn
		peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
			id, _ := f.text("frameId")
			mu.Lock()
			conns = append(conns, fc)
			n := len(conns)
			mu.Unlock()
			if n == 2 {
				// 恢复被拒后，第三次握手必须清除旧端点和令牌。
				b := newFrameBuilder(frameError)
				b.str("frameId", id)
				b.rawField("error", []byte(`{"code":"FORBIDDEN","message":"relay delivery mode negotiation rejected"}`))
				b.null("data")
				raw, _ := b.finish()
				fc.sendBytes(raw)
				return true
			}
			ep := "ep-old"
			tok := "tok-old"
			if n >= 3 {
				if f.has("resumeToken") {
					t.Error("fresh reconnect after resume rejection must omit resumeToken")
				}
				ep = "ep-new"
				tok = "tok-new"
			}
			fc.sendBytes(memoryWelcomeFrame(id, "s-"+string(rune('0'+n)), "human", peer.epoch, ep, time.Now().UnixMilli()+3600_000, tok))
			return true
		})

		c := newTestClient(t, peer, "human", testClientOptions{})
		connectClient(t, c)
		reqErr := make(chan error, 1)
		go func() {
			_, err := c.Request(context.Background(), RequestOptions{
				SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"x"}`)},
				Timeout:     10 * time.Second,
			})
			reqErr <- err
		}()
		if !waitFor(t, 3*time.Second, func() bool { return len(peer.framesOfType(frameRequest)) == 1 }) {
			t.Fatal("request was not sent")
		}
		mu.Lock()
		first := conns[0]
		mu.Unlock()
		first.closeNow()

		err := <-reqErr
		assertRelayCode(t, err, CodeRequestStateLost)
		if !waitFor(t, 5*time.Second, func() bool { return c.State() == StateConnected && c.ReturnEndpointID() == "ep-new" }) {
			t.Fatalf("expected fresh reconnect with ep-new, state=%s ep=%q", c.State(), c.ReturnEndpointID())
		}
		// 端点改变后，旧信封重试必须返回 REQUEST_STATE_LOST。
		var re *RelayError
		errors.As(err, &re)
		_, rerr := c.Retry(context.Background(), *re.RetryEnvelope)
		assertRelayCode(t, rerr, CodeRequestStateLost)
	})
}

func TestMemoryModeEndpointRotationAfterExpiry(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		ep := fmt.Sprintf("ep-rot-%d", n)
		tok := fmt.Sprintf("tok-rot-%d", n)
		ttl := int64(120)
		if n > 1 {
			ttl = 3600_000
		}
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-rot-%d", n), "human", peer.epoch, ep, time.Now().UnixMilli()+ttl, tok))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		respRaw, _ := json.Marshal(map[string]any{
			"version": 1, "type": "response", "requestId": reqID,
			"deliveryId": "d-" + reqID, "groupId": "g-" + reqID,
			"senderUserId": "desktop", "status": "completed", "persisted": false,
			"data": map[string]any{"ok": true}, "error": nil,
		})
		fc.sendBytes(respRaw)
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	if hellos.Load() != 1 || c.ReturnEndpointID() != "ep-rot-1" {
		t.Fatalf("unexpected initial state: hellos=%d ep=%q", hellos.Load(), c.ReturnEndpointID())
	}

	// 等待首个端点的 120ms 有效期结束。
	time.Sleep(160 * time.Millisecond)

	for i := 1; i <= 2; i++ {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		resp, err := c.Request(ctx, RequestOptions{
			SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"rot"}`)},
			Timeout:     3 * time.Second,
		})
		cancel()
		if err != nil {
			t.Fatalf("post-expiry request %d failed: %v", i, err)
		}
		if string(resp.Data) != `{"ok":true}` {
			t.Fatalf("unexpected response data: %s", resp.Data)
		}
	}
	if hellos.Load() < 2 {
		t.Fatalf("expected endpoint rotation handshake (>=2), got %d", hellos.Load())
	}
	if c.ReturnEndpointID() == "ep-rot-1" {
		t.Fatalf("expected rotated endpoint != ep-rot-1, got %q", c.ReturnEndpointID())
	}
}

func TestMemoryModeQueuedBusinessDeadlineNoRace(t *testing.T) {
	peer := newFakePeer(t)
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.sendBytes(memoryWelcomeFrame(id, "s-qrace", "human", peer.epoch, "ep-qrace", time.Now().UnixMilli()+3600_000, "tok-qrace"))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		go func() {
			time.Sleep(5 * time.Millisecond)
			now := time.Now().UnixMilli()
			raw, _ := json.Marshal(map[string]any{
				"version": 1, "type": "queued", "requestId": reqID,
				"requestExpiresAt": now + 200,
				"replyExpiresAt":   now + 10_000, "dedupExpiresAt": now + 20_000,
				"data": nil,
			})
			fc.sendBytes(raw)
			time.Sleep(15 * time.Millisecond)
			respRaw, _ := json.Marshal(map[string]any{
				"version": 1, "type": "response", "requestId": reqID,
				"deliveryId": "d-qrace", "groupId": "g-qrace",
				"senderUserId": "desktop", "status": "completed", "persisted": false,
				"data": map[string]any{"ok": true}, "error": nil,
			})
			fc.sendBytes(respRaw)
		}()
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	resp, err := c.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"q"}`)},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	if string(resp.Data) != `{"ok":true}` {
		t.Fatalf("unexpected response: %s", resp.Data)
	}
}

func TestMemoryModeNearExpiryRotatesForAsyncAndShortContinueSync(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		ttl := int64(20_000) // 剩余 20s，短于服务端默认的 30s 回复窗口。
		if n > 1 {
			ttl = 3600_000
		}
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-near-%d", n), "human", peer.epoch, fmt.Sprintf("ep-near-%d", n), time.Now().UnixMilli()+ttl, fmt.Sprintf("tok-near-%d", n)))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		mode, _ := f.text("mode")
		if mode == string(ModeSync) {
			respRaw, _ := json.Marshal(map[string]any{
				"version": 1, "type": "response", "requestId": reqID,
				"deliveryId": "d-" + reqID, "groupId": "g-" + reqID,
				"senderUserId": "desktop", "status": "completed", "persisted": false,
				"data": map[string]any{"ok": true}, "error": nil,
			})
			fc.sendBytes(respRaw)
		}
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	// 异步请求需要完整的服务端回复窗口。
	if _, err := c.Send(context.Background(), SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"a"}`)}); err != nil {
		t.Fatalf("async send failed: %v", err)
	}
	if hellos.Load() < 2 {
		t.Fatalf("expected async Send to rotate near-expiry endpoint (20s < 30s), hellos=%d", hellos.Load())
	}
	// 即使客户端只等 2s，continue 策略也要为服务端保留完整回复窗口。
	hellos.Store(0)
	c2 := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c2)
	if _, err := c2.Request(context.Background(), RequestOptions{
		SendOptions:   SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"s"}`)},
		Timeout:       2 * time.Second,
		TimeoutPolicy: TimeoutPolicyContinue,
	}); err != nil {
		t.Fatalf("short continue sync Request failed: %v", err)
	}
	if hellos.Load() < 2 {
		t.Fatalf("expected 2s continue sync Request to rotate near-expiry endpoint, hellos=%d", hellos.Load())
	}
}

func TestMemoryModeRequestBroadcastRotatesAfterExpiry(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		ttl := int64(100)
		if n > 1 {
			ttl = 3600_000
		}
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-bc-%d", n), "desktop", peer.epoch, fmt.Sprintf("ep-bc-%d", n), time.Now().UnixMilli()+ttl, fmt.Sprintf("tok-bc-%d", n)))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		respRaw, _ := json.Marshal(map[string]any{
			"version": 1, "type": "response", "requestId": reqID,
			"deliveryId": "d-" + reqID, "groupId": "g-" + reqID,
			"senderUserId": "human", "status": "completed", "persisted": false,
			"data": map[string]any{"ok": true}, "error": nil,
		})
		fc.sendBytes(respRaw)
		return true
	})

	c := newTestClient(t, peer, "desktop", testClientOptions{peerKind: PeerKindDesktop})
	connectClient(t, c)
	time.Sleep(140 * time.Millisecond)

	resp, err := c.RequestBroadcast(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "human", Data: json.RawMessage(`{"op":"bc"}`)},
		Timeout:     3 * time.Second,
	})
	if err != nil {
		t.Fatalf("RequestBroadcast after expiry failed: %v", err)
	}
	if string(resp.Data) != `{"ok":true}` || hellos.Load() < 2 {
		t.Fatalf("unexpected broadcast rotation result: data=%s hellos=%d", resp.Data, hellos.Load())
	}
}

func TestMemoryModeRotationHandlesMidRotationResumeOfOldEndpoint(t *testing.T) {
	peer := newFakePeer(t)
	var mu sync.Mutex
	var conns []*fakeConn
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		mu.Lock()
		conns = append(conns, fc)
		mu.Unlock()
		tok, _, _ := f.optText("resumeToken")
		if n == 1 {
			fc.sendBytes(memoryWelcomeFrame(id, "s-m1", "human", peer.epoch, "ep-old", time.Now().UnixMilli()+150, "tok-old"))
			return true
		}
		if tok != "" {
			// 模拟轮换期间断线重连后恢复了旧端点。
			fc.sendBytes(memoryWelcomeFrame(id, "s-m-res", "human", peer.epoch, "ep-old", time.Now().UnixMilli()+100, "tok-old"))
			return true
		}
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-m-%d", n), "human", peer.epoch, "ep-brand-new", time.Now().UnixMilli()+3600_000, "tok-new"))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		respRaw, _ := json.Marshal(map[string]any{
			"version": 1, "type": "response", "requestId": reqID,
			"deliveryId": "d-" + reqID, "groupId": "g-" + reqID,
			"senderUserId": "desktop", "status": "completed", "persisted": false,
			"data": map[string]any{"ok": true}, "error": nil,
		})
		fc.sendBytes(respRaw)
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	time.Sleep(180 * time.Millisecond)

	// 主动断开首个连接，验证重连后使用新的端点。
	mu.Lock()
	first := conns[0]
	mu.Unlock()
	first.closeNow()
	// 服务端收到 hello 时，客户端还没处理 welcome，发送前必须等新连接完成握手。
	if !waitFor(t, 2*time.Second, func() bool { return hellos.Load() >= 2 && c.State() == StateConnected }) {
		t.Fatal("等待重连完成超时")
	}

	resp, err := c.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"after-res"}`)},
		Timeout:     3 * time.Second,
	})
	if err != nil {
		t.Fatalf("request after mid-rotation resume failed: %v", err)
	}
	if string(resp.Data) != `{"ok":true}` || c.ReturnEndpointID() != "ep-brand-new" {
		t.Fatalf("expected rotated ep-brand-new, got ep=%q data=%s", c.ReturnEndpointID(), resp.Data)
	}
}

func TestMemoryModeConcurrentSendDuringHandshakeNoRace(t *testing.T) {
	peer := newFakePeer(t)
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		time.Sleep(5 * time.Millisecond)
		fc.sendBytes(memoryWelcomeFrame(id, "s-race", "human", peer.epoch, "ep-race", time.Now().UnixMilli()+3600_000, "tok-race"))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	var wg sync.WaitGroup
	stop := make(chan struct{})
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
					_, _ = c.Send(context.Background(), SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"r"}`)})
					time.Sleep(time.Millisecond)
				}
			}
		}()
	}
	connectClient(t, c)
	time.Sleep(20 * time.Millisecond)
	close(stop)
	wg.Wait()
}

func TestMemoryModePreparedGenChangedRepreparesOnNewEndpoint(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	var mu sync.Mutex
	connEP := map[*fakeConn]string{}
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		ttl := int64(3600_000)
		ep := fmt.Sprintf("ep-prep-%d", n)
		mu.Lock()
		connEP[fc] = ep
		mu.Unlock()
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-prep-%d", n), "human", peer.epoch, ep, time.Now().UnixMilli()+ttl, fmt.Sprintf("tok-prep-%d", n)))
		return true
	})
	var seenEP string
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		mu.Lock()
		ep := connEP[fc]
		seenEP = ep
		mu.Unlock()
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		respRaw, _ := json.Marshal(map[string]any{
			"version": 1, "type": "response", "requestId": reqID,
			"deliveryId": "d-" + reqID, "groupId": "g-" + reqID,
			"senderUserId": "desktop", "status": "completed", "persisted": false,
			"data": map[string]any{"ep": ep}, "error": nil,
		})
		fc.sendBytes(respRaw)
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)

	// 在第一代连接完成编码，随后在发送前切换端点。
	o, perr := c.prepareOutbound(ModeSync, SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"prep"}`)}, 5*time.Second, TimeoutPolicyCancel, nil)
	if perr != nil {
		t.Fatal(perr)
	}
	if o.memoryEndpointID != "ep-prep-1" {
		t.Fatalf("expected ep-prep-1, got %q", o.memoryEndpointID)
	}
	c.mu.Lock()
	c.memory.expiresAt = time.Now().UnixMilli() - 10
	c.mu.Unlock()
	if err := c.ensureMemoryEndpointFresh(context.Background(), ModeSync, 5*time.Second, 5*time.Second); err != nil {
		t.Fatal(err)
	}
	// 过期连接准备的请求必须在入队前返回 errPreparedGenChanged。
	if _, rerr := c.runOutbound(context.Background(), o); !errors.Is(rerr, errPreparedGenChanged) {
		t.Fatalf("expected errPreparedGenChanged on stale preparedGen, got %v", rerr)
	}
	// 新请求可以在轮换后的连接上重新准备并发出。
	resp, err := c.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"prep-retry"}`)},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("expected Request to succeed on rotated ep-prep-2: %v", err)
	}
	mu.Lock()
	ep := seenEP
	mu.Unlock()
	if ep != "ep-prep-2" || !strings.Contains(string(resp.Data), "ep-prep-2") {
		t.Fatalf("expected ep-prep-2, got seenEP=%q data=%s", ep, resp.Data)
	}
}

func TestMemoryModeInvalidTimeoutRejectedWithoutRotation(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-inv-%d", n), "desktop", peer.epoch, fmt.Sprintf("ep-inv-%d", n), time.Now().UnixMilli()+3600_000, fmt.Sprintf("tok-inv-%d", n)))
		return true
	})

	c := newTestClient(t, peer, "desktop", testClientOptions{peerKind: PeerKindDesktop})
	connectClient(t, c)

	_, err := c.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "human", Data: json.RawMessage(`{"op":"bad"}`)},
		Timeout:     time.Hour,
	})
	assertRelayCode(t, err, CodeInvalidArgument)
	_, berr := c.RequestBroadcast(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "human", Data: json.RawMessage(`{"op":"bad-bc"}`)},
		Timeout:     time.Hour,
	})
	assertRelayCode(t, berr, CodeInvalidArgument)
	if hellos.Load() != 1 {
		t.Fatalf("invalid Timeout=1h triggered reconnects! hellos=%d, want 1", hellos.Load())
	}
}

func TestMemoryModeFreshEndpointTooShortStopsWithRequestExpired(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		// 新端点也只有 60s 有效期，无法覆盖异步和 continue 请求的 302s 预留窗口。
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-short-%d", n), "human", peer.epoch, fmt.Sprintf("ep-short-%d", n), time.Now().UnixMilli()+60_000, fmt.Sprintf("tok-short-%d", n)))
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)

	_, err := c.Send(context.Background(), SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"short"}`)})
	assertRelayCode(t, err, CodeRequestExpired)
	if hellos.Load() != 2 {
		t.Fatalf("expected exactly 2 hellos (initial + 1 failed rotation), got %d", hellos.Load())
	}
}

func TestMemoryModeRotationDeductsCallerWaitDeadline(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		if n > 1 {
			// 让轮换耗时超过调用方的 1s 超时限制。
			time.Sleep(1250 * time.Millisecond)
		}
		ttl := int64(20_000)
		if n > 1 {
			ttl = 3600_000
		}
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-dl-%d", n), "human", peer.epoch, fmt.Sprintf("ep-dl-%d", n), time.Now().UnixMilli()+ttl, fmt.Sprintf("tok-dl-%d", n)))
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	start := time.Now()
	_, err := c.Request(context.Background(), RequestOptions{
		SendOptions:   SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"dl"}`)},
		Timeout:       time.Second,
		TimeoutPolicy: TimeoutPolicyContinue,
	})
	elapsed := time.Since(start)
	assertRelayCode(t, err, CodeResponseTimeout)
	if elapsed > 1200*time.Millisecond {
		t.Fatalf("rotation wait ignored caller deadline: elapsed=%v", elapsed)
	}
}

func TestMemoryMode45sRemainingRotatesFor60sServerReplyWindow(t *testing.T) {
	peer := newFakePeer(t)
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		n := hellos.Add(1)
		ttl := int64(45_000) // 剩余 45s，短于服务端配置的 60s 回复窗口。
		if n > 1 {
			ttl = 3600_000
		}
		fc.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("s-45-%d", n), "human", peer.epoch, fmt.Sprintf("ep-45-%d", n), time.Now().UnixMilli()+ttl, fmt.Sprintf("tok-45-%d", n)))
		return true
	})
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		reqID, _ := f.text("requestId")
		fc.sendBytes(ackFrame(reqID, "g-"+reqID, time.Now().UnixMilli(), time.Now().UnixMilli()+60_000, false))
		mode, _ := f.text("mode")
		if mode == string(ModeSync) {
			respRaw, _ := json.Marshal(map[string]any{
				"version": 1, "type": "response", "requestId": reqID,
				"deliveryId": "d-" + reqID, "groupId": "g-" + reqID,
				"senderUserId": "desktop", "status": "completed", "persisted": false,
				"data": map[string]any{"ok": true}, "error": nil,
			})
			fc.sendBytes(respRaw)
		}
		return true
	})

	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	if _, err := c.Send(context.Background(), SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"a45"}`)}); err != nil {
		t.Fatalf("async Send with 45s remaining failed: %v", err)
	}
	if hellos.Load() < 2 {
		t.Fatalf("expected async Send to rotate with 45s remaining, hellos=%d", hellos.Load())
	}
	hellos.Store(0)
	c2 := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c2)
	if _, err := c2.Request(context.Background(), RequestOptions{
		SendOptions:   SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"s45"}`)},
		Timeout:       2 * time.Second,
		TimeoutPolicy: TimeoutPolicyContinue,
	}); err != nil {
		t.Fatalf("2s continue sync Request with 45s remaining failed: %v", err)
	}
	if hellos.Load() < 2 {
		t.Fatalf("expected 2s continue sync Request to rotate with 45s remaining, hellos=%d", hellos.Load())
	}
}

type rotationTestClock struct {
	realClock
	nowMillis atomic.Int64
}

func (clock *rotationTestClock) Now() time.Time {
	return time.UnixMilli(clock.nowMillis.Load())
}

func newRotatingTestClient(t *testing.T, rotationCost time.Duration) (*Client, *fakePeer) {
	t.Helper()
	peer := newFakePeer(t)
	clock := &rotationTestClock{}
	clock.nowMillis.Store(time.Now().UnixMilli())
	var hellos atomic.Int32
	peer.onFrame(frameHello, func(conn *fakeConn, hello *frame) bool {
		id, _ := hello.text("frameId")
		generation := hellos.Add(1)
		lifetime := time.Minute
		if generation > 1 {
			// 仅推进轮换耗时，不让测试依赖网络调度速度。
			clock.nowMillis.Add(rotationCost.Milliseconds())
			lifetime = time.Hour
		}
		conn.sendBytes(memoryWelcomeFrame(id, fmt.Sprintf("session-%d", generation), "human", peer.epoch,
			fmt.Sprintf("ep-%d", generation), time.Now().Add(lifetime).UnixMilli(), "token"))
		return true
	})
	client := newTestClient(t, peer, "human", testClientOptions{acceptTimeout: DefaultAcceptTimeout})
	client.cfg.Clock = clock
	connectClient(t, client)
	return client, peer
}

func TestMemoryModePreparedRetryRejectsRotatedEndpoint(t *testing.T) {
	client, peer := newRotatingTestClient(t, 0)
	peer.onFrame(frameRequest, func(conn *fakeConn, request *frame) bool {
		id, _ := request.text("requestId")
		conn.sendBytes(errorFrame("", id, "BUSY", "busy"))
		return true
	})
	ctx := context.Background()
	options := SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"retry"}`)}
	_, err := client.Request(ctx, RequestOptions{SendOptions: options, Timeout: time.Second})
	envelope := assertRelayCode(t, err, CodeBusy).RetryEnvelope
	if envelope == nil || envelope.ReturnEndpointID != "ep-1" {
		t.Fatal("首轮请求没有绑定原端点的重试信封")
	}
	options.RequestID = envelope.RequestID
	retry, prepareErr := client.prepareOutbound(envelope.Mode, options, envelope.Timeout, envelope.TimeoutPolicy, envelope)
	if prepareErr != nil {
		t.Fatal(prepareErr)
	}

	// 在重试完成编码、尚未入队时轮换。旧信封不能改绑到新端点。
	if rotateErr := client.ensureMemoryEndpointFresh(ctx, ModeAsync, 2*time.Minute, 3*time.Second); rotateErr != nil {
		t.Fatal(rotateErr)
	}
	if client.ReturnEndpointID() != "ep-2" {
		t.Fatal("重试前未完成端点轮换")
	}
	_, retryErr := client.runOutbound(ctx, retry)
	if retry.enqueued || peer.count(frameRequest) != 1 {
		t.Fatal("旧端点的重试请求已发往新端点")
	}
	assertRelayCode(t, retryErr, CodeRequestStateLost)
}

func TestMemoryModePreparedRetryAllowsResumedEndpoint(t *testing.T) {
	peer := newFakePeer(t)
	var connections atomic.Int32
	peer.onFrame(frameHello, func(conn *fakeConn, hello *frame) bool {
		frameID, _ := hello.text("frameId")
		generation := connections.Add(1)
		if generation > 1 && !hello.has("resumeToken") {
			t.Error("重连时未请求恢复原端点")
		}
		conn.sendBytes(memoryWelcomeFrame(frameID, fmt.Sprintf("session-%d", generation), "human",
			peer.epoch, "same-endpoint", time.Now().Add(time.Hour).UnixMilli(), "token"))
		return true
	})
	peer.onFrame(frameRequest, func(conn *fakeConn, request *frame) bool {
		id, _ := request.text("requestId")
		now := peer.serverNow()
		conn.sendBytes(ackFrame(id, "group", now, now+60000, false))
		return true
	})
	client := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, client)
	options := SendOptions{RequestID: "resume-retry", TargetUserID: "desktop", Data: json.RawMessage(`{"op":"retry"}`)}
	receipt, err := client.Send(context.Background(), options)
	if err != nil {
		t.Fatal(err)
	}
	retry, prepareErr := client.prepareOutbound(ModeAsync, options, 0, "", receipt.RetryEnvelope)
	if prepareErr != nil {
		t.Fatal(prepareErr)
	}
	peer.lastConn().closeNow()
	if !waitFor(t, 3*time.Second, func() bool {
		current, err := client.checkUsable()
		return err == nil && current != retry.preparedGen
	}) {
		t.Fatal("未在新连接上恢复原端点")
	}
	if _, err := client.runOutbound(context.Background(), retry); err != nil {
		t.Fatal(err)
	}
	frames := peer.framesOfType(frameRequest)
	if len(frames) != 2 || frames[0].conn == frames[1].conn {
		t.Fatal("重试应在恢复原端点的新连接上发出")
	}
	// 首次发送在分序后追加 requestFence，重试直接编码冻结值，字段顺序可能不同。
	var original, replay map[string]any
	if json.Unmarshal(frames[0].raw, &original) != nil || json.Unmarshal(frames[1].raw, &replay) != nil || !reflect.DeepEqual(original, replay) {
		t.Fatal("恢复原端点后重试改变了请求内容")
	}
}

func TestMemoryModeExpiredBeforeEnqueue(t *testing.T) {
	client, peer := newRotatingTestClient(t, 0)
	for _, test := range []struct {
		mode Mode
		code ErrorCode
	}{
		{ModeSync, CodeResponseTimeout},
		{ModeAsync, CodeAcceptTimeout},
	} {
		t.Run(string(test.mode), func(t *testing.T) {
			options := SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"expired"}`)}
			prepared, err := client.prepareOutbound(test.mode, options, time.Second, TimeoutPolicyCancel, nil)
			if err != nil {
				t.Fatal(err)
			}
			// 模拟编码用完轮换后的剩余预算。
			prepared.rootDeadline = client.cfg.Clock.Now().Add(-time.Millisecond)
			_, sendErr := client.runOutbound(context.Background(), prepared)
			if prepared.enqueued || peer.count(frameRequest) != 0 {
				t.Fatal("已超时的请求仍进入发送队列")
			}
			timeout := assertRelayCode(t, sendErr, test.code)
			if timeout.Acceptance != AcceptanceNotAccepted || timeout.Execution != ExecutionNotStarted {
				t.Fatal("过期请求未出队，应返回未受理、未执行")
			}
		})
	}
}

func TestMemoryModeAsyncRotationDeductsAcceptTimeout(t *testing.T) {
	client, peer := newRotatingTestClient(t, DefaultAcceptTimeout-50*time.Millisecond)
	// 不发 queued 或 ACK，客户端只能使用轮换剩余的 50ms。
	peer.onFrame(frameRequest, func(*fakeConn, *frame) bool { return true })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, err := client.Send(ctx, SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"wait"}`)})
	assertRelayCode(t, err, CodeAcceptTimeout)
	if client.ReturnEndpointID() != "ep-2" || !waitFor(t, time.Second, func() bool { return peer.count(frameRequest) == 1 }) {
		t.Fatal("轮换后未在新端点发送一次请求")
	}
}

func TestMemoryModeRequestExpiresInWriterQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	conn := &timingConn{TransportConn: &onceTestConn{}, entered: make(chan string, 2), release: make(chan error, 2)}
	writer := newFrameWriter(conn, 0)
	client := newTestClient(t, newFakePeer(t), "human", testClientOptions{acceptTimeout: 100 * time.Millisecond})
	client.supCtx = ctx
	client.state = StateConnected
	client.memory = memorySession{endpoint: "ep", expiresAt: time.Now().Add(time.Hour).UnixMilli()}
	client.conn = &activeConn{
		client: client, ctx: ctx, cancel: cancel, conn: conn, writer: writer,
		dedupEpoch: "epoch", deliveryMode: memoryDeliveryMode, returnEndpointID: "ep",
	}
	go writer.run(ctx)
	if _, err := writer.enqueue([]byte("first"), false, false); err != nil {
		t.Fatal(err)
	}
	select {
	case <-conn.entered:
	case <-ctx.Done():
		t.Fatal("首帧没有开始写入")
	}

	started := time.Now()
	_, err := client.Send(ctx, SendOptions{TargetUserID: "desktop", Data: json.RawMessage(`{"op":"queued"}`)})
	elapsed := time.Since(started)
	timeout := assertRelayCode(t, err, CodeAcceptTimeout)
	if timeout.Acceptance != AcceptanceNotAccepted || elapsed < client.cfg.AcceptTimeout || elapsed > time.Second {
		t.Fatalf("排队超时应在写出前返回未受理，耗时 %v，错误 %v", elapsed, err)
	}
	// 同一普通队列中的尾帧越过失效请求后才能开始写入。
	if _, err := writer.enqueue([]byte("last"), false, false); err != nil {
		t.Fatal(err)
	}
	conn.release <- nil
	select {
	case next := <-conn.entered:
		if next != "last" {
			t.Fatal("首帧解除阻塞后仍写出了过期请求")
		}
		conn.release <- nil
	case <-ctx.Done():
		t.Fatal("过期请求阻塞了后续写入")
	}
}
