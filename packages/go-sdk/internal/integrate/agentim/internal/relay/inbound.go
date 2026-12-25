package relay

import (
	"bytes"
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// maxInboundEntries bounds the local dedup cache. It is deliberately larger
// than one session's capacity; eviction only ever drops finished entries.
const maxInboundEntries = 1024

type entryState int

const (
	entryPending entryState = iota
	entryRunning
	entryDone
)

type inboundEntry struct {
	deliveryID   string
	requestID    string
	senderUserID string
	groupID      string
	sessionID    string
	mode         Mode
	hash         string
	request      *RelayRequest

	state entryState
	// dedupExpiresAt keeps the dedup promise: while it is in the future the
	// entry may not be evicted, so a replay cannot reach the handler again.
	dedupExpiresAt  time.Time
	responded       bool
	response        []byte
	ackCh           chan struct{}
	cancelFn        context.CancelFunc
	cancelRequested bool
	cancelReported  bool
	releaseSent     bool
	// serverOnce 固定为收到投递时的会话能力，完成后不再占用历史去重名额。
	serverOnce bool
	ephemeral  bool
	dedupKey   string
	claimID    string
}

// inboundManager owns the single inbound handler registrations, the bounded
// per-delivery worker pool, local dedup and delivery_release.
type inboundManager struct {
	c *Client

	mu      sync.Mutex
	entries map[string]*inboundEntry
	order   []string
	// 包括正在等待持久登记完成的记录；存储持续失败时仍须真实背压。
	serverOnceEntries int

	slots      chan struct{}
	runSlots   chan struct{}
	closed     bool
	closeOnce  sync.Once
	lastPrune  time.Time
	pruneCount int
}

func newInboundManager(c *Client) *inboundManager {
	return &inboundManager{
		c:        c,
		entries:  make(map[string]*inboundEntry),
		slots:    make(chan struct{}, c.cfg.InboundCapacity),
		runSlots: make(chan struct{}, c.cfg.HandlerConcurrency),
	}
}

// OnRequest registers the single inbound sync handler. A second registration
// fails explicitly; the returned function unregisters it.
func (c *Client) OnRequest(handler RequestHandler) (func(), error) {
	if handler == nil {
		return nil, newRelayError(CodeInvalidArgument, "OnRequest requires a non-nil handler")
	}
	c.handlerMu.Lock()
	if c.requestHandler != nil {
		c.handlerMu.Unlock()
		return nil, newRelayError(CodeRequestConflict, "an OnRequest handler is already registered")
	}
	c.requestHandler = handler
	c.handlerMu.Unlock()
	c.refreshHandlerCapability()
	var once sync.Once
	return func() {
		once.Do(func() {
			c.handlerMu.Lock()
			if c.requestHandler != nil {
				c.requestHandler = nil
			}
			c.handlerMu.Unlock()
			c.refreshHandlerCapability()
		})
	}, nil
}

// Changing the handler requires a new authenticated presence generation. Never
// mutate the capability of an already frozen delivery snapshot.
func (c *Client) refreshHandlerCapability() {
	if !c.cfg.AdvertiseHandlerCapabilities {
		return
	}
	c.mu.Lock()
	gen := c.conn
	c.mu.Unlock()
	if gen != nil {
		gen.cancel()
		_ = gen.conn.CloseWithCode(1000, "handler capability changed")
	}
}

// OnMessage registers the single inbound async handler. A second
// registration fails explicitly; the returned function unregisters it.
func (c *Client) OnMessage(handler MessageHandler) (func(), error) {
	if handler == nil {
		return nil, newRelayError(CodeInvalidArgument, "OnMessage requires a non-nil handler")
	}
	c.handlerMu.Lock()
	if c.messageHandler != nil {
		c.handlerMu.Unlock()
		return nil, newRelayError(CodeRequestConflict, "an OnMessage handler is already registered")
	}
	c.messageHandler = handler
	c.handlerMu.Unlock()
	return func() {
		c.handlerMu.Lock()
		if c.messageHandler != nil {
			c.messageHandler = nil
		}
		c.handlerMu.Unlock()
	}, nil
}

func (m *inboundManager) requestHandler() RequestHandler {
	m.c.handlerMu.Lock()
	defer m.c.handlerMu.Unlock()
	return m.c.requestHandler
}

func (m *inboundManager) messageHandler() MessageHandler {
	m.c.handlerMu.Lock()
	defer m.c.handlerMu.Unlock()
	return m.c.messageHandler
}

func (m *inboundManager) close() {
	m.closeOnce.Do(func() {
		m.mu.Lock()
		m.closed = true
		entries := make([]*inboundEntry, 0, len(m.entries))
		for _, e := range m.entries {
			entries = append(entries, e)
		}
		m.mu.Unlock()
		for _, e := range entries {
			if e.cancelFn != nil {
				e.cancelFn()
			}
		}
	})
}

// handleDelivery processes one inbound delivery frame.
func (m *inboundManager) handleDelivery(gen *activeConn, f *frame) {
	req, perr := parseDeliveryFrame(f)
	if perr != nil {
		m.c.reportError(perr)
		return
	}
	hash, err := deliveryHash(req)
	if err != nil {
		m.c.reportError(errProtocol("cannot hash delivery %s: %v", req.DeliveryID, err))
		return
	}
	ephemeral := false
	if req.Mode == ModeSync && !req.Persist && m.c.cfg.EphemeralRequest != nil {
		// A failing classifier must preserve ordinary replay protection.
		func() {
			defer func() {
				if recover() != nil {
					ephemeral = false
				}
			}()
			ephemeral = m.c.cfg.EphemeralRequest(*req)
		}()
	}

	m.mu.Lock()
	if existing := m.entries[req.DeliveryID]; existing != nil {
		switch {
		case existing.hash != hash:
			m.mu.Unlock()
			m.c.reportError(errProtocol(
				"delivery %s was already seen with different immutable content", req.DeliveryID))
			return
		case existing.state == entryDone:
			response := existing.response
			sameSession := existing.sessionID == gen.sessionID
			m.mu.Unlock()
			if len(response) > 0 && sameSession {
				// Re-transmit the identical recorded response; the handler is
				// never re-invoked.
				_, _ = gen.writer.enqueue(response, true, false)
			}
			return
		default:
			// Already queued or running: deduplicate silently.
			m.mu.Unlock()
			return
		}
	}
	// 回收资格逐条确认：仅新来源携带的可信fence可使用IM来源防重；
	// 同连接收到的旧来源投递仍保留原窗口，不能仅凭welcome全局放开。
	serverOnce := gen.deliveryDedupMode == deliveryDedupServerOnce && gen.requestFenceMode == requestFenceSessionSeq && req.RequestFence != nil
	if serverOnce && m.serverOnceEntries >= m.c.cfg.InboundCapacity {
		m.mu.Unlock()
		m.rejectCapacity(gen, req, "inbound execution or unconfirmed completion capacity is exhausted")
		return
	}
	entry := &inboundEntry{
		deliveryID:     req.DeliveryID,
		requestID:      req.RequestID,
		senderUserID:   req.SenderUserID,
		groupID:        req.GroupID,
		sessionID:      gen.sessionID,
		mode:           req.Mode,
		hash:           hash,
		request:        req,
		ephemeral:      ephemeral,
		serverOnce:     serverOnce,
		dedupExpiresAt: time.Now().Add(m.cfgDedupTTL()),
	}
	m.entries[req.DeliveryID] = entry
	// 新模式的防重权威在 IM，热索引只保存实际在途条目，不积累历史完成序列。
	if entry.serverOnce {
		m.serverOnceEntries++
	}
	if !entry.serverOnce {
		m.order = append(m.order, req.DeliveryID)
	}
	if !entry.serverOnce && !m.evictLocked() && !ephemeral {
		// The cache is full of deliveries still inside their dedup window.
		// Evicting a live entry would let a replay re-enter the handler, so the
		// new delivery is refused instead. The entry is removed again so the
		// cache stays consistent.
		delete(m.entries, req.DeliveryID)
		m.order = m.order[:len(m.order)-1]
		m.mu.Unlock()
		m.rejectCapacity(gen, req, "inbound dedup cache is full of deliveries still inside their dedup window")
		return
	}
	m.mu.Unlock()

	select {
	case m.slots <- struct{}{}:
	default:
		// Capacity exhausted: record a local error and never fabricate a
		// business success. The inbound credit stays conservatively held.
		if entry.ephemeral || entry.serverOnce || m.c.cfg.DedupStore != nil {
			m.forget(entry) // No durable claim or execution occurred.
		} else {
			m.mu.Lock()
			entry.state = entryDone
			m.mu.Unlock()
		}
		m.rejectCapacity(gen, req, "inbound capacity is exhausted")
		return
	}
	if !m.claimDurable(gen, entry) {
		// 当前投递未进入业务，归还本代际额度；不把存储失败伪报成业务成功。
		if entry.serverOnce {
			m.release(gen, entry)
		}
		m.forget(entry)
		<-m.slots
		return
	}
	go m.runDelivery(gen, entry)
}

// rejectCapacity 不执行用户函数，使用有界写队列反馈真实 BUSY 并归还流控额度。
// 不为每次拒绝创建等待 ACK 的协程，避免过载时反而无限增长后台任务。
func (m *inboundManager) rejectCapacity(gen *activeConn, req *RelayRequest, message string) {
	failure := &RelayError{Code: CodeBusy, Message: message, RequestID: req.RequestID,
		GroupID: req.GroupID, Acceptance: AcceptanceAccepted, Execution: ExecutionNotStarted}
	m.c.reportError(failure)
	if gen == nil || gen.writer == nil {
		return
	}
	if req.Mode == ModeSync {
		response, err := encodeResponseFrame(req.RequestID, req.DeliveryID, req.GroupID,
			gen.authUserID, ResponseFailed, req.Persist, req.AcceptedAt, nil, failure)
		if err != nil {
			m.c.reportError(err)
		} else if _, err := gen.writer.enqueue(response, true, false); err != nil {
			m.c.reportError(err)
		}
	}
	m.release(gen, &inboundEntry{deliveryID: req.DeliveryID})
}

// evictLocked drops only entries that finished and whose dedup window has
// passed. It reports whether the cache is inside its bound afterwards, so the
// caller can refuse a new delivery instead of evicting live dedup state.
func (m *inboundManager) evictLocked() bool {
	now := time.Now()
	kept := m.order[:0]
	for _, deliveryID := range m.order {
		entry := m.entries[deliveryID]
		switch {
		case entry == nil:
			continue
		case entry.state != entryDone:
			// Still active: never evict.
			kept = append(kept, deliveryID)
		case entry.dedupExpiresAt.After(now):
			// Finished but still inside its dedup window: it may be replayed, so
			// it has to stay until the window ends.
			kept = append(kept, deliveryID)
		default:
			// Finished and past its window: the only entries that may be dropped.
			delete(m.entries, deliveryID)
		}
	}
	m.order = kept
	return len(m.order) <= maxInboundEntries
}

// cfgDedupTTL resolves the dedup retention, falling back to the frozen default.
func (m *inboundManager) cfgDedupTTL() time.Duration {
	if m.c.cfg.DedupTTL > 0 {
		return m.c.cfg.DedupTTL
	}
	return DefaultDedupTTL
}

// runDelivery executes one delivery on the bounded handler pool.
func (m *inboundManager) runDelivery(gen *activeConn, entry *inboundEntry) {
	defer m.retire(entry)
	defer func() {
		<-m.slots
	}()
	select {
	case m.runSlots <- struct{}{}:
	case <-gen.ctx.Done():
		m.finishEntry(entry, false)
		return
	}
	// Handler execution credit is independent of waiting for response_ack.
	// Delivery capacity and durable dedup remain held until normal retirement.
	releaseHandler := sync.OnceFunc(func() { <-m.runSlots })
	defer releaseHandler()

	if m.isClosed() {
		m.finishEntry(entry, false)
		return
	}

	ctx, cancel := context.WithCancel(gen.ctx)
	m.mu.Lock()
	entry.state = entryRunning
	entry.cancelFn = cancel
	cancelRequested := entry.cancelRequested
	m.mu.Unlock()
	defer cancel()

	if cancelRequested {
		// Cancelled before the handler started: prove not_started, never
		// invoke the business handler (F16).
		m.reportCancel(gen, entry, "cancelled")
		m.release(gen, entry)
		m.finishEntry(entry, false)
		return
	}

	if entry.mode == ModeSync {
		m.runSyncDelivery(gen, ctx, entry, releaseHandler)
	} else {
		m.runAsyncDelivery(gen, ctx, entry, releaseHandler)
	}
	m.release(gen, entry)
}

func (m *inboundManager) runSyncDelivery(gen *activeConn, ctx context.Context, entry *inboundEntry, releaseHandler func()) {
	handler := m.requestHandler()
	var (
		data json.RawMessage
		err  error
	)
	if handler == nil {
		err = newRelayError(CodeRemoteHandlerNotFound, "no OnRequest handler is registered")
	} else {
		data, err = m.invokeRequestHandler(ctx, handler, *entry.request)
	}
	releaseHandler()
	m.mu.Lock()
	cancelled := entry.cancelRequested
	m.mu.Unlock()

	if err != nil {
		if cancelled && ctx.Err() != nil {
			// The handler observed the cancel signal and stopped; only an
			// explicit handler end may report cancelled.
			m.reportCancel(gen, entry, "cancelled")
			m.finishEntry(entry, false)
			return
		}
		failure := businessFailure(err)
		// 业务错误也可能携带大 data，不能绕过本 Client/落库上限。
		if len(failure.Data) > 0 {
			if limitErr := checkConfiguredDataSize(failure.Data, m.c.cfg.MaxDataBytes, entry.request.Persist); limitErr != nil {
				failure = businessFailure(limitErr)
			}
		}
		response, ferr := encodeResponseFrame(entry.requestID, entry.deliveryID, entry.groupID,
			gen.authUserID, ResponseFailed, entry.request.Persist, entry.request.AcceptedAt, nil, failure)
		if ferr != nil {
			m.c.reportError(ferr)
			m.finishEntry(entry, false)
			return
		}
		m.sendResponseAndAwaitAck(gen, entry, response)
		if cancelled {
			m.reportCancel(gen, entry, "too_late")
		}
		return
	}
	if cancelled {
		// A result was produced despite the cancel intent.
		response, ferr := encodeResponseFrame(entry.requestID, entry.deliveryID, entry.groupID,
			gen.authUserID, ResponseCompleted, entry.request.Persist, entry.request.AcceptedAt, data, nil)
		if ferr != nil {
			m.c.reportError(ferr)
		} else {
			m.sendResponseAndAwaitAck(gen, entry, response)
		}
		m.reportCancel(gen, entry, "too_late")
		return
	}
	response, ferr := encodeResponseFrame(entry.requestID, entry.deliveryID, entry.groupID,
		gen.authUserID, ResponseCompleted, entry.request.Persist, entry.request.AcceptedAt, data, nil)
	if ferr != nil {
		m.c.reportError(ferr)
		m.finishEntry(entry, false)
		return
	}
	m.sendResponseAndAwaitAck(gen, entry, response)
}

func (m *inboundManager) runAsyncDelivery(gen *activeConn, ctx context.Context, entry *inboundEntry, releaseHandler func()) {
	handler := m.messageHandler()
	if handler == nil {
		m.c.reportError(newRelayError(CodeRemoteHandlerNotFound, "no OnMessage handler is registered"))
		m.finishEntry(entry, false)
		return
	}
	msg := RelayMessage{
		RequestID:    entry.request.RequestID,
		SenderUserID: entry.request.SenderUserID,
		TargetUserID: entry.request.TargetUserID,
		GroupID:      entry.request.GroupID,
		DeliveryID:   entry.request.DeliveryID,
		AcceptedAt:   entry.request.AcceptedAt,
		Persist:      entry.request.Persist,
		Data:         entry.request.Data,
	}
	var err error
	func() {
		defer func() {
			if r := recover(); r != nil {
				err = newRelayError(CodeRemoteError, "message handler panicked")
			}
		}()
		err = handler(ctx, msg)
	}()
	releaseHandler()
	m.mu.Lock()
	cancelled := entry.cancelRequested
	m.mu.Unlock()
	if err != nil {
		// Async failure is local only: never synthesize a business response
		// and never change the sender's accepted status.
		m.c.reportError(err)
		if cancelled && ctx.Err() != nil {
			m.reportCancel(gen, entry, "cancelled")
		}
	} else if cancelled {
		// The handler produced its result despite the cancel intent.
		m.reportCancel(gen, entry, "too_late")
	}
	m.finishEntry(entry, false)
}

// invokeRequestHandler runs the business handler with panic isolation.
func (m *inboundManager) invokeRequestHandler(ctx context.Context, handler RequestHandler, req RelayRequest) (data json.RawMessage, err error) {
	defer func() {
		if r := recover(); r != nil {
			data = nil
			err = newRelayError(CodeRemoteError, "request handler panicked")
		}
	}()
	data, err = handler(ctx, req)
	if err == nil && len(data) > 0 {
		// Handler results are validated exactly like caller data.
		if ferr := checkConfiguredDataSize(data, m.c.cfg.MaxDataBytes, req.Persist); ferr != nil {
			// 返回真实 DATA_TOO_LARGE，不把 SDK 的尺寸拒绝伪装成业务 REMOTE_ERROR。
			if ferr.Code == CodeDataTooLarge {
				return nil, ferr
			}
			return nil, newRelayError(CodeRemoteError, "handler result is not legal business data: %s", ferr.Message)
		}
	}
	return data, err
}

// handleResponseAck signals the waiting response sender.
func (m *inboundManager) handleResponseAck(f *frame, connections ...*activeConn) {
	deliveryID, err := f.text("deliveryId")
	if err != nil {
		m.c.reportError(err)
		return
	}
	m.mu.Lock()
	entry := m.entries[deliveryID]
	if entry != nil {
		requestID, hasRequestID, requestErr := f.optText("requestId")
		wrongSession := len(connections) != 0 && connections[0] != nil && entry.sessionID != connections[0].sessionID
		if requestErr != nil || (hasRequestID && requestID != entry.requestID) || wrongSession {
			m.mu.Unlock()
			m.c.reportError(errProtocol("response_ack does not match the frozen delivery"))
			return
		}
	}
	var ackCh chan struct{}
	if entry != nil {
		ackCh = entry.ackCh
	}
	m.mu.Unlock()
	if ackCh != nil {
		select {
		case ackCh <- struct{}{}:
		default:
		}
	}
}

// handleCancelIntent reacts to an IM->SDK cancel frame for one delivery.
func (m *inboundManager) handleCancelIntent(gen *activeConn, f *frame) {
	deliveryID, err := f.text("deliveryId")
	if err != nil || deliveryID == "" {
		// A cancel without a frozen deliveryId carries no target evidence.
		return
	}
	requestID, _, _ := f.optText("requestId")
	m.mu.Lock()
	entry := m.entries[deliveryID]
	if entry == nil {
		m.mu.Unlock()
		m.sendCancelResult(gen, deliveryID, requestID, "unknown")
		return
	}
	switch entry.state {
	case entryDone:
		m.mu.Unlock()
		m.sendCancelResult(gen, entry.deliveryID, entry.requestID, "too_late")
	case entryPending:
		entry.cancelRequested = true
		m.mu.Unlock()
		// The worker will observe the flag before starting and report
		// cancelled without ever invoking the handler.
	case entryRunning:
		entry.cancelRequested = true
		cancelFn := entry.cancelFn
		m.mu.Unlock()
		if cancelFn != nil {
			cancelFn()
		}
	}
}

func (m *inboundManager) sendCancelResult(gen *activeConn, deliveryID, requestID, state string) {
	frameBytes, err := encodeCancelResult(deliveryID, requestID, state)
	if err != nil {
		m.c.reportError(err)
		return
	}
	if _, werr := gen.writer.enqueue(frameBytes, true, false); werr != nil {
		m.c.reportError(werr)
	}
}

// reportCancel sends one cancel_result at most once per delivery.
func (m *inboundManager) reportCancel(gen *activeConn, entry *inboundEntry, state string) {
	m.mu.Lock()
	if entry.cancelReported {
		m.mu.Unlock()
		return
	}
	entry.cancelReported = true
	m.mu.Unlock()
	m.sendCancelResult(gen, entry.deliveryID, entry.requestID, state)
}

func (m *inboundManager) release(gen *activeConn, entry *inboundEntry) {
	m.mu.Lock()
	if entry.releaseSent {
		m.mu.Unlock()
		return
	}
	entry.releaseSent = true
	m.mu.Unlock()
	release, err := encodeDeliveryRelease(entry.deliveryID)
	if err != nil {
		m.c.reportError(err)
		return
	}
	// delivery_release returns the inbound credit exactly once. It is flow
	// control only: it never means business success.
	if _, werr := gen.writer.enqueue(release, true, false); werr != nil {
		m.c.reportError(werr)
	}
}

func (m *inboundManager) finishEntry(entry *inboundEntry, responded bool) {
	m.mu.Lock()
	entry.state = entryDone
	entry.responded = entry.responded || responded
	m.mu.Unlock()
}

func (m *inboundManager) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}

func (m *inboundManager) activeCount() int {
	return len(m.slots) + len(m.runSlots)
}

// deliveryHash is a local dedup fingerprint over the immutable delivery
// content (requester identity + requestId + frozen request fields + data).
func deliveryHash(req *RelayRequest) (string, error) {
	timeoutMs := int64(0)
	if req.Mode == ModeSync {
		timeoutMs = clampDurationToMillis(req.Timeout)
	}
	// 指纹包含完整 data 与请求字段，必须使用中继帧预算，不能受共享 JCS 的 8 MiB 默认值限制。
	// 不进行 HTML 转义，避免 <>& 将合法载荷膨胀六倍；规范化后的指纹算法与旧版本相同。
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode([]any{
		req.SenderUserID, req.RequestID, req.TargetUserID, req.GroupID,
		string(req.Mode), timeoutMs, string(req.TimeoutPolicy), req.Persist,
		req.AllowHistoryPull, req.IssuedAt, req.DedupEpoch, json.RawMessage(req.Data),
	})
	if err != nil {
		return "", err
	}
	canonical, err := jcs.CanonicalizeWithLimit(bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), MaxFrameBytes)
	if err != nil {
		return "", err
	}
	return jcs.HashBytes(canonical), nil
}
