package relay

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"
)

// Client is one relay client instance. New performs no I/O; Connect starts
// the client-owned lifecycle and returns once a welcome was accepted.
// Close is terminal: a new instance must be created to use the relay again.
type Client struct {
	cfg      Config
	provider CredentialProvider

	mu        sync.Mutex
	closed    bool
	state     ConnectionState
	conn      *activeConn
	supCtx    context.Context
	supCancel context.CancelFunc
	supDone   chan struct{}

	// 仅未知新字段导致握手拒绝时，下一次连接退回旧协议；一个实例最多降级一次。
	legacyDedupHello        bool
	memory                  memorySession
	deliveryMode            string
	returnEndpointID        string
	returnEndpointExpiresAt int64
	rotating                bool
	rotateDone              chan struct{}
	rotateErr               *RelayError
	everUp                  bool
	connectWaiters          []chan error
	lastConnectErr          error

	// Identity facts from the current welcome.
	userID           string
	sessionID        string
	dedupEpoch       string
	serverTimeOffset time.Duration

	budgets      outboundBudgets
	observers    observerQueue
	pendingSync  map[string]*outbound
	pendingAsync map[string]*outbound
	controlCalls map[string]*controlCall

	// recentSent is a bounded FIFO of request ids this client already sent,
	// used to classify a response as "late" instead of unknown.
	recentSent  map[string]struct{}
	recentOrder []string
	// broadcastSent marks sync requests whose first response completes the
	// call while every response continues to arrive as an independent event.
	broadcastSent map[string]struct{}

	// seenResponses is a bounded FIFO of delivery ids whose response was
	// already applied, so duplicate retransmissions are idempotent.
	seenResponses map[string]struct{}
	seenOrder     []string

	obsMu         sync.Mutex
	nextSubID     uint64
	stateSubs     map[uint64]func(ConnectionState)
	errSubs       map[uint64]func(error)
	lateSubs      map[uint64]func(*Response)
	broadcastSubs map[uint64]func(*Response)

	handlerMu      sync.Mutex
	requestHandler RequestHandler
	messageHandler MessageHandler

	inbound     *inboundManager
	diagnostics *requestDiagnosticSink
}

// activeConn is one live connection generation.
type activeConn struct {
	client *Client
	conn   TransportConn
	writer *frameWriter
	ctx    context.Context
	cancel context.CancelFunc

	lastInbound     atomic.Int64 // unix nanos of the last inbound frame
	rotateRequested atomic.Bool

	// 能力属于本条认证连接，旧会话的回调不能读取新会话模式。
	deliveryDedupMode       string
	requestFenceMode        string
	deliveryMode            string
	returnEndpointID        string
	returnEndpointExpiresAt int64
	// 序号与实际入队顺序在同一短临界区冻结；不在该锁内等待写出或回执。
	requestMu       sync.Mutex
	requestSequence int64
	// 仅计入尚未收到 IM 受理证据的请求，受 Client.mu 保护。
	admissionSync    int
	admissionAsync   int
	authUserID       string
	sessionID        string
	dedupEpoch       string
	serverTimeOffset time.Duration // local now - server time
}

// controlCall is one in-flight control exchange correlated by frameId
// (cancel_ack, request_state, history_page or a control error).
type controlCall struct {
	kind  string
	reply chan *frame
}

// outbound 只属于一次发送尝试，重试时仍保留原始信封。
type outbound struct {
	admission     *activeConn
	preparedGen   *activeConn
	rootDeadline  time.Time
	budgetHeld    bool
	retainedBytes int
	trace         *requestWriteTrace
	requestID     string
	mode          Mode
	broadcast     bool
	envelope      RetryEnvelope
	frame         []byte
	// 区分新发送与旧保存重试；无凭据旧 envelope 不得自动升级为新请求。
	isRetry bool

	done         chan struct{}
	acceptedDone chan struct{}
	enqueued     bool

	settled        bool
	result         *Response
	receipt        *Receipt
	err            *RelayError
	writeStarted   bool
	accepted       bool
	groupID        string
	acceptedAt     int64
	dedupExpiresAt int64
	persisted      bool
	deliveryID     string
	cancelState    CancelState
	execution      Execution
	waiterState    WaiterState

	// 服务端的 queued 可以缩短同步业务期限。
	businessDeadline       time.Time
	hasBusinessDeadline    bool
	memoryEndpointID       string
	memoryRequestExpiresAt int64
	memoryReplyExpiresAt   int64
	queuedCh               chan struct{}
}

// New validates the configuration and returns a client. It performs no I/O,
// starts no goroutine and reads no global credential.
func New(cfg Config, credentials CredentialProvider) (*Client, error) {
	normalized, err := cfg.withDefaults()
	if err != nil {
		return nil, err
	}
	if credentials == nil {
		credentials = normalized.CredentialProvider
	}
	if credentials == nil {
		return nil, errors.New("relay: a CredentialProvider is required")
	}
	if normalized.ClientInstanceID == "" {
		normalized.ClientInstanceID = normalized.IDs.NewID()
	}
	c := &Client{
		cfg:           normalized,
		provider:      credentials,
		state:         StateIdle,
		pendingSync:   make(map[string]*outbound),
		pendingAsync:  make(map[string]*outbound),
		controlCalls:  make(map[string]*controlCall),
		recentSent:    make(map[string]struct{}),
		broadcastSent: make(map[string]struct{}),
		seenResponses: make(map[string]struct{}),
		stateSubs:     make(map[uint64]func(ConnectionState)),
		errSubs:       make(map[uint64]func(error)),
		lateSubs:      make(map[uint64]func(*Response)),
		broadcastSubs: make(map[uint64]func(*Response)),
	}
	c.inbound = newInboundManager(c)
	c.diagnostics = newRequestDiagnosticSink(normalized.Diagnostics)
	return c, nil
}

// State returns the current lifecycle state.
func (c *Client) State() ConnectionState {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.state
}

// UserID returns the authenticated IM user id from the latest welcome, or ""
// when never connected.
func (c *Client) UserID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.userID
}

// DeliveryMode returns the negotiated relay delivery mode (e.g. "memory_wait_v1").
func (c *Client) DeliveryMode() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.deliveryMode
}

// ReturnEndpointID returns the current recoverable memory return endpoint id, if any.
func (c *Client) ReturnEndpointID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.returnEndpointID
}

// ReturnEndpointExpiresAt returns the Unix millis expiration of the current memory endpoint.
func (c *Client) ReturnEndpointExpiresAt() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.returnEndpointExpiresAt
}

// ClientInstanceID returns the stable per-instance id declared in hello.
func (c *Client) ClientInstanceID() string { return c.cfg.ClientInstanceID }

// BindClientInstanceID replaces the construction-time placeholder before the
// first connection starts. The unified AG message client uses it to share one
// store-backed installation identity across its independent relay and group
// message links. Once a relay connection attempt begins the identity is frozen.
func (c *Client) BindClientInstanceID(id string) error {
	if id == "" || len(id) > RequestIDMaxBytes {
		return &RelayError{Code: CodeInvalidArgument, Message: "clientInstanceId is invalid"}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.state != StateIdle {
		return &RelayError{Code: CodeRequestConflict, Message: "clientInstanceId cannot change after connect"}
	}
	c.cfg.ClientInstanceID = id
	return nil
}

func (c *Client) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// 控制调用只检查连接是否可用，不参与业务请求的端点轮换。
func (c *Client) checkUsable() (*activeConn, *RelayError) {
	return c.connectionForSend(false)
}

func (c *Client) connectionForSend(requireFreshEndpoint bool) (*activeConn, *RelayError) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, clientClosedError()
	}
	// 轮换可能在首次检查通过后才开始。尚未入队的新请求可以等轮换完成后重新准备。
	if requireFreshEndpoint && c.rotating {
		return nil, preparedConnectionChanged()
	}
	if c.conn == nil || c.state != StateConnected {
		return nil, newRelayError(CodeLocalOffline, "relay client is not connected")
	}
	return c.conn, nil
}

// ---------------------------------------------------------------------------
// Observers
// ---------------------------------------------------------------------------

// OnConnectionState registers a connection state observer and returns its
// unsubscribe function. Observers are separate from business handlers and
// their return values never affect a business response.
func (c *Client) OnConnectionState(fn func(ConnectionState)) func() {
	if fn == nil {
		return func() {}
	}
	c.obsMu.Lock()
	id := c.nextSubID
	c.nextSubID++
	c.stateSubs[id] = fn
	c.obsMu.Unlock()
	return func() {
		c.obsMu.Lock()
		delete(c.stateSubs, id)
		c.obsMu.Unlock()
	}
}

// OnError registers a local-error observer (inbound processing failures and
// late send failures) and returns its unsubscribe function.
func (c *Client) OnError(fn func(error)) func() {
	if fn == nil {
		return func() {}
	}
	c.obsMu.Lock()
	id := c.nextSubID
	c.nextSubID++
	c.errSubs[id] = fn
	c.obsMu.Unlock()
	return func() {
		c.obsMu.Lock()
		delete(c.errSubs, id)
		c.obsMu.Unlock()
	}
}

// OnLateResponse 观察原调用结束后的回包，不会再次完成原调用。
// 通知按 Client 顺序异步执行；队列有界，溢出计入 OutboundSnapshot.ObserverDropped。
// 回调仍应及时返回；Close 不等待阻塞中的用户回调。
func (c *Client) OnLateResponse(fn func(*Response)) func() {
	if fn == nil {
		return func() {}
	}
	c.obsMu.Lock()
	id := c.nextSubID
	c.nextSubID++
	c.lateSubs[id] = fn
	c.obsMu.Unlock()
	return func() {
		c.obsMu.Lock()
		delete(c.lateSubs, id)
		c.obsMu.Unlock()
	}
}

// OnBroadcastResponse observes every distinct device result for a broadcast
// request, including a result that races ahead of the admission ACK. The
// business layer receives each response as-is and decides how to use it.
func (c *Client) OnBroadcastResponse(fn func(*Response)) func() {
	if fn == nil {
		return func() {}
	}
	c.obsMu.Lock()
	id := c.nextSubID
	c.nextSubID++
	c.broadcastSubs[id] = fn
	c.obsMu.Unlock()
	return func() {
		c.obsMu.Lock()
		delete(c.broadcastSubs, id)
		c.obsMu.Unlock()
	}
}

func (c *Client) emitState(state ConnectionState) {
	c.obsMu.Lock()
	subs := make([]func(ConnectionState), 0, len(c.stateSubs))
	for _, fn := range c.stateSubs {
		subs = append(subs, fn)
	}
	c.obsMu.Unlock()
	for _, fn := range subs {
		func() {
			defer func() { _ = recover() }()
			fn(state)
		}()
	}
}

func (c *Client) reportError(err error) {
	if err == nil {
		return
	}
	c.obsMu.Lock()
	subs := make([]func(error), 0, len(c.errSubs))
	for _, fn := range c.errSubs {
		subs = append(subs, fn)
	}
	c.obsMu.Unlock()
	for _, fn := range subs {
		func() {
			defer func() { _ = recover() }()
			fn(err)
		}()
	}
}

func (c *Client) emitLateResponse(resp *Response) {
	c.obsMu.Lock()
	subs := make([]func(*Response), 0, len(c.lateSubs))
	for _, fn := range c.lateSubs {
		subs = append(subs, fn)
	}
	c.obsMu.Unlock()
	if len(subs) == 0 {
		return
	}
	c.observers.enqueue(len(resp.Data)+1024, func() {
		for _, fn := range subs {
			func() { defer func() { _ = recover() }(); fn(resp) }()
		}
	})
}

func (c *Client) emitBroadcastResponse(resp *Response) {
	c.obsMu.Lock()
	subs := make([]func(*Response), 0, len(c.broadcastSubs))
	for _, fn := range c.broadcastSubs {
		subs = append(subs, fn)
	}
	c.obsMu.Unlock()
	for _, fn := range subs {
		func() { defer func() { _ = recover() }(); fn(resp) }()
	}
}

// ---------------------------------------------------------------------------
// small bounded FIFO helpers
// ---------------------------------------------------------------------------

const recentSentLimit = 1024

func (c *Client) rememberSentLocked(requestID string) {
	if _, ok := c.recentSent[requestID]; ok {
		return
	}
	if len(c.recentOrder) >= recentSentLimit {
		oldest := c.recentOrder[0]
		c.recentOrder = c.recentOrder[1:]
		delete(c.recentSent, oldest)
		if c.pendingSync[oldest] == nil {
			delete(c.broadcastSent, oldest)
		}
	}
	c.recentSent[requestID] = struct{}{}
	c.recentOrder = append(c.recentOrder, requestID)
}

const seenResponseLimit = 1024

func (c *Client) markResponseSeenLocked(deliveryID string) bool {
	if deliveryID == "" {
		return true
	}
	if _, ok := c.seenResponses[deliveryID]; ok {
		return false
	}
	if len(c.seenOrder) >= seenResponseLimit {
		oldest := c.seenOrder[0]
		c.seenOrder = c.seenOrder[1:]
		delete(c.seenResponses, oldest)
	}
	c.seenResponses[deliveryID] = struct{}{}
	c.seenOrder = append(c.seenOrder, deliveryID)
	return true
}

func (c *Client) setStateLocked(state ConnectionState) {
	c.state = state
}

func (c *Client) setState(state ConnectionState) {
	c.mu.Lock()
	if c.closed || c.state == state {
		c.mu.Unlock()
		return
	}
	c.state = state
	c.mu.Unlock()
	c.emitState(state)
}

// issuedAtNow renders local time on the server timeline using the welcome
// clock offset. Retries keep the value frozen in the envelope.
func (g *activeConn) issuedAtNow() int64 {
	return g.client.cfg.Clock.Now().Add(-g.serverTimeOffset).UnixMilli()
}
