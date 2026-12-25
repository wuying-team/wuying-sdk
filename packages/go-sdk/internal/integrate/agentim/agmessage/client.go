package agmessage

import (
	"context"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"nhooyr.io/websocket"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/backoff"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// Link identifies one of the two independent long connections.
type Link string

const (
	// LinkGroupMessage is the virtual-group message link (agmsg/v1).
	LinkGroupMessage Link = "group_message"
	// LinkControlRelay is the control relay link (relay/v1). It is optional
	// and never gates the group message link.
	LinkControlRelay Link = "control_relay"
)

// LinkState is the public per-link lifecycle state. The two links transition
// independently: a failed control relay never blocks the group message link.
type LinkState string

const (
	LinkConnecting    LinkState = "connecting"
	LinkAuthenticated LinkState = "authenticated"
	LinkSyncing       LinkState = "syncing"
	LinkReady         LinkState = "ready"
	LinkDegraded      LinkState = "degraded"
	LinkClosed        LinkState = "closed"
)

// activeConn is one live agmsg connection generation.
type activeConn struct {
	client *Client
	conn   TransportConn
	writer *frameWriter
	ctx    context.Context
	cancel context.CancelFunc

	lastInbound atomic.Int64

	// streamOK is true only after the welcome of this generation echoed the
	// negotiated stream mode; stream packets are refused before that echo.
	streamOK            atomic.Bool
	batchOK             atomic.Bool
	welcomed            atomic.Bool
	drainV1             atomic.Bool
	streamBatchOK       atomic.Bool
	dataLimit256K       atomic.Bool
	maxPublishDataBytes atomic.Int64
	drainNotice         atomic.Pointer[drainInfo]
	clockOffsetMs       atomic.Int64

	sessionID    string
	userID       string
	serverTimeMs int64
}

// pendingExchange is one in-flight frame exchange correlated by frameId.
type pendingExchange struct {
	// 仅显式启用的新durable合批诊断设置；其他exchange保持nil。
	batchTrace *batchAttemptTrace
	kind       string
	reply      chan *frame
}

// Client is one agmessage client. New performs no I/O; Connect starts the
// client-owned lifecycle. Close is terminal.
type Client struct {
	demand   *onDemandSync
	cfg      Config
	provider CredentialProvider
	store    MessageStateStore
	idStore  AtomicInstanceIDStore
	control  *relay.Client

	mu               sync.Mutex
	closed           bool
	groupLink        *activeConn
	groupState       LinkState
	controlState     LinkState
	supCtx           context.Context
	supCancel        context.CancelFunc
	supDone          chan struct{}
	lastDisconnectedAt time.Time
	lastConnWelcomed   bool
	everUp             bool
	connectWaiters   []chan error
	clientInstanceID string
	userID           string
	sessionID        string
	pending          map[string]*pendingExchange
	publishByClient  map[string]string

	obsMu       sync.Mutex
	nextSubID   uint64
	groupSubs   map[uint64]func(LinkState)
	controlSubs map[uint64]func(LinkState)
	errSubs     map[uint64]func(error)

	handlerMu        sync.Mutex
	durableHandler   DurableHandler
	transientHandler TransientHandler
	streamHandler    StreamHandler

	streams *streamSendLocks
	// streamOutbox is the optional atomic stream packet capability of the
	// store; nil means stream publishes fail closed before any frame is
	// written.
	streamOutbox AtomicStreamOutboxStore
	streamBatch  *streamBatchSender
	batchSender  *durableBatchSender

	inbound *inboundManager
	devices *deviceMonitor

	backfillMu     sync.Mutex
	backfills      map[historyRunKey]*historyRun
	syncGate       chan struct{} // 串行化全量发现/对账pass，不为每个群或每条消息创建额外任务。
	progressMu     sync.Mutex
	syncProgress   InitialSyncProgress
	progressSubs   map[uint64]func(InitialSyncProgress)
	progressNextID uint64
}

// New validates the configuration and returns a client. It performs no I/O,
// starts no goroutine and reads no credential. A store that lacks the atomic
// identity capability is rejected here: refusing to connect is the only safe
// behavior, because generating a fresh id per process start would silently
// change the install identity.
func New(cfg Config, credentials CredentialProvider) (*Client, error) {
	normalized, err := cfg.withDefaults()
	if err != nil {
		return nil, err
	}
	if credentials == nil {
		credentials = normalized.CredentialProvider
	}
	if credentials == nil {
		return nil, errors.New("agmessage: a relay.CredentialProvider is required")
	}
	idStore, ok := normalized.Store.(AtomicInstanceIDStore)
	if !ok {
		return nil, &AGMessageError{
			Code: CodeUnauthorized,
			Message: "the injected MessageStateStore does not implement AtomicInstanceIDStore; " +
				"refusing to connect because a non-atomic store could generate a new client instance id on restart",
		}
	}
	c := &Client{
		cfg:             normalized,
		provider:        credentials,
		store:           normalized.Store,
		idStore:         idStore,
		groupState:      LinkConnecting,
		controlState:    LinkDegraded,
		pending:         make(map[string]*pendingExchange),
		publishByClient: make(map[string]string),
		syncGate:        make(chan struct{}, 1),
		progressSubs:    make(map[uint64]func(InitialSyncProgress)),
		groupSubs:       make(map[uint64]func(LinkState)),
		controlSubs:     make(map[uint64]func(LinkState)),
		errSubs:         make(map[uint64]func(error)),
	}
	c.inbound = newInboundManager(c)
	c.streams = newStreamSendLocks(normalized.Clock)
	c.streamOutbox, _ = normalized.Store.(AtomicStreamOutboxStore)
	c.streamBatch = newStreamBatchSender(c)
	if normalized.DurableBatch != nil && normalized.DurableBatch.Enabled {
		if normalized.Role != RoleMachine || normalized.DisableGroupMessage {
			return nil, errors.New("durable batch requires machine message role")
		}
		store, ok := normalized.Store.(AtomicDurableBatchStore)
		if !ok {
			return nil, errors.New("durable batch requires AtomicDurableBatchStore")
		}
		explicitMaxBytes := normalized.DurableBatch.MaxBytes > 0
		cfg, e := normalized.DurableBatch.effective()
		if e != nil {
			return nil, e
		}
		c.batchSender = newDurableBatchSender(c, store, cfg)
		c.batchSender.explicitMaxBytes = explicitMaxBytes
	}
	if !c.publishOnly() && !normalized.InitialSync.WaitForAllGroups {
		c.demand = newOnDemand(c)
	}
	c.devices = newDeviceMonitor(c)
	if normalized.DisableGroupMessage {
		c.groupState = LinkClosed
	}
	if normalized.ControlRelay != nil {
		controlConfig := *normalized.ControlRelay
		// 两条物理连接使用同一接入方，但各自独立握手和生命周期。
		controlConfig.ClientID = normalized.ClientID
		if controlConfig.DedupStore == nil {
			controlConfig.DedupStore, _ = normalized.Store.(relay.DedupStore)
		}
		ctl, cerr := relay.New(controlConfig, credentials)
		if cerr != nil {
			return nil, fmt.Errorf("agmessage: control relay config: %w", cerr)
		}
		c.control = ctl
		c.controlState = LinkConnecting
		ctl.OnConnectionState(func(s relay.ConnectionState) {
			if s == relay.StateConnected {
				if messageUser := c.UserID(); messageUser != "" && ctl.UserID() != messageUser {
					c.reportError(newError(CodeUnauthorized, "relay and group message identities differ"))
					_ = ctl.Close()
					c.setControlState(LinkDegraded)
					return
				}
			}
			c.setControlState(mapControlState(s))
		})
	}
	return c, nil
}

func mapControlState(s relay.ConnectionState) LinkState {
	switch s {
	case relay.StateConnecting, relay.StateAuthenticating:
		return LinkConnecting
	case relay.StateConnected:
		return LinkReady
	case relay.StateReconnecting:
		return LinkDegraded
	case relay.StateClosed:
		return LinkClosed
	default:
		return LinkConnecting
	}
}

// LinkState returns the current state of one link. The states are observable
// independently; the group message link never waits for the control relay.
func (c *Client) LinkState(link Link) LinkState {
	c.mu.Lock()
	defer c.mu.Unlock()
	if link == LinkControlRelay {
		return c.controlState
	}
	return c.groupState
}

// OnLinkState registers an observer for one link and returns its unsubscribe
// function. SubscriptionListener panics never affect the client.
func (c *Client) OnLinkState(link Link, fn func(LinkState)) func() {
	if fn == nil {
		return func() {}
	}
	c.obsMu.Lock()
	id := c.nextSubID
	c.nextSubID++
	if link == LinkControlRelay {
		c.controlSubs[id] = fn
	} else {
		c.groupSubs[id] = fn
	}
	c.obsMu.Unlock()
	return func() {
		c.obsMu.Lock()
		if link == LinkControlRelay {
			delete(c.controlSubs, id)
		} else {
			delete(c.groupSubs, id)
		}
		c.obsMu.Unlock()
	}
}

// OnError registers a local-error observer and returns its unsubscribe
// function. Errors are sanitized and never contain the token.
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

func (c *Client) emitLinkState(link Link, state LinkState) {
	c.obsMu.Lock()
	subs := make([]func(LinkState), 0)
	if link == LinkControlRelay {
		for _, fn := range c.controlSubs {
			subs = append(subs, fn)
		}
	} else {
		for _, fn := range c.groupSubs {
			subs = append(subs, fn)
		}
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

func (c *Client) setGroupState(state LinkState) {
	c.mu.Lock()
	if c.closed || c.groupState == state {
		c.mu.Unlock()
		return
	}
	c.groupState = state
	c.mu.Unlock()
	c.emitLinkState(LinkGroupMessage, state)
}

func (c *Client) setControlState(state LinkState) {
	c.mu.Lock()
	if c.closed || c.controlState == state {
		c.mu.Unlock()
		return
	}
	c.controlState = state
	c.mu.Unlock()
	c.devices.onLinkState(state)
	c.emitLinkState(LinkControlRelay, state)
}

// UserID returns the authenticated IM user id from the latest welcome, or ""
// when never connected.
func (c *Client) UserID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.userID
}

// SessionID returns the current session id from the latest welcome.
func (c *Client) SessionID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sessionID
}

// ClientInstanceID returns the stable per-instance id declared in hello. It is
// empty until the store was read.
func (c *Client) ClientInstanceID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.clientInstanceID
}

// createConnectError builds the sanitized public failure of one attempt.
func createConnectError(code ErrorCode, message string) *AGMessageError {
	return &AGMessageError{Code: code, Message: message}
}

// connectError is the internal per-attempt failure. Its message never carries
// provider text, which could contain a credential.
type connectError struct {
	err *AGMessageError
}

func (e *connectError) Error() string           { return e.err.Error() }
func (e *connectError) public() *AGMessageError { return e.err }
func newConnectError(code ErrorCode, msg string) error {
	return &connectError{err: createConnectError(code, msg)}
}

// Connect starts the client lifecycle and returns once the group message link
// reached ready. The ctx only limits this caller's wait, including initial
// synchronization; only Close terminates the client-owned lifecycle.
// The control relay link, when configured, runs
// independently and is never required for readiness.
func (c *Client) Connect(ctx context.Context) error {
	if c.cfg.DisableGroupMessage {
		return newError(CodeInvalidArgument, "group message link is disabled")
	}
	// 已取消的调用不创建连接、读取身份或启动后台任务。
	if err := ctx.Err(); err != nil {
		return err
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return clientClosedError()
	}
	if c.groupState == LinkReady && c.groupLink != nil {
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
		// 超时只撤销本次等待，不能重置Client生命周期或影响其他等待者。
		// 群初始化、中继和已入队请求继续由各自现有循环推进，统一由Close结束。
		c.connectWaiters = removeWaiter(c.connectWaiters, waiter)
		c.mu.Unlock()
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

// Close stops the client: reconnect is cancelled, the socket is closed and
// every pending waiter fails. Close is idempotent.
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
	gen := c.groupLink
	c.groupState = LinkClosed
	c.controlState = LinkClosed
	waiters := c.connectWaiters
	c.connectWaiters = nil
	pending := c.pending
	c.pending = make(map[string]*pendingExchange)
	// Close后不再接收发布回执；释放保留Client对象时仍可达的关联表。
	c.publishByClient = make(map[string]string)
	c.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if c.batchSender != nil {
		c.batchSender.close()
	}
	if gen != nil {
		gen.writer.close(errors.New("client closed"))
		_ = gen.conn.CloseWithCode(1000, "client closed")
		gen.cancel()
	}
	if c.control != nil {
		_ = c.control.Close()
	}
	for _, w := range waiters {
		select {
		case w <- clientClosedError():
		default:
		}
	}
	for _, ex := range pending {
		select {
		case ex.reply <- nil:
		default:
		}
	}
	c.inbound.close()
	c.devices.close()

	if done != nil {
		select {
		case <-done:
		case <-time.After(shutdownWait):
		}
	}
	if c.demand != nil {
		c.demand.mu.Lock()
		c.demand.recovery = nil
		c.demand.mu.Unlock()
	}
	c.emitLinkState(LinkGroupMessage, LinkClosed)
	c.emitLinkState(LinkControlRelay, LinkClosed)
	return nil
}

func (c *Client) startSupervisorLocked() {
	c.supCtx, c.supCancel = context.WithCancel(context.Background())
	done := make(chan struct{})
	c.supDone = done
	ctx := c.supCtx
	if c.cfg.DisableGroupMessage {
		close(done)
	} else {
		go func() {
			defer close(done)
			c.supervise(ctx)
		}()
	}
	if c.control != nil {
		// 每个Client只启动一次；首次存储故障由同一协程退避恢复，连接重建交给relay。
		go c.bootstrapControl(ctx)
	}
	if !c.cfg.DisableGroupMessage && c.cfg.ReconcileInterval > 0 {
		go c.reconcileLoop(ctx)
	}
}

type drainDisconnectError struct {
	reason      string
	jitterMinMs int
	jitterMaxMs int
}

func (e *drainDisconnectError) Error() string {
	if e.reason != "" {
		return "server draining: " + e.reason
	}
	return "server draining (1001)"
}

func (c *Client) effectivePublishDataBytes() int {
	c.mu.Lock()
	gen := c.groupLink
	c.mu.Unlock()
	if gen != nil && gen.dataLimit256K.Load() {
		if n := int(gen.maxPublishDataBytes.Load()); n > 0 && n <= MaxDataBytes {
			return n
		}
	}
	return DefaultPublishDataBytes
}

func (c *Client) drainJitterDelay(minMs, maxMs int) time.Duration {
	if minMs <= 0 {
		minMs = defaultDrainJitterMinMs
	}
	if maxMs < minMs {
		maxMs = max(defaultDrainJitterMaxMs, minMs)
	}
	if maxMs == minMs {
		return time.Duration(minMs) * time.Millisecond
	}
	span := int64(maxMs - minMs + 1)
	offset := span / 2
	if c.cfg.Rand != nil {
		offset = c.cfg.Rand.Int63n(span)
	}
	return time.Duration(int64(minMs)+offset) * time.Millisecond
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
		c.lastConnWelcomed = false
		c.mu.Unlock()
		if everUp {
			c.setGroupState(LinkDegraded)
		} else {
			c.setGroupState(LinkConnecting)
		}
		err := c.runConnection(ctx)
		if ctx.Err() != nil {
			return
		}
		c.mu.Lock()
		welcomed := c.lastConnWelcomed
		if welcomed {
			c.lastDisconnectedAt = c.cfg.Clock.Now()
		}
		c.mu.Unlock()
		if welcomed {
			// 连接完成过 welcome 握手后清零指数退避，防止长驻进程历经多轮滚版后吃满最大退避。
			attempt = 0
		}
		var drainErr *drainDisconnectError
		if errors.As(err, &drainErr) {
			if sleepErr := c.sleep(ctx, c.drainJitterDelay(drainErr.jitterMinMs, drainErr.jitterMaxMs)); sleepErr != nil {
				return
			}
			continue
		}
		if err != nil {
			c.noteConnectFailure(err)
		}
		attempt++
		policy := backoff.Policy{
			MaxAttempts: 1 << 30,
			BaseDelay:   reconnectInitialBackoff,
			MaxDelay:    reconnectMaxBackoff,
		}
		if sleepErr := c.sleep(ctx, backoff.Delay(c.cfg.Rand, policy, attempt)); sleepErr != nil {
			return
		}
	}
}

func (c *Client) noteConnectFailure(err error) {
	var ce *connectError
	var public error = err
	if errors.As(err, &ce) {
		public = ce.public()
	}
	c.mu.Lock()
	waiters := c.connectWaiters
	c.connectWaiters = nil
	c.mu.Unlock()
	for _, w := range waiters {
		select {
		case w <- public:
		default:
		}
	}
}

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

// runConnection performs one dial + hello + welcome exchange, runs the
// initial sync and then pumps frames until the connection ends.
func (c *Client) runConnection(ctx context.Context) error {
	c.setGroupState(LinkConnecting)
	instanceID, idErr := c.ensureInstanceID(ctx)
	if idErr != nil {
		return newConnectError(idErr.Code, idErr.Message)
	}
	cred, err := c.provider.GetCredential(ctx)
	if err != nil {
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
		return newConnectError(CodeInternal, "websocket dial failed")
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

	c.mu.Lock()
	c.groupLink = gen
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.groupLink == gen {
			c.groupLink = nil
		}
		c.mu.Unlock()
		gen.writer.close(errors.New("connection ended"))
		genCancel()
		_ = conn.CloseWithCode(1000, "closing")
	}()

	hello, encErr := encodeHelloWithOptions(instanceID, c.cfg.RunForm, cred.Token, c.cfg.identityKind(), !c.publishOnly(), sdkinfo.New(c.cfg.ClientID))
	if encErr != nil {
		return newConnectError(encErr.Code, encErr.Message)
	}
	baseHello := append([]byte(nil), hello...)
	baseSuffix := ""
	if c.batchSender != nil {
		baseSuffix += `,"durableBatchMode":"ordered_v1"`
	}
	if c.demand != nil {
		baseSuffix += `,"groupSyncMode":"on_demand"`
	}
	if c.cfg.StreamMode != "" {
		baseSuffix += `,"streamMode":"` + StreamModeReplayV1 + `"`
	}
	// 严格按服务端特性上线顺序追加可选扩展，供老网关同连接 0ms 精准截断降级（严禁使用 map 序列化）。
	extDrain := true
	extStreamBatch := c.cfg.StreamMode == StreamModeReplayV1
	extDataLimit := true
	buildHello := func() []byte {
		s := baseSuffix
		if extDrain {
			s += `,"drainMode":"` + DrainModeV1 + `"`
		}
		if extStreamBatch {
			s += `,"streamBatchMode":"` + StreamBatchModeOrderedV1 + `"`
		}
		if extDataLimit {
			s += `,"dataLimitMode":"` + DataLimitMode256KV1 + `"`
		}
		if s == "" {
			return baseHello
		}
		out := make([]byte, 0, len(baseHello)+len(s))
		out = append(out, baseHello[:len(baseHello)-1]...)
		out = append(out, s...)
		out = append(out, '}')
		return out
	}
	if werr := gen.writer.write(genCtx, buildHello()); werr != nil {
		return newConnectError(CodeInternal, "writing hello failed")
	}
	welcome, herr := c.awaitWelcome(genCtx, gen, func(errMsg string) ([]byte, bool) {
		if !extDrain && !extStreamBatch && !extDataLimit {
			return nil, false
		}
		switch {
		case strings.Contains(errMsg, "dataLimitMode"):
			extDataLimit = false
		case strings.Contains(errMsg, "streamBatchMode"):
			extStreamBatch = false
			extDataLimit = false
		default:
			extDrain = false
			extStreamBatch = false
			extDataLimit = false
		}
		return buildHello(), true
	})
	if herr != nil {
		return newConnectError(herr.Code, herr.Message)
	}
	gen.drainV1.Store(welcome.DrainMode == DrainModeV1)
	gen.streamBatchOK.Store(c.cfg.StreamMode == StreamModeReplayV1 && welcome.StreamBatchMode == StreamBatchModeOrderedV1)
	if welcome.DataLimitMode == DataLimitMode256KV1 && welcome.MaxPublishDataBytes > 0 {
		limit := welcome.MaxPublishDataBytes
		if limit > MaxDataBytes {
			limit = MaxDataBytes
		}
		gen.dataLimit256K.Store(true)
		gen.maxPublishDataBytes.Store(limit)
	} else {
		gen.dataLimit256K.Store(false)
		gen.maxPublishDataBytes.Store(DefaultPublishDataBytes)
	}
	if c.demand != nil && welcome.GroupSyncMode != "on_demand" {
		return newConnectError(CodeUnsupportedVersion, "server did not negotiate on-demand synchronization")
	}
	if c.cfg.StreamMode != "" {
		if welcome.StreamMode != StreamModeReplayV1 {
			return newConnectError(CodeUnsupportedVersion, "server did not negotiate the stream replay mode")
		}
		gen.streamOK.Store(true)
		if welcome.ServerTimeMs > 0 {
			gen.clockOffsetMs.Store(welcome.ServerTimeMs - c.cfg.Clock.Now().UnixMilli())
		}
	}
	if c.batchSender != nil {
		if welcome.DurableBatchMode != durableBatchMode || welcome.DurableBatchOwnerUserID == "" || len(welcome.DurableBatchOwnerUserID) > 128 {
			return newConnectError(CodeUnsupportedVersion, "server did not negotiate ordered durable batch")
		}
	}
	if c.cfg.Role != "" {
		if welcome.IdentityKind == "" || welcome.ReceiveGroupMessages == nil {
			return newConnectError(CodeUnsupportedVersion, "server did not confirm role and receive mode")
		}
		if welcome.IdentityKind != c.cfg.identityKind() {
			return newConnectError(CodeUnauthorized, "verified role differs")
		}
		if *welcome.ReceiveGroupMessages != !c.publishOnly() {
			return newConnectError(CodeUnsupportedVersion, "server did not confirm receive mode")
		}
	}

	c.mu.Lock()
	if cred.UserID != "" && cred.UserID != welcome.UserID {
		c.mu.Unlock()
		return newConnectError(CodeUnauthorized, "welcome user does not match the credential declaration")
	}
	if c.userID != "" && c.userID != welcome.UserID {
		c.mu.Unlock()
		return newConnectError(CodeUnauthorized, "authenticated identity changed on reconnect; create a new client")
	}
	if c.control != nil && c.control.UserID() != "" && c.control.UserID() != welcome.UserID {
		c.mu.Unlock()
		return newConnectError(CodeUnauthorized, "relay and group message identities differ")
	}
	c.userID = welcome.UserID
	c.sessionID = welcome.SessionID
	c.lastConnWelcomed = true
	c.mu.Unlock()
	gen.welcomed.Store(true)
	gen.userID = welcome.UserID
	gen.sessionID = welcome.SessionID
	gen.serverTimeMs = welcome.ServerTimeMs

	c.setGroupState(LinkAuthenticated)
	gen.startHeartbeat()
	// 断连期间错过的流包在重连后由worker主动补齐（保留同一Client内的流游标），不等待新Push。
	c.inbound.reconnectCatchup(gen)

	readErr := make(chan error, 1)
	go func() {
		err := c.readLoop(gen)
		// Cancel generation-bound sync immediately, not after its last exchange
		// times out. A disconnected generation must never announce Ready.
		genCancel()
		readErr <- err
	}()
	if c.batchSender != nil {
		if err := c.batchSender.activate(c.supCtx, welcome.UserID+"\x00"+welcome.DurableBatchOwnerUserID); err != nil {
			return err
		}
		gen.batchOK.Store(true)
		c.batchSender.notify()
	}

	if err := c.runInitialSync(genCtx, gen); err != nil {
		return err
	}
	return <-readErr
}

// ensureInstanceID resolves the stable instance id from the injected store.
// It fails closed: an identity error never degrades into a locally generated
// id.
func (c *Client) ensureInstanceID(ctx context.Context) (string, *AGMessageError) {
	c.mu.Lock()
	cached := c.clientInstanceID
	c.mu.Unlock()
	if cached != "" {
		return cached, nil
	}
	id, err := c.idStore.GetOrCreateClientInstanceID(ctx)
	if err != nil {
		return "", newError(CodeInternal, "atomic client instance id is unavailable; refusing to connect")
	}
	if id == "" || len(id) > 128 {
		return "", newError(CodeInternal, "the store returned an invalid client instance id")
	}
	if c.cfg.ClientInstanceID != "" && c.cfg.ClientInstanceID != id {
		return "", newError(CodeUnauthorized, "legacy ClientInstanceID does not match the persistent store")
	}
	c.mu.Lock()
	c.clientInstanceID = id
	c.mu.Unlock()
	return id, nil
}

// awaitWelcome reads until the welcome frame, bounded by HelloWait.
// 遇到老网关拒绝未知扩展字段（frameId="" + INVALID_ARGUMENT 且不断连）时，
// 同一物理连接最多执行 1 次 0ms 裁剪补发兼容 hello，避免首连失败或超时。
func (c *Client) awaitWelcome(ctx context.Context, gen *activeConn, fallbackHello func(errMsg string) ([]byte, bool)) (*welcomeInfo, *AGMessageError) {
	waitCtx, cancel := context.WithTimeout(ctx, HelloWait)
	defer cancel()
	fallbackSent := false
	for {
		data, err := gen.conn.Read(waitCtx)
		if err != nil {
			if waitCtx.Err() != nil && ctx.Err() == nil {
				return nil, newError(CodeInternal, "no welcome within %s", HelloWait)
			}
			return nil, newError(CodeInternal, "connection ended during handshake")
		}
		gen.lastInbound.Store(c.cfg.Clock.Now().UnixNano())
		f, perr := decodeFrame(data, DirectionInbound)
		if perr != nil {
			return nil, perr
		}
		switch f.Type {
		case frameWelcome:
			return parseWelcomeFrame(f)
		case frameError:
			we := parseErrorFrame(f)
			if !fallbackSent && fallbackHello != nil && (we.Code == CodeInvalidArgument || we.Code == CodeUnsupportedVersion) {
				if retryRaw, ok := fallbackHello(we.Message); ok {
					fallbackSent = true
					cancel()
					retryCtx, retryCancel := context.WithTimeout(ctx, HelloWait)
					defer retryCancel()
					waitCtx = retryCtx
					if werr := gen.writer.write(waitCtx, retryRaw); werr != nil {
						return nil, newError(CodeInternal, "writing fallback hello failed")
					}
					continue
				}
			}
			return nil, we.toError("")
		case framePing:
			c.replyPong(gen, f)
		default:
			// Ignore anything else until authentication completes.
		}
	}
}

// readLoop pumps inbound frames. Decode failures are reported locally and
// never kill the reader.
func (c *Client) readLoop(gen *activeConn) error {
	for {
		data, err := gen.conn.Read(gen.ctx)
		var batchReceived time.Time
		if c.batchSender != nil && c.batchSender.diagnostic != nil {
			batchReceived = time.Now()
		}
		if err != nil {
			if gen.ctx.Err() != nil {
				return gen.ctx.Err()
			}
			if dn := gen.drainNotice.Load(); dn != nil {
				return &drainDisconnectError{reason: dn.Reason, jitterMinMs: dn.JitterMinMs, jitterMaxMs: dn.JitterMaxMs}
			}
			if websocket.CloseStatus(err) == websocket.StatusGoingAway {
				return &drainDisconnectError{reason: "going_away", jitterMinMs: defaultDrainJitterMinMs, jitterMaxMs: defaultDrainJitterMaxMs}
			}
			return newConnectError(CodeInternal, "connection was lost")
		}
		gen.lastInbound.Store(c.cfg.Clock.Now().UnixNano())
		f, perr := decodeFrame(data, DirectionInbound)
		if perr != nil {
			c.reportError(perr)
			continue
		}
		if !batchReceived.IsZero() {
			c.observeBatchReply(f, batchReceived, time.Now())
		}
		c.dispatchFrame(gen, f)
	}
}

func (c *Client) dispatchFrame(gen *activeConn, f *frame) {
	switch f.Type {
	case framePing:
		c.replyPong(gen, f)
	case framePong:
		// liveness already recorded
	case framePublishResult:
		c.handlePublishResult(f)
	case frameDelivery:
		c.inbound.handleDelivery(gen, f)
	case frameGroupChanged:
		if c.demand != nil {
			c.demand.changed(gen, f)
		}
	case frameHistoryPage:
		c.settlePendingByFrameID(f)
	case frameCallResult:
		c.settlePendingByFrameID(f)
	case frameError:
		c.handleErrorFrame(f)
	case frameDrain:
		if info, err := parseDrainFrame(f); err == nil {
			gen.drainNotice.Store(info)
		}
	case frameWelcome:
		c.reportError(newError(CodeInvalidArgument, "unexpected welcome frame"))
	default:
		c.reportError(newError(CodeInvalidArgument, "unexpected inbound frame type %s", f.Type))
	}
}

func (c *Client) replyPong(gen *activeConn, f *frame) {
	ts, err := f.integer("tsMs")
	if err != nil {
		c.reportError(err)
		return
	}
	pong, perr := encodePong(ts)
	if perr != nil {
		c.reportError(perr)
		return
	}
	if werr := gen.writer.write(gen.ctx, pong); werr != nil {
		c.reportError(newError(CodeInternal, "writing pong failed"))
	}
}

// settlePendingByFrameID routes a control reply to its waiter.
func (c *Client) settlePendingByFrameID(f *frame) {
	frameID, err := f.text("frameId")
	if err != nil {
		c.reportError(err)
		return
	}
	if !c.settlePending(frameID, f) {
		c.reportError(newError(CodeInvalidArgument, "control reply for unknown frameId"))
	}
}

func (c *Client) settlePending(frameID string, f *frame) bool {
	c.mu.Lock()
	ex := c.pending[frameID]
	if ex != nil {
		delete(c.pending, frameID)
		for cmid, fid := range c.publishByClient {
			if fid == frameID {
				delete(c.publishByClient, cmid)
			}
		}
	}
	c.mu.Unlock()
	if ex == nil {
		return false
	}
	if t := ex.batchTrace; t != nil {
		t.mu.Lock()
		t.delivered = time.Now()
		t.mu.Unlock()
	}
	select {
	case ex.reply <- f:
	default:
	}
	return true
}

func (c *Client) handleErrorFrame(f *frame) {
	we := parseErrorFrame(f)
	groupID, _, _ := f.optText("groupId")
	re := we.toError(groupID)
	if we.FrameID != "" && c.settlePending(we.FrameID, f) {
		return
	}
	if we.ClientMessageID != "" {
		c.mu.Lock()
		frameID := c.publishByClient[we.ClientMessageID]
		c.mu.Unlock()
		if frameID != "" && c.settlePending(frameID, f) {
			return
		}
	}
	c.reportError(re)
}

// exchange sends one frame and waits for its correlated reply, bounded by
// AcceptTimeout and ctx.
func (c *Client) exchange(ctx context.Context, gen *activeConn, frameID, kind string, raw []byte, historyGuard ...func() error) (*frame, *AGMessageError) {
	ex := &pendingExchange{kind: kind, reply: make(chan *frame, 1), batchTrace: batchAttempt(ctx)}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, clientClosedError()
	}
	if len(c.pending) >= MaxOutstandingPerConn {
		c.mu.Unlock()
		err := newError(CodeOverloaded, "too many outstanding exchanges")
		err.Retryable = true
		return nil, err
	}
	c.pending[frameID] = ex
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.pending, frameID)
		c.mu.Unlock()
	}()

	var werr error
	if kind == "history_get" {
		var guard func() error
		if len(historyGuard) > 0 {
			guard = historyGuard[0]
		}
		werr = gen.writer.writeHistory(ctx, gen.ctx, raw, ex.batchTrace, c.sleep, guard)
	} else {
		werr = gen.writer.writeWithBatchTrace(gen.ctx, raw, ex.batchTrace)
	}
	if werr != nil {
		failure := newError(CodeInternal, "writing the frame failed")
		if kind == "history_get" {
			failure.WithCause(werr)
		}
		return nil, failure
	}
	timeout := c.cfg.AcceptTimeout
	if timeout <= 0 {
		timeout = DefaultAcceptTimeout
	}
	timer := c.cfg.Clock.NewTimer(timeout)
	defer timer.Stop()
	select {
	case f := <-ex.reply:
		if f == nil {
			return nil, clientClosedError()
		}
		if f.Type == frameError {
			we := parseErrorFrame(f)
			return nil, we.toError("")
		}
		return f, nil
	case <-timer.C():
		e := newError(CodeInternal, "no %s reply within %s", kind, timeout)
		e.localTimeout = true
		return nil, e
	case <-ctx.Done():
		return nil, newError(CodeInternal, "local wait ended").WithCause(ctx.Err())
	case <-gen.ctx.Done():
		return nil, newError(CodeInternal, "connection ended while waiting")
	}
}

// startHeartbeat launches the heartbeat ping loop and the presence lease
// check.
func (g *activeConn) startHeartbeat() {
	c := g.client
	if c.cfg.Heartbeat <= 0 {
		return
	}
	go func() {
		timer := c.cfg.Clock.NewTimer(c.cfg.Heartbeat)
		defer timer.Stop()
		for {
			select {
			case <-g.ctx.Done():
				return
			case <-timer.C():
				now := c.cfg.Clock.Now()
				last := time.Unix(0, g.lastInbound.Load())
				if c.cfg.Lease > 0 && now.Sub(last) > c.cfg.Lease {
					c.reportError(newError(CodeInternal, "presence lease expired"))
					_ = g.conn.CloseWithCode(1001, "lease expired")
					return
				}
				ping, err := encodePing(now.UnixMilli())
				if err == nil {
					_ = g.writer.write(g.ctx, ping)
				}
				timer = c.cfg.Clock.NewTimer(c.cfg.Heartbeat)
			}
		}
	}()
}

// reconcileLoop periodically reconciles the visible group list and each
// group's watermark so a lost last Push is repaired without user action.
func (c *Client) reconcileLoop(ctx context.Context) {
	if c.publishOnly() {
		return
	}
	timer := c.cfg.Clock.NewTimer(c.cfg.ReconcileInterval)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C():
			c.mu.Lock()
			gen := c.groupLink
			ready := c.groupState == LinkReady
			usable := c.groupState == LinkReady || c.groupState == LinkAuthenticated || c.groupState == LinkSyncing
			c.mu.Unlock()
			if gen != nil && (ready || c.demand != nil && usable) {
				syncCtx, cancel := context.WithTimeout(ctx, c.cfg.SyncTimeout)
				var err error
				if c.demand != nil {
					err = c.demand.reconcile(syncCtx, gen)
				} else {
					err = c.refreshVisibleGroups(syncCtx)
					if err == nil {
						err = c.reconcileGroups(syncCtx)
					}
				}
				if err != nil && syncCtx.Err() == nil {
					c.reportError(err)
				}
				cancel()
			}
			timer = c.cfg.Clock.NewTimer(c.cfg.ReconcileInterval)
		}
	}
}

// runInitialSync 按配置选择最近N群优先或旧全量等待；publish_only仍跳过消息历史同步。
// 任一需要等待的群历史未完整补齐，都不能以超时或部分成功伪造Ready。
func (c *Client) runInitialSync(ctx context.Context, gen *activeConn) error {
	if c.demand != nil {
		return c.demand.start(ctx, gen)
	}
	c.progressMu.Lock()
	generation := c.syncProgress.Generation
	generation++
	c.syncProgress = InitialSyncProgress{Phase: "priority", Generation: generation}
	c.progressMu.Unlock()
	if c.publishOnly() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		c.mu.Lock()
		current := !c.closed && c.groupLink == gen
		c.mu.Unlock()
		if !current {
			return context.Canceled
		}
		c.setGroupState(LinkReady)
		p := c.InitialSyncProgress()
		p.Phase = "complete"
		p.DiscoveryComplete = true
		c.reportSyncProgress(gen, p)
		c.noteConnectSuccess()
		return nil
	}
	c.setGroupState(LinkSyncing)
	c.mu.Lock()
	disconnectedAt := c.lastDisconnectedAt
	c.mu.Unlock()
	explicitWaitAll := c.cfg.InitialSync != nil && c.cfg.InitialSync.WaitForAllGroups
	shortReconnect := !explicitWaitAll && !disconnectedAt.IsZero() && c.cfg.Clock.Now().Sub(disconnectedAt) < shortDisconnectSyncThreshold
	if shortReconnect {
		if cached, cerr := c.store.LoadVisibleGroups(ctx); cerr == nil && len(cached) > 0 {
			if rerr := c.reconcileGroups(ctx); rerr == nil && ctx.Err() == nil {
				c.mu.Lock()
				current := !c.closed && c.groupLink == gen
				c.mu.Unlock()
				if current {
					c.setGroupState(LinkReady)
					p := c.InitialSyncProgress()
					p.Phase = "complete"
					p.DiscoveryComplete = false
					c.reportSyncProgress(gen, p)
					c.noteConnectSuccess()
					// 短断连（< 15s）先基于本地缓存群轻量补拉立即恢复可用态，再随机延后 15~45s 低优对账全量目录。
					delay := deferredFullSyncMinDelay + c.drainJitterDelay(0, int((deferredFullSyncMaxDelay-deferredFullSyncMinDelay)/time.Millisecond))
					go func() {
						if err := c.sleep(ctx, delay); err != nil {
							return
						}
						if err := c.refreshVisibleGroups(ctx); err == nil {
							if err := c.reconcileGroups(ctx); err == nil {
								c.mu.Lock()
								stillCurrent := !c.closed && c.groupLink == gen
								c.mu.Unlock()
								if stillCurrent {
									dp := c.InitialSyncProgress()
									dp.Phase = "complete"
									dp.DiscoveryComplete = true
									c.reportSyncProgress(gen, dp)
								}
							}
						}
					}()
					return nil
				}
			}
		}
	}
	for ctx.Err() == nil {
		err := c.refreshVisibleGroups(ctx)
		if err == nil {
			err = c.reconcileGroups(ctx)
		}
		if err == nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			c.mu.Lock()
			current := !c.closed && c.groupLink == gen
			c.mu.Unlock()
			if !current {
				return context.Canceled
			}
			c.setGroupState(LinkReady)
			p := c.InitialSyncProgress()
			p.Phase = "complete"
			p.DiscoveryComplete = true
			c.reportSyncProgress(gen, p)
			c.noteConnectSuccess()
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		c.reportError(err)
		if err := c.sleep(ctx, reconnectInitialBackoff); err != nil {
			return err
		}
	}
	return ctx.Err()
}

// reconcileGroups 在同一全量pass中继续处理其他群，不能让第一个失败群饿死后续群。
func (c *Client) reconcileGroups(ctx context.Context) error {
	select {
	case c.syncGate <- struct{}{}:
		defer func() { <-c.syncGate }()
	case <-ctx.Done():
		return ctx.Err()
	}
	groups, err := c.store.LoadVisibleGroups(ctx)
	if err != nil {
		return newError(CodeInternal, "loading visible groups failed").WithCause(err)
	}
	var firstErr error
	p := c.InitialSyncProgress()
	if c.cfg.InitialSync.WaitForAllGroups {
		p.PriorityTotal = len(groups)
		p.DiscoveredGroups = len(groups)
		p.PriorityCompleted = 0
		p.SyncedGroups = 0
		p.FailedGroups = nil
	}
	for _, g := range groups {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err := c.backfillGroup(ctx, g.GroupID); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			if c.cfg.InitialSync.WaitForAllGroups {
				p.FailedGroups = append(p.FailedGroups, g.GroupID)
			}
		} else if c.cfg.InitialSync.WaitForAllGroups {
			p.PriorityCompleted++
			p.SyncedGroups++
		}
		if c.cfg.InitialSync.WaitForAllGroups {
			gen, _ := c.currentConn()
			if gen != nil {
				c.reportSyncProgress(gen, p)
			}
		}
	}
	return firstErr
}

// backoffClock adapts the public Clock to internal/backoff.Clock.
type backoffClock struct{ Clock }

func (b backoffClock) NewTimer(d time.Duration) backoff.Timer { return b.Clock.NewTimer(d) }

// sleep waits for d or until ctx ends, using the injected clock.
func (c *Client) sleep(ctx context.Context, d time.Duration) error {
	return backoff.Sleep(ctx, backoffClock{c.cfg.Clock}, d)
}

// isClosed reports whether Close already ran.
func (c *Client) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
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

// clientClosedError is returned by every operation after Close.
func clientClosedError() *AGMessageError {
	return newError(CodeInternal, "agmessage client is closed")
}

// ---------------------------------------------------------------------------
// frame writer
// ---------------------------------------------------------------------------

var errWritableClosed = errors.New("agmessage: connection is closed")

type frameWriter struct {
	conn         TransportConn
	writeTimeout time.Duration

	mu     sync.Mutex
	closed bool
	failed error
}

func newFrameWriter(conn TransportConn, writeTimeout time.Duration) *frameWriter {
	return &frameWriter{conn: conn, writeTimeout: writeTimeout}
}

func (w *frameWriter) write(ctx context.Context, data []byte) error {
	return w.writeWithBatchTrace(ctx, data, nil)
}

// 复用同一把写锁、超时和错误规则，只在批次诊断打开时记录锁等待与socket写耗时。
func (w *frameWriter) writeWithBatchTrace(ctx context.Context, data []byte, trace *batchAttemptTrace) error {
	var waiting time.Time
	if trace != nil {
		waiting = time.Now()
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.writeLocked(ctx, data, trace, waiting)
}

// 历史读等待写锁也受原页预算约束；读取消只退出排队，不关闭共享writer。
func (w *frameWriter) writeHistory(ctx, genCtx context.Context, data []byte, trace *batchAttemptTrace, sleep func(context.Context, time.Duration) error, guard func() error) error {
	waitCtx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(genCtx, cancel)
	defer cancel()
	defer stop()
	var waiting time.Time
	if trace != nil {
		waiting = time.Now()
	}
	for !w.mu.TryLock() {
		if err := sleep(waitCtx, time.Millisecond); err != nil {
			return err
		}
	}
	defer w.mu.Unlock()
	if err := waitCtx.Err(); err != nil {
		return err
	}
	if err := genCtx.Err(); err != nil {
		return err
	}
	// 排队期间成员代次也可能变化，拿锁后按原历史页scope再次准入。
	if guard != nil {
		if err := guard(); err != nil {
			return err
		}
	}
	if err := waitCtx.Err(); err != nil {
		return err
	}
	if err := genCtx.Err(); err != nil {
		return err
	}
	// 实际socket写沿用连接ctx和原writeTimeout，不把读页取消当作连接损坏。
	return w.writeLocked(genCtx, data, trace, waiting)
}

// writeLocked只由已持有同一把写锁的入口调用，保持原有写体和失败语义。
func (w *frameWriter) writeLocked(ctx context.Context, data []byte, trace *batchAttemptTrace, waiting time.Time) error {
	if trace != nil {
		trace.mu.Lock()
		trace.event.WriterWaitUs = time.Since(waiting).Microseconds()
		trace.mu.Unlock()
	}
	if w.closed {
		return errWritableClosed
	}
	writeCtx := ctx
	var cancel context.CancelFunc
	if w.writeTimeout > 0 {
		writeCtx, cancel = context.WithTimeout(ctx, w.writeTimeout)
	}
	if trace != nil {
		trace.mu.Lock()
		trace.writeStart = time.Now()
		trace.mu.Unlock()
	}
	err := w.conn.Write(writeCtx, data)
	if trace != nil {
		trace.mu.Lock()
		trace.writeDone = time.Now()
		trace.mu.Unlock()
	}
	if cancel != nil {
		cancel()
	}
	if err != nil {
		w.closed = true
		if w.failed == nil {
			w.failed = err
		}
	}
	return err
}

func (w *frameWriter) close(cause error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.closed = true
	if w.failed == nil {
		w.failed = cause
	}
}

// ---------------------------------------------------------------------------
// production transport
// ---------------------------------------------------------------------------

const readLimit = 1 << 20

type producerConn struct {
	conn         *websocket.Conn
	writeTimeout time.Duration
}

func (c *producerConn) Read(ctx context.Context) ([]byte, error) {
	msgType, data, err := c.conn.Read(ctx)
	if err != nil {
		return nil, err
	}
	if msgType != websocket.MessageText {
		return nil, errors.New("agmessage: received a non-text WebSocket message")
	}
	return data, nil
}

func (c *producerConn) Write(ctx context.Context, data []byte) error {
	if c.writeTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.writeTimeout)
		defer cancel()
	}
	return c.conn.Write(ctx, websocket.MessageText, data)
}

func (c *producerConn) Ping(ctx context.Context) error {
	if c.writeTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.writeTimeout)
		defer cancel()
	}
	return c.conn.Ping(ctx)
}

func (c *producerConn) CloseWithCode(code int, reason string) error {
	return c.conn.Close(websocket.StatusCode(code), reason)
}

type productionDialer struct {
	httpClient   *http.Client
	writeTimeout time.Duration
}

func (d *productionDialer) DialTransport(ctx context.Context, rawURL string, header http.Header) (TransportConn, error) {
	opts := &websocket.DialOptions{}
	if len(header) > 0 {
		opts.HTTPHeader = header
	}
	if d.httpClient != nil {
		opts.HTTPClient = d.httpClient
	}
	conn, _, err := websocket.Dial(ctx, rawURL, opts)
	if err != nil {
		return nil, err
	}
	conn.SetReadLimit(readLimit)
	return &producerConn{conn: conn, writeTimeout: d.writeTimeout}, nil
}
