package relay

import (
	"context"
	"encoding/json"
	"time"
)

// Request sends one sync request and waits for the terminal business result.
// It never settles on the admission ACK; a response that arrives before the
// ACK completes the call exactly once.
func (c *Client) Request(ctx context.Context, req RequestOptions) (*Response, error) {
	o, err := c.prepareOutbound(ModeSync, req.SendOptions, req.Timeout, req.TimeoutPolicy, nil)
	if err != nil {
		return nil, err
	}
	resp, rerr := c.runOutbound(ctx, o)
	if rerr != nil {
		return nil, rerr
	}
	if resp == nil {
		return nil, newRelayError(CodeInternalError, "terminal result is missing")
	}
	return resp, nil
}

// Send sends one async request and completes on the admission ACK (or on an
// earlier legal response). Completion only proves admission; execution stays
// unknown.
func (c *Client) Send(ctx context.Context, req SendOptions) (*Receipt, error) {
	o, err := c.prepareOutbound(ModeAsync, req, 0, "", nil)
	if err != nil {
		return nil, err
	}
	_, rerr := c.runOutbound(ctx, o)
	if rerr != nil {
		return nil, rerr
	}
	c.mu.Lock()
	receipt := o.receipt
	c.mu.Unlock()
	if receipt == nil {
		return nil, newRelayError(CodeInternalError, "admission receipt is missing")
	}
	return receipt, nil
}

// Retry re-submits an immutable original envelope. It never re-executes an
// unknown request under a new id: the same requestId/issuedAt/dedupEpoch and
// content are sent so IM returns the original state, ACK or recorded result.
func (c *Client) Retry(ctx context.Context, envelope RetryEnvelope) (*RetryResult, error) {
	if envelope.RequestID == "" {
		return nil, errInvalid("retry envelope is missing RequestID")
	}
	if envelope.Mode == "" {
		envelope.Mode = ModeSync
	}
	timeout := envelope.Timeout
	if envelope.Mode == ModeAsync {
		timeout = 0
	}
	o, err := c.prepareOutbound(envelope.Mode, SendOptions{
		RequestID:        envelope.RequestID,
		TargetUserID:     envelope.TargetUserID,
		Data:             envelope.Data,
		Persist:          envelope.Persist,
		AllowHistoryPull: envelope.AllowHistoryPull,
	}, timeout, envelope.TimeoutPolicy, &envelope)
	if err != nil {
		return nil, err
	}
	o.broadcast = envelope.Broadcast
	if _, rerr := c.runOutbound(ctx, o); rerr != nil {
		return nil, rerr
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if o.mode == ModeAsync {
		return &RetryResult{Receipt: o.receipt}, nil
	}
	return &RetryResult{Response: o.result}, nil
}

// prepareOutbound validates the caller options, builds the request frame and
// strictly re-decodes it before it can reach the wire. A fixed envelope
// (Retry) must already carry issuedAt/dedupEpoch.
func (c *Client) prepareOutbound(mode Mode, so SendOptions, timeout time.Duration, policy TimeoutPolicy, fixed *RetryEnvelope) (*outbound, *RelayError) {
	created := time.Now() // 本机创建时间独立于协议issuedAt（重试时issuedAt不变）。
	if so.RequestID == "" {
		if fixed != nil {
			return nil, errInvalid("retry envelope is missing RequestID")
		}
		so.RequestID = c.cfg.IDs.NewID()
	}
	if err := formatCheckRequestID(so.RequestID); err != nil {
		return nil, err
	}
	if so.TargetUserID == "" {
		return nil, errInvalid("SendOptions.TargetUserID is required")
	}
	if len(so.TargetUserID) > 128 {
		return nil, errInvalid("TargetUserID must not exceed 128 bytes")
	}
	if len(so.Data) == 0 {
		return nil, errInvalid("SendOptions.Data is missing; use json.RawMessage(\"null\") for a legal JSON null")
	}
	// 重试必须校验冻结 envelope，不能用调用方新传的 persist/data 绕过上限。
	data, persist := so.Data, so.Persist
	if fixed != nil {
		data, persist = fixed.Data, fixed.Persist
	}
	if err := checkConfiguredDataSize(data, c.cfg.MaxDataBytes, persist); err != nil {
		return nil, err
	}
	env := RetryEnvelope{
		RequestID:        so.RequestID,
		TargetUserID:     so.TargetUserID,
		Mode:             mode,
		Timeout:          timeout,
		TimeoutPolicy:    policy,
		Persist:          so.Persist,
		AllowHistoryPull: so.AllowHistoryPull,
		Data:             append([]byte(nil), so.Data...),
	}
	if fixed != nil {
		env = *fixed
		env.Data = append([]byte(nil), fixed.Data...)
		if fixed.RequestFence != nil {
			fence := *fixed.RequestFence
			env.RequestFence = &fence
		}
	}
	if mode == ModeSync {
		if env.Timeout < 0 {
			return nil, errInvalid("Timeout must not be negative")
		}
		if env.Timeout == 0 {
			env.Timeout = DefaultSyncTimeout
		}
		if env.Timeout < MinSyncTimeout || env.Timeout > MaxSyncTimeout {
			return nil, errInvalid("Timeout must be within [%s,%s]", MinSyncTimeout, MaxSyncTimeout)
		}
		switch env.TimeoutPolicy {
		case "":
			env.TimeoutPolicy = TimeoutPolicyCancel
		case TimeoutPolicyContinue, TimeoutPolicyCancel:
		default:
			return nil, errInvalid("TimeoutPolicy must be continue or cancel")
		}
	} else {
		env.Timeout = 0
		env.TimeoutPolicy = ""
	}
	if env.Persist == false && env.AllowHistoryPull {
		return nil, errInvalid("AllowHistoryPull requires Persist")
	}

	gen, cerr := c.checkUsable()
	if cerr != nil {
		// The envelope is still returned so the caller can save it.
		out := &outbound{requestID: env.RequestID, mode: mode, envelope: env}
		return nil, withEnvelope(cerr, out)
	}
	_ = gen
	if fixed == nil {
		c.mu.Lock()
		env.IssuedAt = gen.issuedAtNow()
		env.DedupEpoch = gen.dedupEpoch
		c.mu.Unlock()
	}
	frame, ferr := encodeRequestFrame(env)
	if ferr != nil {
		return nil, ferr
	}
	// Never emit a frame the peer (or our own strict decoder) would reject.
	if _, derr := decodeFrame(frame, DirectionOutbound); derr != nil {
		return nil, derr
	}
	o := &outbound{requestID: env.RequestID, mode: mode, envelope: env, frame: frame, isRetry: fixed != nil, done: make(chan struct{}), acceptedDone: make(chan struct{})}
	if c.diagnostics != nil {
		o.trace = &requestWriteTrace{sink: c.diagnostics, created: created, event: RequestDiagnostic{
			RequestID: env.RequestID, SessionID: gen.sessionID, ClientInstanceID: c.cfg.ClientInstanceID, Attempt: c.diagnostics.attempt.Add(1),
			CreatedAtMs: created.UnixMilli(), IssuedAtMs: env.IssuedAt, FrameBytes: len(frame), WriteBoundary: "transport_write_return",
		}}
		o.trace.emit("created", false)
	}
	return o, nil
}

// withEnvelope attaches the immutable envelope to a pre-send failure.
func withEnvelope(err *RelayError, o *outbound) *RelayError {
	if err == nil || o == nil {
		return err
	}
	if err.RetryEnvelope == nil {
		env := o.envelope
		err.RetryEnvelope = &env
	}
	if err.RequestID == "" {
		err.RequestID = o.requestID
	}
	if err.Acceptance == "" {
		err.Acceptance = AcceptanceNotAccepted
	}
	return err
}

// runOutbound registers, writes and then waits for one outbound request.
func (c *Client) runOutbound(ctx context.Context, o *outbound) (*Response, *RelayError) {
	// 未进入写队列的失败也留诊断；不把未写成功推断为服务端未受理。
	queued := false
	defer func() {
		if !queued {
			o.trace.emit("not_enqueued", true)
		}
	}()
	if err := ctx.Err(); err != nil {
		return nil, withEnvelope(newRelayError(CodeCancelled, "request context already ended").WithCause(err), o)
	}
	gen, cerr := c.checkUsable()
	if cerr != nil {
		return nil, withEnvelope(cerr, o)
	}

	result, werr := c.enqueueOutbound(ctx, gen, o)
	if werr != nil {
		public := withEnvelope(werr, o)
		// 未注册的新调用不能结算同requestId的另一个在途调用。
		c.mu.Lock()
		if o.settled {
			response, resultErr := o.result, o.err
			c.mu.Unlock()
			return response, resultErr
		}
		if c.pendingSync[o.requestID] == o || c.pendingAsync[o.requestID] == o {
			c.settleLocked(o, nil, nil, public)
		}
		c.mu.Unlock()
		return nil, public
	}
	queued = true
	if werr := gen.writer.waitEnqueued(ctx, result); werr != nil {
		public := withEnvelope(werr, o)
		public.Acceptance = AcceptanceUnknown // 已入队但写出结果不明，不能声称未被IM受理。
		c.trySettle(o, nil, nil, public)
		// 回包可能先于写完成通知到达，不能用后到的取消覆盖已完成结果。
		<-o.done
		return o.result, o.err
	}
	c.mu.Lock()
	o.written = true
	o.frame = nil // writer 已完成；重试所需原始 Data 仍由 envelope 保留。
	c.mu.Unlock()

	resp, rerr := c.waitOutbound(ctx, o)
	return resp, rerr
}

// enqueueOutbound 将来源序号、编码和实际写队列入队串联为同一短临界区。
// 序号允许因明确入队失败留下空洞，但绝不复用；不等待网络或业务回执。
func (c *Client) enqueueOutbound(ctx context.Context, gen *activeConn, o *outbound) (<-chan error, *RelayError) {
	gen.requestMu.Lock()
	defer gen.requestMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, newRelayError(CodeCancelled, "request context already ended").WithCause(err)
	}
	if o.envelope.RequestFence != nil && gen.requestFenceMode != requestFenceSessionSeq {
		return nil, newRelayError(CodeUnsupportedVersion, "frozen requestFence requires session_seq_v1")
	}
	if !o.isRetry && gen.requestFenceMode == requestFenceSessionSeq {
		if len(gen.sessionID) < 1 || len(gen.sessionID) > 128 {
			return nil, newRelayError(CodeProtocolError, "negotiated sessionId is invalid for requestFence")
		}
		if gen.requestSequence >= maxRequestFenceSequence {
			return nil, newRelayError(CodeBusy, "request fence sequence exhausted; reconnect required")
		}
		gen.requestSequence++
		o.envelope.RequestFence = &requestFence{SessionID: gen.sessionID, Sequence: gen.requestSequence}
		// 大data已在prepare阶段完整严格校验；这里只追加SDK自己构造的小型元数据。
		// 避免在分序锁中再次遍历整份业务JSON，保持同群发送流水线吞吐。
		metadata, _ := json.Marshal(o.envelope.RequestFence)
		// 编码缓冲尚未入队且仅归本次请求所有，可复用其余量追加小型meta。
		prefix := o.frame[:len(o.frame)-1]
		o.frame = append(prefix, []byte(`,"requestFence":`)...)
		o.frame = append(o.frame, metadata...)
		o.frame = append(o.frame, '}')
		if len(o.frame) > MaxFrameBytes {
			return nil, errTooLarge("request frame exceeds limit after fence metadata")
		}
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, clientClosedError()
	}
	if c.conn != gen || gen.ctx.Err() != nil {
		c.mu.Unlock()
		return nil, newRelayError(CodeConnectionLost, "request connection generation changed before enqueue")
	}
	if c.pendingSync[o.requestID] != nil || c.pendingAsync[o.requestID] != nil {
		c.mu.Unlock()
		return nil, newRelayError(CodeRequestConflict, "requestId is already in flight")
	}
	if err := c.reserveOutboundLocked(gen, o); err != nil {
		c.mu.Unlock()
		return nil, err
	}
	if o.mode == ModeSync {
		o.businessDeadline = c.cfg.Clock.Now().Add(o.envelope.Timeout)
		o.hasBusinessDeadline = true
		c.pendingSync[o.requestID] = o
	} else {
		c.pendingAsync[o.requestID] = o
	}
	if o.broadcast {
		c.broadcastSent[o.requestID] = struct{}{}
	} else {
		delete(c.broadcastSent, o.requestID)
	}
	o.enqueued = true // 从此处开始可能进入 writer，断连不能武断视为未受理。
	frameData := o.frame
	c.mu.Unlock()
	if o.trace != nil {
		o.trace.event.SessionID = gen.sessionID
		o.trace.event.FrameBytes = len(frameData)
	}
	result, err := gen.writer.enqueueRequest(ctx, frameData, o.trace)
	if err != nil {
		return nil, gen.writer.mapEnqueueError(err)
	}
	return result, nil
}

// waitOutbound waits for the single terminal settlement of one outbound
// request. Timers, context and the reader race through trySettle, so the
// waiter settles exactly once.
func (c *Client) waitOutbound(ctx context.Context, o *outbound) (*Response, *RelayError) {
	acceptTimer := c.cfg.Clock.NewTimer(c.cfg.AcceptTimeout)
	defer acceptTimer.Stop()
	acceptCh := acceptTimer.C()
	var bizCh <-chan time.Time
	if o.hasBusinessDeadline {
		delay := o.businessDeadline.Sub(c.cfg.Clock.Now())
		if delay < 0 {
			delay = 0
		}
		bizTimer := c.cfg.Clock.NewTimer(delay)
		defer bizTimer.Stop()
		bizCh = bizTimer.C()
	}
	ackCh := o.acceptedDone
	lifecycle := c.lifecycleDone()
	for {
		select {
		case <-o.done:
			return o.result, o.err
		case <-ackCh:
			acceptTimer.Stop()
			acceptCh, ackCh = nil, nil
		case <-ctx.Done():
			err := withEnvelope(newRelayError(CodeCancelled, "local wait ended").WithCause(ctx.Err()), o)
			if c.trySettle(o, nil, nil, err) {
				c.sendCancelIntent(o.requestID, "caller")
				return nil, err
			}
			return o.result, o.err
		case <-lifecycle:
			err := withEnvelope(clientClosedError(), o)
			if c.trySettle(o, nil, nil, err) {
				return nil, err
			}
			return o.result, o.err
		case <-acceptCh:
			c.mu.Lock()
			accepted := o.accepted
			c.mu.Unlock()
			if accepted {
				acceptCh = nil
				continue
			}
			err := withEnvelope(newRelayError(CodeAcceptTimeout, "no admission within %s", c.cfg.AcceptTimeout), o)
			err.Acceptance = AcceptanceUnknown
			if c.trySettle(o, nil, nil, err) {
				return nil, err
			}
			return o.result, o.err
		case <-bizCh:
			bizCh = nil
			c.mu.Lock()
			accepted := o.accepted
			c.mu.Unlock()
			err := withEnvelope(newRelayError(CodeResponseTimeout, "sync deadline elapsed"), o)
			if accepted {
				err.Acceptance = AcceptanceAccepted
			} else {
				err.Acceptance = AcceptanceUnknown
			}
			err.Execution = ExecutionUnknown
			if c.trySettle(o, nil, nil, err) {
				if o.envelope.TimeoutPolicy == TimeoutPolicyCancel {
					c.sendCancelIntent(o.requestID, "timeout")
				}
				return nil, err
			}
			return o.result, o.err
		}
	}
}

// trySettle applies the single terminal settlement of one outbound request.
// Exactly one caller wins; everyone else observes the same result.
func (c *Client) trySettle(o *outbound, resp *Response, receipt *Receipt, err *RelayError) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.settleLocked(o, resp, receipt, err)
}

// settleLocked is trySettle with the client lock already held.
func (c *Client) settleLocked(o *outbound, resp *Response, receipt *Receipt, err *RelayError) bool {
	if o.settled {
		return false
	}
	o.settled = true
	c.rememberSentLocked(o.requestID)
	c.releaseAdmissionLocked(o)
	c.releaseReplyBudgetLocked(o)
	o.frame = nil
	if err != nil {
		if err.RetryEnvelope == nil {
			env := o.envelope
			err.RetryEnvelope = &env
		}
		if err.RequestID == "" {
			err.RequestID = o.requestID
		}
		if err.GroupID == "" {
			err.GroupID = o.groupID
		}
		if o.accepted {
			err.Acceptance = AcceptanceAccepted
		}
		if err.Acceptance == "" {
			if o.accepted {
				err.Acceptance = AcceptanceAccepted
			} else if o.written || o.enqueued {
				err.Acceptance = AcceptanceUnknown
			} else {
				err.Acceptance = AcceptanceNotAccepted
			}
		}
		if err.Execution == "" {
			if o.execution != "" {
				err.Execution = o.execution
			} else {
				err.Execution = ExecutionUnknown
			}
		}
	}
	o.result = resp
	o.receipt = receipt
	o.err = err
	if o.mode == ModeSync {
		delete(c.pendingSync, o.requestID)
	} else {
		delete(c.pendingAsync, o.requestID)
	}
	close(o.done)
	return true
}

// settleByRequestID settles a live waiter from an error frame.
func (c *Client) settleByRequestID(gen *activeConn, requestID string, resp *Response, err *RelayError) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != gen {
		return false
	}
	o := c.pendingSync[requestID]
	if o == nil {
		o = c.pendingAsync[requestID]
	}
	if o == nil {
		return false
	}
	return c.settleLocked(o, resp, nil, err)
}

// handleAck applies admission evidence. For async requests the ACK is the
// terminal admission receipt; sync and broadcast-sync requests wait for a
// business response and never settle merely because IM accepted the request.
func (c *Client) handleAck(gen *activeConn, f *frame) {
	ack, perr := parseAckFrame(f)
	if perr != nil {
		c.reportError(perr)
		return
	}
	c.mu.Lock()
	if c.conn != gen {
		c.mu.Unlock()
		return
	}
	o := c.pendingAsync[ack.RequestID]
	if o == nil {
		o = c.pendingSync[ack.RequestID]
	}
	if o == nil || o.settled {
		c.mu.Unlock()
		return
	}
	if !o.accepted && o.acceptedDone != nil {
		close(o.acceptedDone)
	}
	o.accepted = true
	c.releaseAdmissionLocked(o)
	o.groupID = ack.GroupID
	o.acceptedAt = ack.AcceptedAt
	o.dedupExpiresAt = ack.DedupExpiresAt
	o.persisted = ack.Persisted
	o.waiterState = WaiterWaiting
	if o.mode == ModeAsync {
		receipt := &Receipt{
			RequestID:      ack.RequestID,
			GroupID:        ack.GroupID,
			AcceptedAt:     ack.AcceptedAt,
			DedupExpiresAt: ack.DedupExpiresAt,
			Persisted:      ack.Persisted,
			Acceptance:     AcceptanceAccepted,
		}
		env := o.envelope
		receipt.RetryEnvelope = &env
		c.settleLocked(o, nil, receipt, nil)
		c.mu.Unlock()
		return
	}
	// The server deadline stays authoritative: the local sync deadline was
	// armed at the original send and is never re-timed or extended by the
	// ACK, so a late ACK can only arrive with less remaining budget.
	c.mu.Unlock()
}

// failPending settles every in-flight request when the connection or the
// client ends. Acceptance is filled from the evidence already collected.
func (c *Client) failPending(code ErrorCode, message string) {
	c.mu.Lock()
	closed := c.closed
	pending := make([]*outbound, 0, len(c.pendingSync)+len(c.pendingAsync))
	for _, o := range c.pendingSync {
		pending = append(pending, o)
	}
	for _, o := range c.pendingAsync {
		pending = append(pending, o)
	}
	c.mu.Unlock()
	if closed {
		code = CodeClientClosed
		message = "relay client is closed"
	}
	for _, o := range pending {
		c.trySettle(o, nil, nil, newRelayError(code, "%s", message))
	}
}
