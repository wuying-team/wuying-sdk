package relay

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/backoff"
	"nhooyr.io/websocket"
)

var errRetryLegacyDedupHello = errors.New("retry relay hello without deliveryDedupMode")
var errRetryMemoryHello = errors.New("retry relay hello after memory delivery negotiation rejection")
var errServerRejectedDedupHelloField = errors.New("server explicitly rejected deliveryDedupMode hello field")

// connectError is the sanitized failure of one connection attempt. It never
// carries provider error text because that text may contain credentials.
type connectError struct {
	code    ErrorCode
	message string
}

func (e *connectError) Error() string { return string(e.code) + ": " + e.message }

func (e *connectError) relayError() *RelayError {
	return newRelayError(e.code, "%s", e.message)
}

func newConnectError(code ErrorCode, message string) *connectError {
	return &connectError{code: code, message: message}
}

// Connect starts the client lifecycle and returns once the IM relay accepted
// the hello (a valid welcome). The ctx only limits this connect process: it
// never becomes the connection lifetime and cancelling it never closes an
// established client. Concurrent Connects share one connect task.
func (c *Client) Connect(ctx context.Context) error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return clientClosedError()
	}
	if c.state == StateConnected && c.conn != nil {
		c.mu.Unlock()
		return nil
	}
	if c.supCancel == nil {
		c.startSupervisorLocked()
	}
	waiter := make(chan error, 1)
	c.connectWaiters = append(c.connectWaiters, waiter)
	supCtx := c.supCtx
	c.mu.Unlock()

	select {
	case err := <-waiter:
		return err
	case <-ctx.Done():
		c.mu.Lock()
		// An aborted first connect stops the background task; once the
		// client was connected the run loop keeps reconnecting until Close.
		var (
			cancel context.CancelFunc
			done   chan struct{}
		)
		if !c.everUp && c.supCancel != nil {
			cancel = c.supCancel
			done = c.supDone
			c.supCancel = nil
			c.supDone = nil
		}
		c.connectWaiters = removeWaiter(c.connectWaiters, waiter)
		c.mu.Unlock()
		if cancel != nil {
			cancel()
			// Wait (bounded) for the aborted supervisor to exit so a later
			// Connect cannot race with it.
			select {
			case <-done:
			case <-time.After(connectShutdownWait):
			}
		}
		return ctx.Err()
	case <-supCtx.Done():
		return clientClosedError()
	}
}

func removeWaiter(waiters []chan error, target chan error) []chan error {
	for i, w := range waiters {
		if w == target {
			return append(waiters[:i:i], waiters[i+1:]...)
		}
	}
	return waiters
}

// Close stops the client: reconnect is cancelled, the socket is closed, the
// timers and read/write loops stop and every pending waiter fails with
// CLIENT_CLOSED. Close is idempotent; after it every operation returns
// CLIENT_CLOSED.
func (c *Client) Close() error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	c.closed = true
	cancel := c.supCancel
	done := c.supDone
	c.supCancel = nil
	c.supDone = nil
	conn := c.conn
	c.state = StateClosed
	c.memory.clear()
	c.deliveryMode = ""
	c.returnEndpointID = ""
	c.returnEndpointExpiresAt = 0
	waiters := c.connectWaiters
	c.connectWaiters = nil
	c.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if conn != nil {
		conn.writer.close(errors.New("client closed"))
		_ = conn.conn.CloseWithCode(1000, "client closed")
		conn.cancel()
	}
	for _, w := range waiters {
		select {
		case w <- clientClosedError():
		default:
		}
	}
	c.failPending(CodeClientClosed, "relay client is closed")
	c.inbound.close()
	c.observers.close()
	c.diagnostics.close()

	if done != nil {
		select {
		case <-done:
		case <-time.After(connectShutdownWait):
		}
	}
	c.emitState(StateClosed)
	return nil
}

// startSupervisorLocked creates one supervisor generation. The lock must be
// held; a supervisor is never started twice for the same generation.
func (c *Client) startSupervisorLocked() {
	c.supCtx, c.supCancel = context.WithCancel(context.Background())
	done := make(chan struct{})
	c.supDone = done
	ctx := c.supCtx
	go func() {
		defer close(done)
		c.supervise(ctx)
	}()
}

// supervise is the client-owned lifecycle: connect, run, reconnect.
func (c *Client) supervise(ctx context.Context) {
	attempt := 0
	for {
		if ctx.Err() != nil {
			return
		}
		c.mu.Lock()
		everUp := c.everUp
		c.mu.Unlock()
		welcomed := false
		if everUp {
			c.setState(StateReconnecting)
		} else {
			c.setState(StateConnecting)
		}
		err := c.runConnection(ctx, &welcomed)
		if errors.Is(err, errRetryLegacyDedupHello) || errors.Is(err, errRetryMemoryHello) || errors.Is(err, errRotateMemoryEndpoint) {
			continue
		}
		if ctx.Err() != nil {
			return
		}
		if welcomed {
			// 连接完成 welcome 握手后立即重置指数退避计数，避免长驻进程历经多轮滚版后吃满最大退避。
			attempt = 0
		}
		if websocket.CloseStatus(err) == websocket.StatusGoingAway {
			c.failPending(CodeConnectionLost, "relay server draining")
			delay := relayDrainJitterDelay(c.cfg.Rand)
			if sleepErr := sleepWithClock(ctx, c.cfg.Clock, delay); sleepErr != nil {
				return
			}
			continue
		}
		if err != nil {
			c.noteConnectFailure(err)
		}
		c.failPending(CodeConnectionLost, "relay connection was lost")
		attempt++
		policy := backoff.Policy{
			MaxAttempts: 1 << 30,
			BaseDelay:   reconnectInitialBackoff,
			MaxDelay:    reconnectMaxBackoff,
		}
		if sleepErr := sleepWithClock(ctx, c.cfg.Clock, backoff.Delay(c.cfg.Rand, policy, attempt)); sleepErr != nil {
			return
		}
	}
}

// noteConnectFailure reports a failed attempt to the Connect waiters (only
// relevant before the first successful connection).
func (c *Client) noteConnectFailure(err error) {
	err = publicConnectError(err)
	c.mu.Lock()
	c.lastConnectErr = err
	waiters := c.connectWaiters
	c.connectWaiters = nil
	c.mu.Unlock()
	for _, w := range waiters {
		select {
		case w <- err:
		default:
		}
	}
}

// publicConnectError renders attempt failures as public *RelayError values.
func publicConnectError(err error) error {
	var ce *connectError
	if errors.As(err, &ce) {
		return ce.relayError()
	}
	return err
}

// noteConnectSuccess resolves all pending Connect calls.
func (c *Client) noteConnectSuccess() {
	c.mu.Lock()
	c.everUp = true
	waiters := c.connectWaiters
	c.connectWaiters = nil
	c.mu.Unlock()
	for _, w := range waiters {
		select {
		case w <- nil:
		default:
		}
	}
}

// runConnection performs one dial + hello + welcome exchange and then pumps
// frames until the connection ends.
func relayDrainJitterDelay(rng Rand) time.Duration {
	const minMs = int64(200)
	const span = int64(2801)
	offset := span / 2
	if rng != nil {
		offset = rng.Int63n(span)
	}
	return time.Duration(minMs+offset) * time.Millisecond
}

func (c *Client) runConnection(ctx context.Context, welcomed *bool) error {
	c.setState(StateConnecting)
	cred, err := c.provider.GetCredential(ctx)
	if err != nil {
		// Provider text may contain credentials: never attach it.
		return newConnectError(CodeUnauthorized, "credential provider failed")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if cred.Token == "" {
		return newConnectError(CodeUnauthorized, "credential is incomplete")
	}
	conn, err := c.cfg.Dialer.DialTransport(ctx, c.cfg.URL, nil)
	if err != nil {
		if ctx.Err() != nil {
			return err
		}
		return newConnectError(CodeConnectionLost, "websocket dial failed")
	}

	genCtx, genCancel := context.WithCancel(ctx)
	gen := &activeConn{
		client: c,
		conn:   conn,
		writer: newFrameWriter(conn, c.cfg.WriteTimeout),
		ctx:    genCtx,
		cancel: genCancel,
	}
	gen.lastInbound.Store(c.cfg.Clock.Now().UnixNano())

	defer func() {
		c.mu.Lock()
		if c.conn == gen {
			c.conn = nil
		}
		c.mu.Unlock()
		gen.writer.close(errors.New("connection ended"))
		genCancel()
		_ = conn.CloseWithCode(1000, "closing")
	}()

	go gen.writer.run(genCtx)

	// hello / welcome handshake.
	c.setState(StateAuthenticating)
	helloFrameID := c.cfg.IDs.NewID()
	var acceptsSync *bool
	if c.cfg.AdvertiseHandlerCapabilities {
		c.handlerMu.Lock()
		value := c.requestHandler != nil
		c.handlerMu.Unlock()
		acceptsSync = &value
	}
	c.mu.Lock()
	expiredEndpoint := c.memory.expire(c.serverNowMsLocked())
	deliveryMode := deliveryDedupServerOnce
	fenceMode := requestFenceSessionSeq
	if c.legacyDedupHello {
		deliveryMode = ""
		fenceMode = ""
	}
	memMode, resumeTok := c.memory.hello(!c.legacyDedupHello && !c.cfg.DisableMemoryDelivery && c.cfg.ClientInstanceID != "")
	c.mu.Unlock()
	if expiredEndpoint != "" {
		c.loseMemoryEndpoint(expiredEndpoint)
	}
	hello, encErr := encodeHelloWithMemoryModes(helloFrameID, cred, c.cfg.PeerKind, c.cfg.ClientInstanceID, c.cfg.HandlerConcurrency, c.cfg.InboundCapacity, acceptsSync, deliveryMode, fenceMode, memMode, resumeTok, sdkinfo.New(c.cfg.ClientID))
	if encErr != nil {
		return newConnectError(encErr.Code, encErr.Message)
	}
	if werr := gen.writer.enqueueAndWait(genCtx, hello); werr != nil {
		return newConnectError(werr.Code, werr.Message)
	}
	welcome, herr := c.awaitWelcome(genCtx, gen, helloFrameID)
	if herr != nil {
		c.mu.Lock()
		handled, lost := c.memory.rejection(herr.Code, herr.Message)
		c.mu.Unlock()
		if handled {
			if lost != "" {
				c.loseMemoryEndpoint(lost)
			}
			return errRetryMemoryHello
		}
		// 旧严格解码器明确拒绝该新字段时才降级；鉴权/网络失败不能改变防重模式。
		if deliveryMode != "" && errors.Is(herr, errServerRejectedDedupHelloField) {
			c.mu.Lock()
			c.legacyDedupHello = true
			c.mu.Unlock()
			return errRetryLegacyDedupHello
		}
		return newConnectError(herr.Code, herr.Message)
	}
	if fenceMode == "" && welcome.RequestFenceMode != "" {
		return newConnectError(CodeProtocolError, "server enabled unrequested requestFenceMode")
	}
	if deliveryMode == "" && welcome.DeliveryDedupMode != "" {
		return newConnectError(CodeProtocolError, "server enabled unrequested deliveryDedupMode")
	}
	if acceptsSync != nil && (welcome.AcceptSyncRequests == nil || *welcome.AcceptSyncRequests != *acceptsSync) {
		return newConnectError(CodeUnsupportedVersion, "server did not confirm sync handler capability")
	}
	if acceptsSync != nil {
		c.handlerMu.Lock()
		changed := (c.requestHandler != nil) != *acceptsSync
		c.handlerMu.Unlock()
		if changed {
			return newConnectError(CodeConnectionLost, "handler changed during handshake")
		}
	}

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return context.Canceled
	}
	if cred.UserID != "" && cred.UserID != welcome.UserID {
		c.mu.Unlock()
		return newConnectError(CodeUnauthorized, "welcome user does not match the credential declaration")
	}
	if c.userID != "" && c.userID != welcome.UserID {
		c.mu.Unlock()
		return newConnectError(CodeUnauthorized, "authenticated identity changed on reconnect; create a new relay client")
	}
	lostMem, merr := c.memory.welcome(welcome, c.cfg.Clock.Now().Add(-welcome.serverTimeOffset).UnixMilli())
	if merr != nil {
		c.mu.Unlock()
		return newConnectError(merr.Code, merr.Message)
	}
	// 所有 gen 能力字段必须在 c.mu 锁内、发布 c.conn = gen 和 c.state = StateConnected 之前完成初始化，
	// 确保并发 Send/Request/ensureMemoryEndpointFresh 不会与握手写入发生数据竞争。
	gen.deliveryDedupMode = welcome.DeliveryDedupMode
	gen.requestFenceMode = welcome.RequestFenceMode
	gen.deliveryMode = welcome.DeliveryMode
	gen.returnEndpointID = welcome.ReturnEndpointID
	gen.returnEndpointExpiresAt = welcome.ReturnEndpointExpiresAt
	gen.authUserID = welcome.UserID
	gen.sessionID = welcome.SessionID
	gen.dedupEpoch = welcome.DedupEpoch
	gen.serverTimeOffset = welcome.serverTimeOffset
	if gen.ctx.Err() != nil {
		c.mu.Unlock()
		if gen.rotateRequested.Load() {
			return errRotateMemoryEndpoint
		}
		return gen.ctx.Err()
	}
	c.userID = welcome.UserID
	c.sessionID = welcome.SessionID
	c.dedupEpoch = welcome.DedupEpoch
	c.serverTimeOffset = welcome.serverTimeOffset
	c.deliveryMode = welcome.DeliveryMode
	c.returnEndpointID = welcome.ReturnEndpointID
	c.returnEndpointExpiresAt = welcome.ReturnEndpointExpiresAt
	c.conn = gen
	c.state = StateConnected
	c.mu.Unlock()
	if lostMem != "" {
		c.loseMemoryEndpoint(lostMem)
	}
	if welcomed != nil {
		*welcomed = true
	}
	c.noteConnectSuccess()
	c.emitState(StateConnected)
	gen.writerStartHeartbeat()

	// Read loop: it owns the connection until it fails or ctx ends.
	return c.readLoop(gen)
}

var errRotateMemoryEndpoint = errors.New("rotate memory return endpoint")

func (c *Client) hasActiveMemoryWork() bool {
	c.mu.Lock()
	active := len(c.pendingSync) > 0 || len(c.pendingAsync) > 0 || len(c.controlCalls) > 0
	c.mu.Unlock()
	if active {
		return true
	}
	return c.inbound != nil && c.inbound.activeCount() > 0
}

const maxServerTransientReplyWindow = 300 * time.Second

func memoryRotationWindow(mode Mode, normTimeout time.Duration, normPolicy TimeoutPolicy) time.Duration {
	if mode == ModeSync && normPolicy == TimeoutPolicyCancel {
		if normTimeout <= 0 {
			normTimeout = DefaultSyncTimeout
		}
		return normTimeout + 2*time.Second
	}
	// Server retention.transientRequestSeconds allows 30..300s; use the protocol
	// upper bound (+2s skew margin) so async and continue requests rotate safely
	// even when the server is configured above the 30s default.
	base := maxServerTransientReplyWindow
	if normTimeout > base {
		base = normTimeout
	}
	return base + 2*time.Second
}

func (c *Client) ensureMemoryEndpointFresh(ctx context.Context, mode Mode, endpointWindow, callerWait time.Duration) *RelayError {
	if ctx.Err() != nil {
		return nil // let prepareOutbound + runOutbound return CodeCancelled with RetryEnvelope
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return clientClosedError()
	}
	needsRotate := c.conn != nil && c.state == StateConnected && c.conn.deliveryMode == memoryDeliveryMode && c.memory.needsRotation(c.serverNowMsLocked(), endpointWindow.Milliseconds())
	if !c.rotating && !needsRotate {
		c.mu.Unlock()
		return nil
	}
	if !c.rotating {
		oldGen := c.conn
		oldEndpoint := c.memory.endpointID()
		oldExpiresAt := c.memory.expiresAtMs()
		supCtx := c.supCtx
		done := make(chan struct{})
		c.rotating = true
		c.rotateDone = done
		c.rotateErr = nil
		go c.rotateMemoryEndpoint(supCtx, oldGen, oldEndpoint, oldExpiresAt, endpointWindow.Milliseconds(), done)
	}
	done := c.rotateDone
	c.mu.Unlock()

	timeoutCode := CodeResponseTimeout
	if mode == ModeAsync {
		timeoutCode = CodeAcceptTimeout
	}
	if callerWait <= 0 {
		return newRelayError(timeoutCode, "local deadline elapsed before endpoint rotation completed")
	}
	timer := c.cfg.Clock.NewTimer(callerWait)
	defer timer.Stop()
	lifecycle := c.lifecycleDone()
	select {
	case <-done:
		c.mu.Lock()
		rerr := c.rotateErr
		c.mu.Unlock()
		return rerr
	case <-ctx.Done():
		return newRelayError(CodeCancelled, "caller cancelled before endpoint rotation completed").WithCause(ctx.Err())
	case <-lifecycle:
		return clientClosedError()
	case <-timer.C():
		return newRelayError(timeoutCode, "local deadline elapsed before endpoint rotation completed")
	}
}

func (c *Client) rotateMemoryEndpoint(supCtx context.Context, oldGen *activeConn, oldEndpoint string, oldExpiresAt, reqWindowMs int64, done chan struct{}) {
	finish := func(err *RelayError) {
		c.mu.Lock()
		c.rotating = false
		c.rotateErr = err
		if c.rotateDone == done {
			c.rotateDone = nil
		}
		c.mu.Unlock()
		close(done)
	}
	if supCtx == nil {
		supCtx = context.Background()
	}
	for c.hasActiveMemoryWork() {
		c.mu.Lock()
		closed := c.closed
		nowMs := c.serverNowMsLocked()
		c.mu.Unlock()
		if closed {
			finish(clientClosedError())
			return
		}
		if oldExpiresAt > 0 && nowMs >= oldExpiresAt {
			break
		}
		if err := sleepWithClock(supCtx, c.cfg.Clock, 10*time.Millisecond); err != nil {
			finish(clientClosedError())
			return
		}
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		finish(clientClosedError())
		return
	}
	curEndpoint := c.memory.endpointID()
	target := c.conn
	if target != nil && c.state == StateConnected && target.deliveryMode == memoryDeliveryMode && curEndpoint != "" && curEndpoint != oldEndpoint {
		if c.memory.needsRotation(c.serverNowMsLocked(), reqWindowMs) {
			c.mu.Unlock()
			finish(newRelayError(CodeRequestExpired, "fresh return endpoint lifetime cannot satisfy request window"))
			return
		}
		c.mu.Unlock()
		finish(nil)
		return
	}
	var lost string
	var cancelledGen *activeConn
	if curEndpoint == oldEndpoint || (target != nil && target == oldGen) {
		lost = c.memory.clear()
		c.returnEndpointID = ""
		c.returnEndpointExpiresAt = 0
		if target != nil {
			cancelledGen = target
			target.rotateRequested.Store(true)
		}
	}
	c.mu.Unlock()
	if lost != "" {
		c.loseMemoryEndpoint(lost)
	}
	if cancelledGen != nil {
		cancelledGen.cancel()
	}
	deadline := c.cfg.Clock.Now().Add(c.cfg.AcceptTimeout + 3*HelloWait)
	for {
		c.mu.Lock()
		closed := c.closed
		cur := c.conn
		ep := c.memory.endpointID()
		var reCancel *activeConn
		var reLost string
		ready := false
		var fatalErr *RelayError
		if cur != nil && cur != oldGen && cur != cancelledGen && c.state == StateConnected && cur.ctx.Err() == nil {
			if cur.deliveryMode != memoryDeliveryMode {
				ready = true
			} else if ep != "" && ep != oldEndpoint {
				if c.memory.needsRotation(c.serverNowMsLocked(), reqWindowMs) {
					// 新协商出的端点总寿命仍不足以满足请求窗口：立即停止无效重连并返回明确错误。
					fatalErr = newRelayError(CodeRequestExpired, "fresh return endpoint lifetime cannot satisfy request window")
				} else {
					ready = true
				}
			} else {
				// 轮换期间断线可能用 resumeToken 恢复了同一旧端点；清除并重新触发无 resume 握手。
				reLost = c.memory.clear()
				c.returnEndpointID = ""
				c.returnEndpointExpiresAt = 0
				cancelledGen = cur
				cur.rotateRequested.Store(true)
				reCancel = cur
			}
		}
		c.mu.Unlock()
		if reLost != "" {
			c.loseMemoryEndpoint(reLost)
		}
		if reCancel != nil {
			reCancel.cancel()
		}
		if closed {
			finish(clientClosedError())
			return
		}
		if fatalErr != nil {
			finish(fatalErr)
			return
		}
		if ready {
			finish(nil)
			return
		}
		if !c.cfg.Clock.Now().Before(deadline) {
			finish(newRelayError(CodeLocalOffline, "return endpoint rotation did not reconnect in time"))
			return
		}
		if err := sleepWithClock(supCtx, c.cfg.Clock, 10*time.Millisecond); err != nil {
			finish(clientClosedError())
			return
		}
	}
}

// readLoop pumps inbound frames. Decode failures are reported locally and
// never kill the reader; handler panics are isolated by the inbound pool.
func (c *Client) readLoop(gen *activeConn) error {
	for {
		data, err := gen.conn.Read(gen.ctx)
		if err != nil {
			if gen.rotateRequested.Load() {
				return errRotateMemoryEndpoint
			}
			if gen.ctx.Err() != nil {
				return gen.ctx.Err()
			}
			return err
		}
		gen.lastInbound.Store(c.cfg.Clock.Now().UnixNano())
		f, perr := decodeFrame(data, DirectionInbound)
		if perr != nil {
			// A rejected frame is a local error, never a fabricated reply.
			c.reportError(perr)
			continue
		}
		c.dispatchFrame(gen, f)
	}
}

// writerStartHeartbeat launches the 15s ping loop and the 45s lease check.
func (g *activeConn) writerStartHeartbeat() {
	go func() {
		timer := g.client.cfg.Clock.NewTimer(g.client.cfg.Heartbeat)
		defer timer.Stop()
		for {
			select {
			case <-g.ctx.Done():
				return
			case <-timer.C():
				last := time.Unix(0, g.lastInbound.Load())
				if g.client.cfg.Clock.Now().Sub(last) > g.client.cfg.Lease {
					g.client.reportError(newRelayError(CodeConnectionLost, "presence lease expired"))
					_ = g.conn.CloseWithCode(1001, "lease expired")
					return
				}
				ping, err := encodePing(g.client.cfg.IDs.NewID())
				if err == nil {
					_, _ = g.writer.enqueue(ping, true, false)
				}
				timer = g.client.cfg.Clock.NewTimer(g.client.cfg.Heartbeat)
			}
		}
	}()
}

// welcomeInfo is the decoded welcome frame.
type welcomeInfo struct {
	RequestFenceMode        string
	DeliveryDedupMode       string
	DeliveryMode            string
	ReturnEndpointID        string
	ReturnEndpointExpiresAt int64
	ResumeToken             string
	AcceptSyncRequests      *bool
	FrameID                 string
	SessionID               string
	UserID                  string
	ServerTime              int64
	DedupEpoch              string
	serverTimeOffset        time.Duration
}

// awaitWelcome reads until the matching welcome or error frame, bounded by
// HelloWait and the connection context.
func (c *Client) awaitWelcome(ctx context.Context, gen *activeConn, helloFrameID string) (*welcomeInfo, *RelayError) {
	waitCtx, cancel := context.WithTimeout(ctx, HelloWait)
	defer cancel()
	for {
		data, err := gen.conn.Read(waitCtx)
		if err != nil {
			if waitCtx.Err() != nil && ctx.Err() == nil {
				return nil, newRelayError(CodeAcceptTimeout, "no welcome within %s", HelloWait)
			}
			return nil, newRelayError(CodeConnectionLost, "connection ended during handshake").WithCause(err)
		}
		gen.lastInbound.Store(c.cfg.Clock.Now().UnixNano())
		f, perr := decodeFrame(data, DirectionInbound)
		if perr != nil {
			return nil, perr
		}
		switch f.Type {
		case frameWelcome:
			frameID, _ := f.text("frameId")
			if frameID != helloFrameID {
				continue
			}
			return parseWelcomeFrame(f, c.cfg.Clock.Now())
		case frameError:
			if e := errorObjectFromFrame(f); e != nil {
				if frameID, ok, _ := f.optText("frameId"); !ok || frameID == helloFrameID {
					// 仅当前物理连接的握手期处理远端错误；旧 IM 不能解码 hello 时
					// 无法取到 frameId。缺省或匹配均可，冲突 ID 已在上层过滤。
					// 完整匹配明确未知字段消息，不能把非法 welcome 或泛化协议错误降级。
					message := strings.TrimSpace(e.Message)
					unknownDedupField := false
					for _, field := range []string{"deliveryDedupMode", "requestFenceMode"} {
						unknownDedupField = unknownDedupField || message == "envelope-unknown-field: "+field || message == "frame-field-unknown: "+field || message == "unknown field: "+field || message == `unknown field "`+field+`"`
					}
					if e.Code == CodeProtocolError && unknownDedupField {
						e.WithCause(errServerRejectedDedupHelloField)
					}
					return nil, e
				}
			}
		case framePing:
			if frameID, err := f.text("frameId"); err == nil {
				if pong, err := encodePong(frameID); err == nil {
					_, _ = gen.writer.enqueue(pong, true, false)
				}
			}
		case framePong:
			// ignore
		default:
			// Ignore anything else until welcome/error; the server may not
			// send business frames before authentication.
		}
	}
}

func parseWelcomeFrame(f *frame, now time.Time) (*welcomeInfo, *RelayError) {
	info := &welcomeInfo{}
	if mode, ok, err := f.optText("requestFenceMode"); err != nil {
		return nil, err
	} else if ok {
		info.RequestFenceMode = mode
	}
	if mode, ok, err := f.optText("deliveryDedupMode"); err != nil {
		return nil, err
	} else if ok {
		info.DeliveryDedupMode = mode
	}
	if mode, ok, err := f.optText("deliveryMode"); err != nil {
		return nil, err
	} else if ok {
		info.DeliveryMode = mode
	}
	if ep, ok, err := f.optText("returnEndpointId"); err != nil {
		return nil, err
	} else if ok {
		info.ReturnEndpointID = ep
	}
	if exp, ok, err := f.optInteger("returnEndpointExpiresAt"); err != nil {
		return nil, err
	} else if ok {
		info.ReturnEndpointExpiresAt = exp
	}
	if tok, ok, err := f.optText("resumeToken"); err != nil {
		return nil, err
	} else if ok {
		info.ResumeToken = tok
	}
	if value, ok, err := f.optBoolean("acceptSyncRequests"); err != nil {
		return nil, err
	} else if ok {
		info.AcceptSyncRequests = &value
	}
	var err *RelayError
	if info.FrameID, err = f.text("frameId"); err != nil {
		return nil, err
	}
	if info.SessionID, err = f.text("sessionId"); err != nil {
		return nil, err
	}
	if info.UserID, err = f.text("userId"); err != nil {
		return nil, err
	}
	if info.ServerTime, err = f.integer("serverTime"); err != nil {
		return nil, err
	}
	if info.DedupEpoch, err = f.text("dedupEpoch"); err != nil {
		return nil, err
	}
	info.serverTimeOffset = time.Duration(now.UnixMilli()-info.ServerTime) * time.Millisecond
	return info, nil
}

// dispatchFrame routes one validated inbound frame.
func (c *Client) dispatchFrame(gen *activeConn, f *frame) {
	switch f.Type {
	case framePing:
		if frameID, err := f.text("frameId"); err == nil {
			if pong, err := encodePong(frameID); err == nil {
				_, _ = gen.writer.enqueue(pong, true, false)
			}
		}
	case framePong:
		// liveness already recorded
	case frameQueued:
		c.handleQueued(gen, f)
	case frameAck:
		c.handleAck(gen, f)
	case frameDelivery:
		c.inbound.handleDelivery(gen, f)
	case frameResponse:
		c.handleResponse(gen, f)
	case frameResponseAck:
		c.inbound.handleResponseAck(f, gen)
	case frameCancel:
		c.inbound.handleCancelIntent(gen, f)
	case frameCancelAck:
		// A cancel_ack belongs to the Cancel call that produced it when one
		// is waiting on this frameId; otherwise it is unsolicited evidence
		// applied to the live waiter.
		if frameID, ok, _ := f.optText("frameId"); ok && frameID != "" {
			c.mu.Lock()
			call := c.controlCalls[frameID]
			if call != nil {
				delete(c.controlCalls, frameID)
			}
			c.mu.Unlock()
			if call != nil {
				select {
				case call.reply <- f:
				default:
				}
				return
			}
		}
		c.handleCancelAck(f)
	case frameRequestState:
		c.handleControlReply(gen, f, "request_state")
	case frameHistoryPage:
		c.handleControlReply(gen, f, "history_page")
	case framePresenceState:
		c.handleControlReply(gen, f, "presence_state")
	case frameError:
		c.handleErrorFrame(gen, f)
	case frameWelcome:
		c.reportError(errProtocol("unexpected welcome frame"))
	default:
		c.reportError(errProtocol("unexpected inbound frame type %s", f.Type))
	}
}

// handleControlReply delivers a control answer to the waiting call.
func (c *Client) handleControlReply(gen *activeConn, f *frame, kind string) {
	frameID, err := f.text("frameId")
	if err != nil {
		c.reportError(err)
		return
	}
	c.mu.Lock()
	call := c.controlCalls[frameID]
	if call != nil {
		delete(c.controlCalls, frameID)
	}
	c.mu.Unlock()
	if call == nil {
		c.reportError(errProtocol("control reply for unknown frameId"))
		return
	}
	select {
	case call.reply <- f:
	default:
	}
}

// handleErrorFrame routes a server error by frameId (control) or requestId
// (business).
func (c *Client) handleErrorFrame(gen *activeConn, f *frame) {
	re := errorObjectFromFrame(f)
	if re == nil {
		c.reportError(errProtocol("error frame carried no error"))
		return
	}
	if frameID, ok, _ := f.optText("frameId"); ok && frameID != "" {
		c.mu.Lock()
		call := c.controlCalls[frameID]
		if call != nil {
			delete(c.controlCalls, frameID)
		}
		c.mu.Unlock()
		if call != nil {
			select {
			case call.reply <- f:
			default:
			}
			return
		}
	}
	if requestID, ok, _ := f.optText("requestId"); ok && requestID != "" {
		if c.settleByRequestID(gen, requestID, nil, re) {
			return
		}
	}
	c.reportError(re)
}

// registerControl registers one in-flight control exchange.
func (c *Client) registerControl(frameID, kind string) (*controlCall, *RelayError) {
	call := &controlCall{kind: kind, reply: make(chan *frame, 1)}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, clientClosedError()
	}
	c.controlCalls[frameID] = call
	return call, nil
}

func (c *Client) unregisterControl(frameID string) {
	c.mu.Lock()
	delete(c.controlCalls, frameID)
	c.mu.Unlock()
}

// exchangeControl sends one control frame and waits for its reply, bounded by
// AcceptTimeout and ctx.
func (c *Client) exchangeControl(ctx context.Context, frameID, kind string, request []byte) (*frame, *RelayError) {
	gen, cerr := c.checkUsable()
	if cerr != nil {
		return nil, cerr
	}
	call, regErr := c.registerControl(frameID, kind)
	if regErr != nil {
		return nil, regErr
	}
	defer c.unregisterControl(frameID)
	if werr := gen.writer.enqueueAndWait(ctx, request); werr != nil {
		return nil, werr
	}
	timeout := c.cfg.AcceptTimeout
	if timeout <= 0 {
		timeout = DefaultAcceptTimeout
	}
	timer := c.cfg.Clock.NewTimer(timeout)
	defer timer.Stop()
	select {
	case f := <-call.reply:
		if f.Type == frameError {
			if e := errorObjectFromFrame(f); e != nil {
				return nil, e
			}
			return nil, newRelayError(CodeInternalError, "malformed error reply")
		}
		return f, nil
	case <-timer.C():
		return nil, newRelayError(CodeAcceptTimeout, "no %s reply within %s", kind, timeout)
	case <-ctx.Done():
		return nil, newRelayError(CodeCancelled, "local wait ended").WithCause(ctx.Err())
	case <-c.lifecycleDone():
		return nil, clientClosedError()
	case <-gen.ctx.Done():
		return nil, newRelayError(CodeConnectionLost, "connection ended while waiting")
	}
}

// sleepWithClock waits for d or until ctx ends.
func sleepWithClock(ctx context.Context, clk Clock, d time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if d <= 0 {
		return nil
	}
	timer := clk.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C():
		return nil
	}
}

// lifecycleDone returns a channel closed when the client lifecycle ends.
func (c *Client) lifecycleDone() <-chan struct{} {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.supCtx == nil {
		closed := make(chan struct{})
		close(closed)
		return closed
	}
	return c.supCtx.Done()
}
