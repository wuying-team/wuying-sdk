package agmessage

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/backoff"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// DurableMessage is one normalized durable delivery handed to the
// OnDurableMessage handler. The SDK has already verified membership, hash,
// seq, dedup and committed the record to the local inbox before the handler
// is called.
type DurableMessage struct {
	GroupID         string
	Seq             uint64
	MessageID       string
	ClientMessageID string
	SenderUserID    string
	Data            json.RawMessage
	// LocalOrigin is true for a self-published durable message merged from
	// its persisted receipt.
	LocalOrigin bool
}

// TransientMessage is one normalized transient delivery handed to the
// OnTransientMessage handler. It was never written to the durable inbox and
// has no offline recovery. Stream is non-nil when the delivery is one packet
// of a replay_v1 stream; the data stays opaque in both cases.
type TransientMessage struct {
	streamMemberGeneration uint64
	GroupID                string
	MessageID              string
	ClientMessageID        string
	SenderUserID           string
	Data                   json.RawMessage
	Stream                 *StreamMeta
}

// DurableHandler processes durable deliveries. Its error blocks only this
// group's appliedSeq: the SDK retries the same seq with bounded backoff and
// never skips or force-advances. The handler should be idempotent by
// messageId, because a business write may succeed before the cursor advance.
type DurableHandler func(ctx context.Context, msg DurableMessage) error

// TransientHandler processes transient deliveries in per-group FIFO order.
// Its error is reported locally and the stream continues; transient messages
// are never replayed from history.
type TransientHandler func(ctx context.Context, msg TransientMessage) error

// OnDurableMessage registers the single durable handler and returns its
// unsubscribe function. A second registration fails explicitly.
func (c *Client) OnDurableMessage(handler DurableHandler) (func(), error) {
	if err := c.requireReception(); err != nil {
		return nil, err
	}
	if handler == nil {
		return nil, newError(CodeInvalidArgument, "OnDurableMessage requires a non-nil handler")
	}
	c.handlerMu.Lock()
	if c.durableHandler != nil {
		c.handlerMu.Unlock()
		return nil, newError(CodeConflict, "a durable handler is already registered")
	}
	c.durableHandler = handler
	c.handlerMu.Unlock()
	c.inbound.wakeAll()
	return func() {
		c.handlerMu.Lock()
		if c.durableHandler != nil {
			c.durableHandler = nil
		}
		c.handlerMu.Unlock()
	}, nil
}

// OnTransientMessage registers the single transient handler and returns its
// unsubscribe function. A second registration fails explicitly.
func (c *Client) OnTransientMessage(handler TransientHandler) (func(), error) {
	if err := c.requireReception(); err != nil {
		return nil, err
	}
	if handler == nil {
		return nil, newError(CodeInvalidArgument, "OnTransientMessage requires a non-nil handler")
	}
	c.handlerMu.Lock()
	if c.transientHandler != nil {
		c.handlerMu.Unlock()
		return nil, newError(CodeConflict, "a transient handler is already registered")
	}
	c.transientHandler = handler
	c.handlerMu.Unlock()
	c.inbound.wakeAll()
	return func() {
		c.handlerMu.Lock()
		if c.transientHandler != nil {
			c.transientHandler = nil
		}
		c.handlerMu.Unlock()
	}, nil
}

func (c *Client) durableHandlerFn() DurableHandler {
	c.handlerMu.Lock()
	defer c.handlerMu.Unlock()
	return c.durableHandler
}

func (c *Client) transientHandlerFn() TransientHandler {
	c.handlerMu.Lock()
	defer c.handlerMu.Unlock()
	return c.transientHandler
}

// groupInbound is the per-group serialization state. Durable apply and
// transient callbacks run on independent goroutines, so the two tracks never
// wait for each other.
type groupInbound struct {
	// 每群工作协程有独立生命周期；退群取消后，不再等整个Client关闭才释放。
	ctx          context.Context
	cancel       context.CancelFunc
	workers      sync.WaitGroup
	retired      bool
	streamQueued int
	streamBytes  int
	groupID      string

	mu              sync.Mutex
	transientQueue  []TransientMessage
	transientSeen   map[string]struct{}
	transientOrder  []string
	transientMarker uint64
	durableRetry    int

	durableWake   chan struct{}
	transientWake chan struct{}
}

type inboundManager struct {
	c      *Client
	ctx    context.Context
	cancel context.CancelFunc

	// streams owns the receive-side stream sequencer: contiguous delivery,
	// dedup/conflict detection, the bounded out-of-order buffer and the replay
	// workers. It never touches durable state.
	streams *streamSequencer

	mu     sync.Mutex
	groups map[string]*groupInbound
	closed bool
}

func newInboundManager(c *Client) *inboundManager {
	ctx, cancel := context.WithCancel(context.Background())
	m := &inboundManager{
		c:      c,
		ctx:    ctx,
		cancel: cancel,
		groups: make(map[string]*groupInbound),
	}
	if c.cfg.StreamMode != "" && !c.publishOnly() {
		m.streams = newStreamSequencer(m)
	}
	return m
}

func (m *inboundManager) close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	groups := m.groups
	m.groups = make(map[string]*groupInbound)
	m.mu.Unlock()
	m.cancel()
	for _, g := range groups {
		retireInboundGroup(g)
	}
	if m.streams != nil {
		m.streams.forgetGroup("")
	}
}

func (m *inboundManager) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}

// ensure returns the per-group state, starting its workers once.
func (m *inboundManager) ensure(groupID string) *groupInbound {
	m.mu.Lock()
	defer m.mu.Unlock()
	// 在同一临界区内检查，避免退群/Close与较早已通过检查的wake竞争后重建worker。
	if m.closed || (m.c.demand != nil && !m.c.demand.isActive(groupID)) {
		return nil
	}
	g := m.groups[groupID]
	if g == nil {
		g = &groupInbound{
			groupID:       groupID,
			transientSeen: make(map[string]struct{}),
			durableWake:   make(chan struct{}, 1),
			transientWake: make(chan struct{}, 1),
		}
		g.ctx, g.cancel = context.WithCancel(m.ctx)
		g.workers.Add(2)
		m.groups[groupID] = g
		go m.durableLoop(g)
		go m.transientLoop(g)
	}
	return g
}

func (m *inboundManager) wake(groupID string) {
	if m.c.demand != nil && !m.c.demand.isActive(groupID) {
		return
	}
	g := m.ensure(groupID)
	if g == nil {
		return
	}
	wakeChan(g.durableWake)
}

func (m *inboundManager) wakeTransient(groupID string) {
	g := m.ensure(groupID)
	if g == nil {
		return
	}
	wakeChan(g.transientWake)
}

func wakeChan(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// retire只在成员撤销已被权威确认后调用，不按空闲时间淘汰仍有效的群。
func (m *inboundManager) retire(groupID string) {
	m.mu.Lock()
	g := m.groups[groupID]
	delete(m.groups, groupID)
	m.mu.Unlock()
	if g != nil {
		retireInboundGroup(g)
	}
	if m.streams != nil {
		m.streams.forgetGroup(groupID)
	}
}
func retireInboundGroup(g *groupInbound) {
	g.cancel()
	g.mu.Lock()
	g.retired = true
	g.transientQueue = nil
	g.transientSeen = nil
	g.transientOrder = nil
	g.streamQueued, g.streamBytes = 0, 0
	g.mu.Unlock()
}

func (m *inboundManager) wakeAll() {
	m.mu.Lock()
	groups := make([]*groupInbound, 0, len(m.groups))
	for _, g := range m.groups {
		groups = append(groups, g)
	}
	m.mu.Unlock()
	for _, g := range groups {
		wakeChan(g.durableWake)
		wakeChan(g.transientWake)
	}
}

// handleDelivery processes one inbound delivery frame.
func (m *inboundManager) handleDelivery(gen *activeConn, f *frame) {
	if m.c.publishOnly() {
		return
	}
	d, perr := parseDeliveryFrame(f)
	if perr != nil {
		m.c.reportError(perr)
		return
	}
	if m.c.demand != nil && !m.c.demand.isActive(d.GroupID) {
		m.c.demand.update(gen, d.GroupID, func(s *GroupSyncState) { s.HasUpdates = true })
		return
	}
	switch d.DeliveryClass {
	case DeliveryClassTransient:
		m.handleTransient(d)
	default:
		m.handleDurable(d)
	}
}

func (m *inboundManager) handleDurable(d *deliveryInfo) {
	if m.isClosed() {
		return
	}
	if err := m.verifyGroup(d.GroupID); err != nil {
		m.c.reportError(err)
		return
	}
	if !d.HasSeq {
		m.c.reportError(newError(CodeInvalidArgument, "durable delivery %s carried no seq", d.MessageID))
		return
	}
	data, hash, derr := canonicalBusinessData(d.Data)
	if derr != nil {
		m.c.reportError(newError(CodeInvalidArgument, "durable delivery %s has invalid data", d.MessageID).WithCause(derr))
		return
	}
	rec := DurableRecord{
		GroupID:         d.GroupID,
		Seq:             d.Seq,
		MessageID:       d.MessageID,
		ClientMessageID: d.ClientMessageID,
		SenderUserID:    d.SenderUserID,
		Data:            data,
		DataHash:        hash,
		ReceivedAtMs:    m.c.cfg.Clock.Now().UnixMilli(),
	}
	own, originErr := m.c.ownDurableByID(m.ctx, d.GroupID, d.ClientMessageID, hash)
	if originErr != nil {
		m.c.reportError(newError(CodeInternal, "checking local publish origin failed").WithCause(originErr))
		return
	}
	rec.LocalOrigin = own
	var memberGeneration uint64
	if m.c.demand != nil {
		memberGeneration = m.c.demand.memberGeneration(d.GroupID)
	}
	res, err := m.c.appendForGroup(m.ctx, rec, memberGeneration)
	if err != nil {
		m.c.reportError(newError(CodeInternal, "storing a durable delivery failed").WithCause(err))
		return
	}
	if res.Gap {
		if m.c.demand != nil {
			if gen, err := m.c.currentConn(); err == nil {
				m.c.demand.needCatchup(gen, d.GroupID, d.Seq)
			}
			m.wake(d.GroupID)
			return
		}
		// A gap can be filled only by history; never advance over it.
		go func() {
			if err := m.c.backfillGroup(m.ctx, d.GroupID); err != nil && m.ctx.Err() == nil {
				m.c.reportError(err)
			}
		}()
	}
	m.wake(d.GroupID)
}

func (m *inboundManager) handleTransient(d *deliveryInfo) {
	if m.isClosed() {
		return
	}
	if err := m.verifyGroup(d.GroupID); err != nil {
		m.c.reportError(err)
		return
	}
	data, hash, derr := canonicalBusinessData(d.Data)
	if derr != nil {
		m.c.reportError(newError(CodeInvalidArgument, "transient delivery %s has invalid data", d.MessageID).WithCause(derr))
		return
	}
	if d.Stream != nil {
		// 流式包只进入sequencer：连续交付、去重/冲突与缺口回放都在那里处理，
		// 推送与回放记录共用同一admit入口。
		if m.streams == nil {
			m.c.reportError(newError(CodeUnsupportedVersion, "stream delivery was not negotiated"))
			return
		}
		m.streams.admitPush(d, data, hash)
		return
	}
	m.queueTransients(d.GroupID, []TransientMessage{{
		GroupID:         d.GroupID,
		MessageID:       d.MessageID,
		ClientMessageID: d.ClientMessageID,
		SenderUserID:    d.SenderUserID,
		Data:            data,
	}})
}

// queueTransients appends already-validated transient deliveries in per-group
// FIFO order; a repeated messageId is silently dropped. The sequencer calls it
// with its own lock held so contiguous seq order can never invert between two
// concurrent admissions. Lock order is sequencer.mu → inboundManager.mu →
// groupInbound.mu and never the other way around.
func (m *inboundManager) queueTransients(groupID string, msgs []TransientMessage) bool {
	if len(msgs) == 0 {
		return true
	}
	g := m.ensure(groupID)
	if g == nil {
		return false
	}
	woke := false
	complete := true
	g.mu.Lock()
	if g.retired {
		g.mu.Unlock()
		return false
	}
	for _, msg := range msgs {
		if _, seen := g.transientSeen[msg.MessageID]; seen {
			continue
		}
		if msg.Stream != nil {
			if g.streamQueued >= 256 || g.streamBytes+len(msg.Data) > 1<<20 {
				complete = false
				continue
			}
			g.streamQueued++
			g.streamBytes += len(msg.Data)
		}
		if len(g.transientOrder) >= maxTransientDedup {
			oldest := g.transientOrder[0]
			g.transientOrder = g.transientOrder[1:]
			delete(g.transientSeen, oldest)
		}
		g.transientSeen[msg.MessageID] = struct{}{}
		g.transientOrder = append(g.transientOrder, msg.MessageID)
		g.transientMarker++
		g.transientQueue = append(g.transientQueue, msg)
		woke = true
	}
	g.mu.Unlock()
	if woke {
		wakeChan(g.transientWake)
	}
	return complete
}

// reconnectCatchup queues history fetches for every live stream of this
// Client after a (re)connect; it returns immediately and never blocks the
// connection lifecycle.
func (m *inboundManager) reconnectCatchup(gen *activeConn) {
	if m.streams != nil {
		m.streams.catchup(gen)
	}
}

// verifyGroup checks the local membership/visibility facts. An unknown group
// is provisioned conservatively and refreshed; a closing/closed group is
// rejected outright.
func (m *inboundManager) verifyGroup(groupID string) *AGMessageError {
	state, ok, err := m.c.store.LoadGroupState(m.ctx, groupID)
	if err != nil {
		return newError(CodeInternal, "loading group state failed").WithCause(err)
	}
	if !ok {
		provisional := GroupState{
			GroupID:     groupID,
			Status:      GroupStatusReady,
			Visible:     true,
			UpdatedAtMs: m.c.cfg.Clock.Now().UnixMilli(),
		}
		if serr := m.c.store.SaveGroupState(m.ctx, provisional); serr != nil {
			return newError(CodeInternal, "provisioning group state failed").WithCause(serr)
		}
		go m.c.refreshGroupState(context.Background(), groupID)
		return nil
	}
	switch state.Status {
	case GroupStatusClosing, GroupStatusClosed:
		e := newError(CodeVirtualGroupClosed, "group %s is %s", groupID, state.Status)
		e.GroupID = groupID
		return e
	}
	if !state.Visible && state.Status == GroupStatusReady {
		e := newError(CodeNotVirtualGroupMember, "group %s is not visible to this member", groupID)
		e.GroupID = groupID
		return e
	}
	return nil
}

// durableLoop is one group's apply worker. It walks the contiguous inbox
// chain from appliedSeq+1 and never advances past a handler failure.
func (m *inboundManager) durableLoop(g *groupInbound) {
	c := m.c
	defer g.workers.Done()
	ctx := g.ctx
	for {
		select {
		case <-ctx.Done():
			return
		case <-g.durableWake:
		}
		for {
			if ctx.Err() != nil {
				return
			}
			applied, err := c.store.LoadAppliedSeq(ctx, g.groupID)
			if err == nil && c.demand != nil {
				c.demand.appliedAdvanced(g.groupID, applied)
			}
			var memberGeneration uint64
			if c.demand != nil {
				if !c.demand.isActive(g.groupID) {
					break
				}
				memberGeneration = c.demand.memberGeneration(g.groupID)
			}
			if err != nil {
				c.reportError(newError(CodeInternal, "loading appliedSeq failed").WithCause(err))
				break
			}
			recs, err := c.store.LoadDurable(ctx, g.groupID, applied, 1)
			if err != nil {
				c.reportError(newError(CodeInternal, "loading the durable inbox failed").WithCause(err))
				break
			}
			if len(recs) == 0 || recs[0].Seq != applied+1 {
				// A gap: history backfill must fill it first. Never skip.
				break
			}
			if ctx.Err() != nil {
				return
			}
			rec := recs[0]
			if rec.LocalOrigin {
				// A locally merged self-publish has no remote delivery to
				// invoke: advance the cursor without a handler.
				if merr := c.markAppliedForGroup(ctx, g.groupID, rec.Seq, memberGeneration); merr != nil {
					c.reportError(newError(CodeInternal, "advancing appliedSeq failed").WithCause(merr))
					break
				}
				if c.demand != nil {
					c.demand.appliedAdvanced(g.groupID, rec.Seq)
				}
				continue
			}
			handler := c.durableHandlerFn()
			if handler == nil {
				break
			}
			derr := invokeDurable(ctx, handler, rec)
			if derr != nil {
				g.mu.Lock()
				g.durableRetry++
				attempt := g.durableRetry
				g.mu.Unlock()
				c.reportError(newError(CodeInternal,
					"durable handler failed for group %s seq %d; appliedSeq is blocked", g.groupID, rec.Seq).WithCause(derr))
				policy := backoff.Policy{
					MaxAttempts: 1 << 30,
					BaseDelay:   c.cfg.ApplyRetryMin,
					MaxDelay:    c.cfg.ApplyRetryMax,
				}
				if serr := c.sleep(ctx, backoff.Delay(c.cfg.Rand, policy, attempt)); serr != nil {
					return
				}
				continue
			}
			// 不配合取消的旧handler返回后也不能推进已撤销/新成员代际的游标。
			if ctx.Err() != nil {
				return
			}
			g.mu.Lock()
			g.durableRetry = 0
			g.mu.Unlock()
			if merr := c.markAppliedForGroup(ctx, g.groupID, rec.Seq, memberGeneration); merr != nil {
				c.reportError(newError(CodeInternal, "advancing appliedSeq failed").WithCause(merr))
				break
			}
			if c.demand != nil {
				c.demand.appliedAdvanced(g.groupID, rec.Seq)
			}
		}
	}
}

// transientLoop is one group's FIFO transient worker. A handler failure is
// reported locally and the stream continues; ordering is never violated. The
// loop also drives the optional opaque stream outlet: a stream delivery reaches
// the original transient handler (when registered) and then the stream handler,
// in the same FIFO order.
func (m *inboundManager) transientLoop(g *groupInbound) {
	c := m.c
	defer g.workers.Done()
	ctx := g.ctx
	for {
		select {
		case <-ctx.Done():
			return
		case <-g.transientWake:
		}
		for {
			if ctx.Err() != nil {
				return
			}
			transientHandler := c.transientHandlerFn()
			streamHandler := c.streamHandlerFn()
			if transientHandler == nil && streamHandler == nil {
				break
			}
			g.mu.Lock()
			if len(g.transientQueue) == 0 {
				g.mu.Unlock()
				break
			}
			if g.retired {
				g.mu.Unlock()
				return
			}
			msg := g.transientQueue[0]
			if transientHandler == nil && msg.Stream == nil {
				// Without a transient handler ordinary backlog stays queued
				// for a future registration instead of being dropped here.
				g.mu.Unlock()
				break
			}
			// 移走的切片槽位也清零，避免底层数组继续持有已消费的正文。
			g.transientQueue[0] = TransientMessage{}
			g.transientQueue = g.transientQueue[1:]
			if msg.Stream != nil {
				g.streamQueued--
				g.streamBytes -= len(msg.Data)
			}
			g.mu.Unlock()
			if msg.Stream != nil && c.demand != nil && (!c.demand.isActive(g.groupID) || c.demand.memberGeneration(g.groupID) != msg.streamMemberGeneration) {
				continue
			}
			if transientHandler != nil {
				if err := invokeTransient(ctx, transientHandler, msg); err != nil {
					c.reportError(newError(CodeInternal,
						"transient handler failed for group %s message %s", msg.GroupID, msg.MessageID).WithCause(err))
				}
			}
			if msg.Stream != nil && streamHandler != nil && ctx.Err() == nil {
				if err := invokeStream(ctx, streamHandler, msg); err != nil {
					c.reportError(newError(CodeInternal,
						"stream handler failed for group %s message %s", msg.GroupID, msg.MessageID).WithCause(err))
				}
			}
		}
	}
}

func invokeDurable(ctx context.Context, handler DurableHandler, rec DurableRecord) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = newError(CodeInternal, "durable handler panicked")
		}
	}()
	return handler(ctx, DurableMessage{
		GroupID:         rec.GroupID,
		Seq:             rec.Seq,
		MessageID:       rec.MessageID,
		ClientMessageID: rec.ClientMessageID,
		SenderUserID:    rec.SenderUserID,
		Data:            rec.Data,
		LocalOrigin:     rec.LocalOrigin,
	})
}

func invokeTransient(ctx context.Context, handler TransientHandler, msg TransientMessage) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = newError(CodeInternal, "transient handler panicked")
		}
	}()
	return handler(ctx, msg)
}

// applyRecordHash recomputes the canonical hash used for dedup checks.
func applyRecordHash(data json.RawMessage) string {
	hash, err := jcs.HashString(data)
	if err != nil {
		return ""
	}
	return hash
}
