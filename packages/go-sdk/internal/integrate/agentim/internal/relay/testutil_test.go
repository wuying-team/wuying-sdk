package relay

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"nhooyr.io/websocket"
)

// fakePeer is an offline relay service used by the package tests. It speaks
// the same frozen protocol through the strict decoder and can be scripted per
// frame type. It never touches the network outside httptest.
type fakePeer struct {
	t   *testing.T
	srv *httptest.Server

	mu         sync.Mutex
	conns      []*fakeConn
	frames     []recordedFrame
	hooks      map[string]func(*fakeConn, *frame) bool
	users      map[string]*fakeConn
	requests   map[string]*fakeConn // (userID, requestId) -> origin connection
	deliverer  map[string]*fakeConn // deliveryId -> origin connection
	counts     map[string]int
	sentCount  map[string]int
	sentFrames []recordedFrame

	suppressAck         bool
	suppressDelivery    bool
	suppressResponseAck bool
	suppressWelcome     bool

	// 测试默认仍模拟旧服务端，只有专项用例才协商一次投递能力。
	deliveryDedupMode string
	requestFenceMode  string
	epoch             string
	seq               int
}

type recordedFrame struct {
	conn *fakeConn
	f    *frame
	raw  []byte
}

type fakeConn struct {
	peer   *fakePeer
	ws     *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc
	userID string
}

func newFakePeer(t *testing.T) *fakePeer {
	t.Helper()
	p := &fakePeer{
		t:         t,
		hooks:     make(map[string]func(*fakeConn, *frame) bool),
		users:     make(map[string]*fakeConn),
		requests:  make(map[string]*fakeConn),
		deliverer: make(map[string]*fakeConn),
		counts:    make(map[string]int),
		sentCount: make(map[string]int),
		epoch:     "epoch-test",
	}
	p.srv = httptest.NewServer(http.HandlerFunc(p.handle))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *fakePeer) wsURL() string {
	return "ws://" + strings.TrimPrefix(p.srv.URL, "http://") + "/relay/v1/ws"
}

func (p *fakePeer) handle(w http.ResponseWriter, r *http.Request) {
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{})
	if err != nil {
		return
	}
	// 测试服务端读取预算与生产传输保持一致；帧合法性仍由下面的严格解码器校验。
	ws.SetReadLimit(int64(MaxFrameBytes + (64 << 10)))
	ctx, cancel := context.WithCancel(context.Background())
	fc := &fakeConn{peer: p, ws: ws, ctx: ctx, cancel: cancel}
	p.mu.Lock()
	p.conns = append(p.conns, fc)
	p.mu.Unlock()
	defer func() {
		cancel()
		_ = ws.Close(websocket.StatusNormalClosure, "done")
	}()
	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			return
		}
		f, perr := decodeFrame(data, DirectionOutbound)
		if perr != nil {
			// Rejections are recorded; the fake never fabricates replies for
			// invalid client frames.
			p.t.Errorf("fake peer received an invalid frame: %v", perr)
			continue
		}
		p.mu.Lock()
		p.frames = append(p.frames, recordedFrame{conn: fc, f: f, raw: append([]byte(nil), data...)})
		p.counts[f.Type]++
		hook := p.hooks[f.Type]
		p.mu.Unlock()
		if hook != nil && hook(fc, f) {
			continue
		}
		p.defaultHandle(fc, f)
	}
}

func (p *fakePeer) onFrame(typ string, hook func(*fakeConn, *frame) bool) {
	p.mu.Lock()
	p.hooks[typ] = hook
	p.mu.Unlock()
}

func (p *fakePeer) count(typ string) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.counts[typ]
}

// sent counts frames written by the fake service (validated by the strict
// decoder on the way out).
func (p *fakePeer) sent(typ string) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sentCount[typ]
}

func (p *fakePeer) sentFramesOfType(typ string) []recordedFrame {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []recordedFrame
	for _, r := range p.sentFrames {
		if r.f.Type == typ {
			out = append(out, r)
		}
	}
	return out
}

// trackRequest records the delivery correlation used by the fake router.
func (p *fakePeer) trackRequest(fc *fakeConn, f *frame, deliveryID string) {
	requestID, _ := f.text("requestId")
	p.mu.Lock()
	p.requests[fc.userID+"|"+requestID] = fc
	p.deliverer[deliveryID] = fc
	p.mu.Unlock()
}

func (p *fakePeer) framesOfType(typ string) []recordedFrame {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []recordedFrame
	for _, r := range p.frames {
		if r.f.Type == typ {
			out = append(out, r)
		}
	}
	return out
}

func (p *fakePeer) connFor(userID string) *fakeConn {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.users[userID]
}

func (p *fakePeer) lastConn() *fakeConn {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.conns) == 0 {
		return nil
	}
	return p.conns[len(p.conns)-1]
}

func (p *fakePeer) connCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.conns)
}

func (p *fakePeer) nextRawMember(f *frame, name string) []byte {
	v := f.field(name)
	if v == nil {
		return nil
	}
	return f.raw[v.start:v.end]
}

// defaultHandle implements a small working relay: welcome, ack + delivery,
// response forwarding, cancel_ack/forward, state and history answers.
func (p *fakePeer) defaultHandle(fc *fakeConn, f *frame) {
	switch f.Type {
	case frameHello:
		frameID, _ := f.text("frameId")
		auth := f.field("auth")
		userID := ""
		if declaration := authMember(auth, "userId"); declaration != nil {
			userID = declaration.str
		} else if token := authMember(auth, "token"); token != nil {
			userID = strings.TrimPrefix(token.str, "token-for-")
		}
		p.mu.Lock()
		fc.userID = userID
		p.users[userID] = fc
		suppress := p.suppressWelcome
		p.mu.Unlock()
		if !suppress {
			welcome := welcomeFrame(frameID, p.newID("sess"), userID, p.epoch)
			if requested, ok, _ := f.optText("requestFenceMode"); ok && requested == p.requestFenceMode {
				var fields map[string]any
				_ = json.Unmarshal(welcome, &fields)
				fields["requestFenceMode"] = requested
				welcome, _ = json.Marshal(fields)
			}
			if requested, ok, _ := f.optText("deliveryDedupMode"); ok && requested == p.deliveryDedupMode {
				var fields map[string]any
				_ = json.Unmarshal(welcome, &fields)
				fields["deliveryDedupMode"] = requested
				welcome, _ = json.Marshal(fields)
			}
			if value, ok, _ := f.optBoolean("acceptSyncRequests"); ok {
				var fields map[string]any
				_ = json.Unmarshal(welcome, &fields)
				fields["acceptSyncRequests"] = value
				welcome, _ = json.Marshal(fields)
			}
			fc.sendBytes(welcome)
		}
	case framePing:
		frameID, _ := f.text("frameId")
		fc.sendBytes(pongFrame(frameID))
	case frameRequest:
		p.handleRequest(fc, f)
	case frameResponse:
		p.handleResponseFrame(fc, f)
	case frameCancel:
		p.handleCancel(fc, f)
	case frameRequestGet:
		p.handleRequestGet(fc, f)
	case frameHistoryGet:
		p.handleHistoryGet(fc, f)
	case frameDeliveryRelese, frameCancelResult, frameResponseAck, framePong:
		// nothing to do
	default:
		// Ignore other frames.
	}
}

func (p *fakePeer) newID(kind string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.seq++
	return fmt.Sprintf("%s-%d", kind, p.seq)
}

func (p *fakePeer) serverNow() int64 { return time.Now().UnixMilli() }

func (p *fakePeer) handleRequest(fc *fakeConn, f *frame) {
	requestID, _ := f.text("requestId")
	target, _ := f.text("targetUserId")
	mode, _ := f.text("mode")
	persist, _, _ := f.optBoolean("persist")
	timeoutMs, hasTimeout, _ := f.optInteger("timeoutMs")
	groupID := "rlg_test"
	acceptedAt := p.serverNow()
	deliveryID := p.newID("delivery")

	p.trackRequest(fc, f, deliveryID)
	p.mu.Lock()
	suppressAck := p.suppressAck
	suppressDelivery := p.suppressDelivery
	targetConn := p.users[target]
	p.mu.Unlock()

	if !suppressAck {
		fc.sendBytes(ackFrame(requestID, groupID, acceptedAt, acceptedAt+86400000, persist))
	}
	if suppressDelivery || targetConn == nil {
		return
	}
	deadlineAt := int64(0)
	if mode == string(ModeSync) {
		if !hasTimeout {
			timeoutMs = int64(DefaultSyncTimeout / time.Millisecond)
		}
		deadlineAt = acceptedAt + timeoutMs
	}
	delivery := deliveryFrameFrom(f, deliveryID, groupID, fc.userID, target, acceptedAt, deadlineAt)
	targetConn.sendBytes(delivery)
}

func (p *fakePeer) handleResponseFrame(fc *fakeConn, f *frame) {
	requestID, _ := f.text("requestId")
	deliveryID, _ := f.text("deliveryId")
	p.mu.Lock()
	origin := p.deliverer[deliveryID]
	suppress := p.suppressResponseAck
	p.mu.Unlock()
	if !suppress {
		fc.sendBytes(responseAckFrame(deliveryID, requestID))
	}
	if origin == nil {
		return
	}
	origin.sendBytes(forwardedResponse(f, fc.userID))
}

func (p *fakePeer) handleCancel(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	requestID, _ := f.text("requestId")
	fc.sendBytes(cancelAckFrame(frameID, requestID, "requested"))
}

func (p *fakePeer) snapshotConns() []*fakeConn {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]*fakeConn(nil), p.conns...)
}

func (p *fakePeer) handleRequestGet(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	requestID, _ := f.text("requestId")
	fc.sendBytes(requestStateFrame(frameID, requestID, "rlg_test", "found", "accepted", "unknown", "completed", "none", p.serverNow()+3600_000, nil))
}

func (p *fakePeer) handleHistoryGet(fc *fakeConn, f *frame) {
	frameID, _ := f.text("frameId")
	groupID, _ := f.text("groupId")
	fc.sendBytes(historyPageFrame(frameID, groupID, nil, "", "7"))
}

// ---------------------------------------------------------------------------
// frame builders used by the fake service
// ---------------------------------------------------------------------------

func (fc *fakeConn) sendBytes(raw []byte) {
	if f, err := decodeFrame(raw, DirectionInbound); err != nil {
		fc.peer.t.Errorf("fake peer built an invalid frame: %v", err)
	} else {
		fc.peer.mu.Lock()
		fc.peer.sentCount[f.Type]++
		fc.peer.sentFrames = append(fc.peer.sentFrames, recordedFrame{conn: fc, f: f, raw: raw})
		fc.peer.mu.Unlock()
	}
	if err := fc.ws.Write(fc.ctx, websocket.MessageText, raw); err != nil {
		// The connection is gone; tests observe the drop through the client.
		return
	}
}

func (fc *fakeConn) closeNow() { _ = fc.ws.CloseNow() }

func welcomeFrame(frameID, sessionID, userID, epoch string) []byte {
	b := newFrameBuilder(frameWelcome)
	b.str("frameId", frameID)
	b.str("sessionId", sessionID)
	b.str("userId", userID)
	b.integer("serverTime", time.Now().UnixMilli())
	b.str("dedupEpoch", epoch)
	b.buf.WriteString(`,"limits":{"dataBytes":`)
	b.buf.WriteString(itoa(MaxDataBytes))
	b.buf.WriteString(`,"frameBytes":`)
	b.buf.WriteString(itoa(MaxFrameBytes))
	b.buf.WriteString(`,"maxSyncTimeoutMs":`)
	b.buf.WriteString(itoa(int64(MaxSyncTimeout / time.Millisecond)))
	b.buf.WriteString(`}`)
	b.null("data")
	raw, _ := b.finish()
	return raw
}

func ackFrame(requestID, groupID string, acceptedAt, dedupExpiresAt int64, persisted bool) []byte {
	b := newFrameBuilder(frameAck)
	b.str("requestId", requestID)
	b.str("groupId", groupID)
	b.str("status", "accepted")
	b.integer("acceptedAt", acceptedAt)
	b.integer("dedupExpiresAt", dedupExpiresAt)
	b.boolean("persisted", persisted)
	b.null("data")
	b.null("error")
	raw, _ := b.finish()
	return raw
}

func pongFrame(frameID string) []byte {
	b := newFrameBuilder(framePong)
	b.str("frameId", frameID)
	b.null("data")
	raw, _ := b.finish()
	return raw
}

// deliveryFrameFrom mirrors a request frame into a delivery frame, keeping
// the raw data bytes untouched.
func deliveryFrameFrom(req *frame, deliveryID, groupID, sender, target string, acceptedAt, deadlineAt int64) []byte {
	mode, _ := req.text("mode")
	b := newFrameBuilder(frameDelivery)
	requestID, _ := req.text("requestId")
	b.str("requestId", requestID)
	b.str("senderUserId", sender)
	b.str("targetUserId", target)
	b.str("groupId", groupID)
	b.str("deliveryId", deliveryID)
	b.integer("acceptedAt", acceptedAt)
	if mode == string(ModeSync) {
		b.integer("deadlineAt", deadlineAt)
	}
	b.str("mode", mode)
	if mode == string(ModeSync) {
		if ms, ok, _ := req.optInteger("timeoutMs"); ok {
			b.integer("timeoutMs", ms)
		}
		if p, ok, _ := req.optText("timeoutPolicy"); ok {
			b.str("timeoutPolicy", p)
		}
	}
	if p, ok, _ := req.optBoolean("persist"); ok {
		b.boolean("persist", p)
	}
	if p, ok, _ := req.optBoolean("allowHistoryPull"); ok {
		b.boolean("allowHistoryPull", p)
	}
	issuedAt, _ := req.integer("issuedAt")
	b.integer("issuedAt", issuedAt)
	epoch, _ := req.text("dedupEpoch")
	b.str("dedupEpoch", epoch)
	v := req.field("data")
	if fence := req.field("requestFence"); fence != nil {
		b.rawField("requestFence", req.raw[fence.start:fence.end])
	}
	b.rawField("data", req.raw[v.start:v.end])
	raw, _ := b.finish()
	return raw
}

// forwardedResponse turns a target-SDK response into the IM-forwarded form
// (identity and persistence filled by the server).
func forwardedResponse(resp *frame, senderUserID string) []byte {
	requestID, _ := resp.text("requestId")
	deliveryID, _ := resp.text("deliveryId")
	groupID, _ := resp.text("groupId")
	status, _ := resp.text("status")
	persisted, _ := resp.boolean("persisted")
	acceptedAt, hasAccepted, _ := resp.optInteger("acceptedAt")
	b := newFrameBuilder(frameResponse)
	b.str("requestId", requestID)
	b.str("deliveryId", deliveryID)
	b.str("groupId", groupID)
	b.str("senderUserId", senderUserID)
	b.str("status", status)
	b.boolean("persisted", persisted)
	if hasAccepted {
		b.integer("acceptedAt", acceptedAt)
	}
	v := resp.field("data")
	b.rawField("data", resp.raw[v.start:v.end])
	if e := resp.field("error"); e != nil && e.kind != kindNull {
		b.rawField("error", resp.raw[e.start:e.end])
	} else {
		b.null("error")
	}
	raw, _ := b.finish()
	return raw
}

func completionResponse(requestID, deliveryID, groupID, senderUserID string, data json.RawMessage, persisted bool) []byte {
	b := newFrameBuilder(frameResponse)
	b.str("requestId", requestID)
	b.str("deliveryId", deliveryID)
	b.str("groupId", groupID)
	b.str("senderUserId", senderUserID)
	b.str("status", "completed")
	b.boolean("persisted", persisted)
	b.integer("acceptedAt", time.Now().UnixMilli())
	if len(data) == 0 {
		data = json.RawMessage("null")
	}
	b.rawField("data", data)
	b.null("error")
	raw, _ := b.finish()
	return raw
}

func responseAckFrame(deliveryID, requestID string) []byte {
	b := newFrameBuilder(frameResponseAck)
	b.str("deliveryId", deliveryID)
	b.str("requestId", requestID)
	b.str("status", "recorded")
	b.null("data")
	raw, _ := b.finish()
	return raw
}

func cancelAckFrame(frameID, requestID, state string) []byte {
	b := newFrameBuilder(frameCancelAck)
	b.str("frameId", frameID)
	b.str("requestId", requestID)
	b.str("cancelState", state)
	b.null("data")
	raw, _ := b.finish()
	return raw
}

func cancelToTargetFrame(frameID, requestID, deliveryID, reason string) []byte {
	b := newFrameBuilder(frameCancel)
	b.str("frameId", frameID)
	b.str("requestId", requestID)
	b.str("deliveryId", deliveryID)
	b.str("reason", reason)
	b.null("data")
	raw, _ := b.finish()
	return raw
}

func errorFrame(frameID, requestID, code, message string) []byte {
	b := newFrameBuilder(frameError)
	if frameID != "" {
		b.str("frameId", frameID)
	}
	if requestID != "" {
		b.str("requestId", requestID)
	}
	b.buf.WriteString(`,"error":{"code":`)
	b.writeRawJSONString(code)
	b.buf.WriteString(`,"message":`)
	b.writeRawJSONString(message)
	b.buf.WriteString(`,"acceptance":"unknown","execution":"unknown"}`)
	b.null("data")
	raw, _ := b.finish()
	return raw
}

func requestStateFrame(frameID, requestID, groupID, lookup, acceptance, execution, waiterState, cancelState string, dedupExpiresAt int64, result []byte) []byte {
	b := newFrameBuilder(frameRequestState)
	b.str("frameId", frameID)
	b.str("requestId", requestID)
	b.str("groupId", groupID)
	b.buf.WriteString(`,"data":{"lookup":`)
	b.writeRawJSONString(lookup)
	b.buf.WriteString(`,"acceptance":`)
	b.writeRawJSONString(acceptance)
	b.buf.WriteString(`,"execution":`)
	b.writeRawJSONString(execution)
	b.buf.WriteString(`,"waiterState":`)
	b.writeRawJSONString(waiterState)
	b.buf.WriteString(`,"cancelState":`)
	b.writeRawJSONString(cancelState)
	b.buf.WriteString(`,"dedupExpiresAt":`)
	b.buf.WriteString(itoa(dedupExpiresAt))
	b.buf.WriteString(`,"result":`)
	if len(result) == 0 {
		b.buf.WriteString("null")
	} else {
		b.buf.Write(result)
	}
	b.buf.WriteString(`}`)
	b.null("error")
	raw, _ := b.finish()
	return raw
}

func historyPageFrame(frameID, groupID string, records []json.RawMessage, nextCursor, snapshotMaxSeq string) []byte {
	b := newFrameBuilder(frameHistoryPage)
	b.str("frameId", frameID)
	b.str("groupId", groupID)
	b.buf.WriteString(`,"data":{"records":[`)
	for i, rec := range records {
		if i > 0 {
			b.buf.WriteByte(',')
		}
		b.buf.Write(rec)
	}
	b.buf.WriteString(`],"nextCursor":`)
	if nextCursor == "" {
		b.buf.WriteString("null")
	} else {
		b.writeRawJSONString(nextCursor)
	}
	b.buf.WriteString(`,"snapshotMaxSeq":`)
	b.writeRawJSONString(snapshotMaxSeq)
	b.buf.WriteString(`}`)
	b.null("error")
	raw, _ := b.finish()
	return raw
}

func historyRecord(seq, direction, recordType, requestID string, data json.RawMessage) json.RawMessage {
	b := &frameBuilder{}
	b.buf.WriteString(`{"seq":`)
	b.writeRawJSONString(seq)
	b.buf.WriteString(`,"direction":`)
	b.writeRawJSONString(direction)
	b.buf.WriteString(`,"recordType":`)
	b.writeRawJSONString(recordType)
	b.buf.WriteString(`,"requestId":`)
	b.writeRawJSONString(requestID)
	b.buf.WriteString(`,"senderUserId":"peer-1","createdAt":1790000000000,"expiresAt":null,"allowHistoryPull":true,"persisted":true,"status":null,"error":null,"data":`)
	if len(data) == 0 {
		data = json.RawMessage("null")
	}
	b.buf.Write(data)
	b.buf.WriteString(`}`)
	return b.buf.Bytes()
}

// ---------------------------------------------------------------------------
// client helpers for tests
// ---------------------------------------------------------------------------

type testClientOptions struct {
	peerKind           PeerKind
	acceptTimeout      time.Duration
	handlerConcurrency int
	inboundCapacity    int
	heartbeat          time.Duration
	credentials        CredentialProvider
}

type staticProvider struct {
	cred Credential
	err  error
}

func (p *staticProvider) GetCredential(ctx context.Context) (Credential, error) {
	if p.err != nil {
		return Credential{}, p.err
	}
	return p.cred, nil
}

func newTestClient(t *testing.T, peer *fakePeer, userID string, opts testClientOptions) *Client {
	t.Helper()
	if opts.peerKind == "" {
		opts.peerKind = PeerKindHuman
	}
	if opts.acceptTimeout == 0 {
		opts.acceptTimeout = 2 * time.Second
	}
	if opts.handlerConcurrency == 0 {
		opts.handlerConcurrency = 4
	}
	cfg := Config{
		URL:                   peer.wsURL(),
		PeerKind:              opts.peerKind,
		AcceptTimeout:         opts.acceptTimeout,
		HandlerConcurrency:    opts.handlerConcurrency,
		InboundCapacity:       opts.inboundCapacity,
		Heartbeat:             opts.heartbeat,
		AllowInsecureLoopback: true,
	}
	provider := opts.credentials
	if provider == nil {
		provider = &staticProvider{cred: Credential{UserID: userID, PlatformID: 5, Token: "test-token-not-real"}}
	}
	c, err := New(cfg, provider)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func connectClient(t *testing.T, c *Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatalf("Connect: %v", err)
	}
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool) bool {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(2 * time.Millisecond)
	}
	return cond()
}
