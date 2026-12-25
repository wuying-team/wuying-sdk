package relay

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

var errPreparedGenChanged = errors.New("outbound prepared connection generation changed")

func preparedConnectionChanged() *RelayError {
	err := newRelayError(CodeConnectionLost, errPreparedGenChanged.Error()).WithCause(errPreparedGenChanged)
	return withLocalOutcome(err, false)
}

// 轮换端点前完成本地校验，避免非法超时触发重复握手。
func validateAndNormalizeOutbound(mode Mode, so SendOptions, timeout time.Duration, policy TimeoutPolicy, fixed *RetryEnvelope, maxDataBytes int) (time.Duration, TimeoutPolicy, *RelayError) {
	if so.RequestID != "" {
		if err := formatCheckRequestID(so.RequestID); err != nil {
			return 0, "", err
		}
	} else if fixed != nil {
		return 0, "", errInvalid("retry envelope is missing RequestID")
	}
	if so.TargetUserID == "" {
		return 0, "", errInvalid("SendOptions.TargetUserID is required")
	}
	if len(so.TargetUserID) > 128 {
		return 0, "", errInvalid("TargetUserID must not exceed 128 bytes")
	}
	if len(so.Data) == 0 {
		return 0, "", errInvalid("SendOptions.Data is missing; use json.RawMessage(\"null\") for a legal JSON null")
	}
	data, persist := so.Data, so.Persist
	if fixed != nil {
		data, persist = fixed.Data, fixed.Persist
	}
	if err := checkConfiguredDataSize(data, maxDataBytes, persist); err != nil {
		return 0, "", err
	}
	if mode == ModeSync {
		if timeout < 0 {
			return 0, "", errInvalid("Timeout must not be negative")
		}
		if timeout == 0 {
			timeout = DefaultSyncTimeout
		}
		if timeout < MinSyncTimeout || timeout > MaxSyncTimeout {
			return 0, "", errInvalid("Timeout must be within [%s,%s]", MinSyncTimeout, MaxSyncTimeout)
		}
		switch policy {
		case "":
			policy = TimeoutPolicyCancel
		case TimeoutPolicyContinue, TimeoutPolicyCancel:
		default:
			return 0, "", errInvalid("TimeoutPolicy must be continue or cancel")
		}
	} else {
		timeout = 0
		policy = ""
	}
	if !persist && (so.AllowHistoryPull || (fixed != nil && fixed.AllowHistoryPull)) {
		return 0, "", errInvalid("AllowHistoryPull requires Persist")
	}
	return timeout, policy, nil
}

func (c *Client) executeFreshOutbound(ctx context.Context, mode Mode, so SendOptions, timeout time.Duration, policy TimeoutPolicy, broadcast bool) (*outbound, *Response, *RelayError) {
	started := c.cfg.Clock.Now()
	normTimeout, normPolicy, verr := validateAndNormalizeOutbound(mode, so, timeout, policy, nil, c.cfg.MaxDataBytes)
	if verr != nil {
		return nil, nil, verr
	}
	if so.RequestID == "" {
		so.RequestID = c.cfg.IDs.NewID()
	}
	rootDeadline := c.requestDeadline(started, mode, normTimeout)
	endpointWindow := memoryRotationWindow(mode, normTimeout, normPolicy)

	for attempt := 0; attempt < 2; attempt++ {
		if !so.Persist {
			remaining := rootDeadline.Sub(c.cfg.Clock.Now())
			if remaining <= 0 {
				return nil, nil, requestExpiredBeforeWrite(mode, false)
			}
			if rerr := c.ensureMemoryEndpointFresh(ctx, mode, endpointWindow, remaining); rerr != nil {
				if rerr.Code == CodeResponseTimeout || rerr.Code == CodeAcceptTimeout {
					rerr.Acceptance = AcceptanceNotAccepted
					rerr.Execution = ExecutionNotStarted
				}
				return nil, nil, rerr
			}
			if ctx.Err() == nil && rootDeadline.Sub(c.cfg.Clock.Now()) <= 0 {
				return nil, nil, requestExpiredBeforeWrite(mode, false)
			}
		}
		o, perr := c.prepareValidatedOutbound(mode, so, normTimeout, normPolicy, nil)
		if perr != nil {
			if attempt == 0 && errors.Is(perr, errPreparedGenChanged) {
				continue
			}
			return nil, nil, perr
		}
		o.rootDeadline = rootDeadline
		o.broadcast = broadcast
		o.envelope.Broadcast = broadcast
		resp, rerr := c.runOutbound(ctx, o)
		if rerr != nil && errors.Is(rerr, errPreparedGenChanged) && attempt == 0 {
			// 仅在确认未入队时才允许按新连接重新准备。
			continue
		}
		return o, resp, rerr
	}
	return nil, nil, newRelayError(CodeConnectionLost, "connection changed repeatedly before enqueue")
}

// Request 同步等待业务结果，单独收到受理 ACK 不会结束等待。
func (c *Client) Request(ctx context.Context, req RequestOptions) (*Response, error) {
	_, resp, rerr := c.executeFreshOutbound(ctx, ModeSync, req.SendOptions, req.Timeout, req.TimeoutPolicy, false)
	if rerr != nil {
		return nil, rerr
	}
	if resp == nil {
		return nil, newRelayError(CodeInternalError, "terminal result is missing")
	}
	return resp, nil
}

// Send 仅确认异步请求已受理，业务执行结果仍未知。
func (c *Client) Send(ctx context.Context, req SendOptions) (*Receipt, error) {
	o, _, rerr := c.executeFreshOutbound(ctx, ModeAsync, req, 0, "", false)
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

// Retry 保留最初的请求标识、签发时间和防重凭据，避免将未知结果当成新请求执行。
func (c *Client) Retry(ctx context.Context, envelope RetryEnvelope) (*RetryResult, error) {
	started := c.cfg.Clock.Now()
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
	o.rootDeadline = c.requestDeadline(started, o.mode, o.envelope.Timeout)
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

// 重试必须按原始信封校验和编码，不能因重连而变更投递路径。
func (c *Client) prepareOutbound(mode Mode, so SendOptions, timeout time.Duration, policy TimeoutPolicy, fixed *RetryEnvelope) (*outbound, *RelayError) {
	normalized, normalizedPolicy, err := validateAndNormalizeOutbound(mode, so, timeout, policy, fixed, c.cfg.MaxDataBytes)
	if err != nil {
		return nil, err
	}
	if so.RequestID == "" {
		so.RequestID = c.cfg.IDs.NewID()
	}
	return c.prepareValidatedOutbound(mode, so, normalized, normalizedPolicy, fixed)
}

// 连接代次改变时只重做请求编码，不重复校验大包的业务正文。
func (c *Client) prepareValidatedOutbound(mode Mode, so SendOptions, timeout time.Duration, policy TimeoutPolicy, fixed *RetryEnvelope) (*outbound, *RelayError) {
	created := time.Now()
	if err := formatCheckRequestID(so.RequestID); err != nil {
		return nil, err
	}
	env := RetryEnvelope{
		RequestID:        so.RequestID,
		TargetUserID:     so.TargetUserID,
		Mode:             mode,
		Persist:          so.Persist,
		AllowHistoryPull: so.AllowHistoryPull,
		Data:             so.Data,
	}
	if fixed != nil {
		env = *fixed
		if fixed.RequestFence != nil {
			fence := *fixed.RequestFence
			env.RequestFence = &fence
		}
	}
	env.Timeout, env.TimeoutPolicy = timeout, policy
	env.Data = append([]byte(nil), env.Data...)

	gen, cerr := c.connectionForSend(fixed == nil && !env.Persist)
	if cerr != nil {
		// 连接不可用时也要保留原始重试信息。
		out := &outbound{requestID: env.RequestID, mode: mode, envelope: env}
		return nil, withEnvelope(cerr, out)
	}
	memEndpoint := gen.memoryEndpointFor(env.Persist)
	if fixed != nil {
		if !retryRouteMatches(env, memEndpoint) {
			return nil, withEnvelope(retryRouteLost(), &outbound{requestID: env.RequestID, mode: mode, envelope: env})
		}
	} else {
		c.mu.Lock()
		env.IssuedAt = gen.issuedAtNow()
		env.DedupEpoch = gen.dedupEpoch
		c.mu.Unlock()
		if memEndpoint != "" {
			env.DeliveryMode = memoryDeliveryMode
			env.ReturnEndpointID = memEndpoint
		} else {
			env.DeliveryMode = "legacy"
			env.ReturnEndpointID = ""
		}
	}
	frame, ferr := encodeRequestFrame(env)
	if ferr != nil {
		return nil, ferr
	}
	// 发送前按接收端相同的规则检查完整帧。
	if _, derr := decodeFrame(frame, DirectionOutbound); derr != nil {
		return nil, derr
	}
	o := &outbound{
		requestID: env.RequestID, mode: mode, envelope: env, frame: frame,
		isRetry: fixed != nil, preparedGen: gen, memoryEndpointID: memEndpoint,
		queuedCh: make(chan struct{}, 1), done: make(chan struct{}), acceptedDone: make(chan struct{}),
	}
	if c.diagnostics != nil {
		o.trace = &requestWriteTrace{sink: c.diagnostics, created: created, event: RequestDiagnostic{
			RequestID: env.RequestID, SessionID: gen.sessionID, ClientInstanceID: c.cfg.ClientInstanceID, Attempt: c.diagnostics.attempt.Add(1),
			CreatedAtMs: created.UnixMilli(), IssuedAtMs: env.IssuedAt, FrameBytes: len(frame), WriteBoundary: "transport_write_return",
		}}
		o.trace.emit("created", false)
	}
	return o, nil
}

func (gen *activeConn) memoryEndpointFor(persist bool) string {
	if !persist && gen.deliveryMode == memoryDeliveryMode {
		return gen.returnEndpointID
	}
	return ""
}

func retryRouteMatches(envelope RetryEnvelope, endpoint string) bool {
	switch envelope.DeliveryMode {
	case memoryDeliveryMode:
		return endpoint != "" && endpoint == envelope.ReturnEndpointID
	case "":
		// 旧版信封未记录投递模式，沿用首次准备时选定的路径。
		return true
	default:
		return endpoint == ""
	}
}

func retryRouteLost() *RelayError {
	err := newRelayError(CodeRequestStateLost, "retry route differs from the original return endpoint")
	// 本次未发送，也不能推断原请求未被受理。
	err.Acceptance = AcceptanceUnknown
	err.Execution = ExecutionUnknown
	return err
}

func (c *Client) requestDeadline(started time.Time, mode Mode, timeout time.Duration) time.Time {
	if mode == ModeAsync {
		timeout = c.cfg.AcceptTimeout
	}
	return started.Add(timeout)
}

func requestExpiredBeforeWrite(mode Mode, retry bool) *RelayError {
	code := CodeAcceptTimeout
	if mode == ModeSync {
		code = CodeResponseTimeout
	}
	return withLocalOutcome(newRelayError(code, "local deadline elapsed before writing the request"), retry)
}

// 重试帧尚未写出也不能排除原请求已被受理。已有 ACK 由 settleLocked 优先保留。
func withLocalOutcome(err *RelayError, mayHaveReachedServer bool) *RelayError {
	if mayHaveReachedServer {
		err.Acceptance = AcceptanceUnknown
		err.Execution = ExecutionUnknown
	} else {
		err.Acceptance = AcceptanceNotAccepted
		err.Execution = ExecutionNotStarted
	}
	return err
}

func (o *outbound) cancelledBeforeWrite(cause error) *RelayError {
	err := newRelayError(CodeCancelled, "request cancelled before write").WithCause(cause)
	return withLocalOutcome(err, o.isRetry)
}

func (o *outbound) expiredBeforeWrite(now time.Time) *RelayError {
	if o.rootDeadline.IsZero() || now.Before(o.rootDeadline) {
		return nil
	}
	return requestExpiredBeforeWrite(o.mode, o.isRetry)
}

// 入队前失败也要携带调用方可保存的原始信封。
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

// 注册与入队按连接串行，等待写出和回执时不持有分序锁。
func (c *Client) runOutbound(ctx context.Context, o *outbound) (*Response, *RelayError) {
	// 未进入写队列的失败也留诊断；不把未写成功推断为服务端未受理。
	queued := false
	defer func() {
		if !queued {
			o.trace.emit("not_enqueued", true)
		}
	}()
	if err := ctx.Err(); err != nil {
		return nil, withEnvelope(o.cancelledBeforeWrite(err), o)
	}
	gen, cerr := c.connectionForSend(!o.isRetry && !o.envelope.Persist)
	if cerr != nil {
		return nil, withEnvelope(cerr, o)
	}
	if !o.isRetry && o.preparedGen != nil && gen != o.preparedGen {
		return nil, withEnvelope(preparedConnectionChanged(), o)
	}
	if o.isRetry && o.memoryEndpointID != gen.memoryEndpointFor(o.envelope.Persist) {
		return nil, withEnvelope(retryRouteLost(), o)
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
	return c.waitOutbound(ctx, o, result)
}

// 写协程和超时回调都在同一把锁下判断是否已经交给网络，避免超时后从队列补发。
func (c *Client) beginRequestWrite(ctx context.Context, o *outbound) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if o.settled {
		return context.Canceled
	}
	if err := ctx.Err(); err != nil {
		return o.cancelledBeforeWrite(err)
	}
	if err := o.expiredBeforeWrite(c.cfg.Clock.Now()); err != nil {
		return err
	}
	o.writeStarted = true
	return nil
}

// enqueueOutbound 将来源序号、编码和实际写队列入队串联为同一短临界区。
// 序号允许因明确入队失败留下空洞，但绝不复用；不等待网络或业务回执。
func (c *Client) enqueueOutbound(ctx context.Context, gen *activeConn, o *outbound) (<-chan error, *RelayError) {
	gen.requestMu.Lock()
	defer gen.requestMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, o.cancelledBeforeWrite(err)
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
	rotating := !o.isRetry && !o.envelope.Persist && c.rotating
	if rotating || c.conn != gen || c.state != StateConnected || gen.ctx.Err() != nil {
		c.mu.Unlock()
		if !o.isRetry {
			return nil, preparedConnectionChanged()
		}
		return nil, newRelayError(CodeConnectionLost, "request connection generation changed before enqueue")
	}
	// 准备请求和实际入队之间可能发生轮换。显式重试只能随原端点恢复，禁止改绑。
	endpoint := gen.memoryEndpointFor(o.envelope.Persist)
	if o.memoryEndpointID != endpoint || (endpoint != "" && c.memory.endpointID() != endpoint) {
		c.mu.Unlock()
		if o.isRetry {
			return nil, retryRouteLost()
		}
		return nil, preparedConnectionChanged()
	}
	if err := o.expiredBeforeWrite(c.cfg.Clock.Now()); err != nil {
		c.mu.Unlock()
		return nil, err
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
		deadline := c.cfg.Clock.Now().Add(o.envelope.Timeout)
		if !o.rootDeadline.IsZero() && o.rootDeadline.Before(deadline) {
			deadline = o.rootDeadline
		}
		o.businessDeadline = deadline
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
	o.enqueued = true
	frameData := o.frame
	o.frame = nil // 编码后的帧交给写队列，重试只依赖原始信封。
	c.mu.Unlock()
	if o.trace != nil {
		o.trace.event.SessionID = gen.sessionID
		o.trace.event.FrameBytes = len(frameData)
	}
	result, err := gen.writer.enqueueRequest(frameData, o.trace, func() error {
		return c.beginRequestWrite(ctx, o)
	})
	if err != nil {
		if errors.Is(err, errWriterClosed) && c.isClosed() {
			return nil, clientClosedError()
		}
		return nil, gen.writer.mapEnqueueError(err)
	}
	return result, nil
}

// 排队和写出也消耗调用时限，不能等写协程返回后才开始计时。
func (c *Client) waitOutbound(ctx context.Context, o *outbound, writeResult <-chan error) (*Response, *RelayError) {
	acceptWait := c.cfg.AcceptTimeout
	if o.mode == ModeAsync && !o.rootDeadline.IsZero() {
		acceptWait = max(0, o.rootDeadline.Sub(c.cfg.Clock.Now()))
	}
	acceptTimer := c.cfg.Clock.NewTimer(acceptWait)
	acceptCh := acceptTimer.C()
	var bizTimer Timer
	var bizCh <-chan time.Time
	defer func() {
		acceptTimer.Stop()
		if bizTimer != nil {
			bizTimer.Stop()
		}
	}()
	c.mu.Lock()
	hasBizDeadline := o.hasBusinessDeadline
	bizDeadline := o.businessDeadline
	c.mu.Unlock()
	if hasBizDeadline {
		delay := bizDeadline.Sub(c.cfg.Clock.Now())
		if delay < 0 {
			delay = 0
		}
		bizTimer = c.cfg.Clock.NewTimer(delay)
		bizCh = bizTimer.C()
	}
	ackCh := o.acceptedDone
	queuedCh := o.queuedCh
	lifecycle := c.lifecycleDone()
	for {
		select {
		case <-o.done:
			return o.result, o.err
		case writeErr := <-writeResult:
			writeResult = nil
			if writeErr != nil {
				var failure *RelayError
				if !errors.As(writeErr, &failure) {
					failure = newRelayError(CodeConnectionLost, "writing the frame failed").WithCause(writeErr)
				}
				c.finishLocalWait(o, failure)
				return o.result, o.err
			}
		case <-queuedCh:
			queuedCh = nil
			c.mu.Lock()
			reqExp := o.memoryRequestExpiresAt
			bizDeadline := o.businessDeadline
			nowMs := c.serverNowMsLocked()
			c.mu.Unlock()
			if o.mode == ModeAsync {
				acceptTimer.Stop()
				d := time.Duration(reqExp-nowMs) * time.Millisecond
				if d < 0 {
					d = 0
				}
				acceptTimer = c.cfg.Clock.NewTimer(d)
				acceptCh = acceptTimer.C()
			} else {
				acceptTimer.Stop()
				acceptCh = nil
				if o.hasBusinessDeadline && bizTimer != nil {
					bizTimer.Stop()
					d := bizDeadline.Sub(c.cfg.Clock.Now())
					if d < 0 {
						d = 0
					}
					bizTimer = c.cfg.Clock.NewTimer(d)
					bizCh = bizTimer.C()
				}
			}
		case <-ackCh:
			acceptTimer.Stop()
			acceptCh, ackCh = nil, nil
		case <-ctx.Done():
			c.finishLocalWait(o, newRelayError(CodeCancelled, "local wait ended").WithCause(ctx.Err()))
			return o.result, o.err
		case <-lifecycle:
			c.finishLocalWait(o, clientClosedError())
			return o.result, o.err
		case <-acceptCh:
			c.mu.Lock()
			// queued 或 ACK 可能先于通知通道写入，此时旧计时器不能覆盖服务端证据。
			if o.accepted || (queuedCh != nil && o.memoryRequestExpiresAt != 0) {
				c.mu.Unlock()
				acceptCh = nil
				continue
			}
			c.finishLocalWaitLocked(o, newRelayError(CodeAcceptTimeout, "no admission within %s", c.cfg.AcceptTimeout))
			c.mu.Unlock()
			return o.result, o.err
		case <-bizCh:
			c.finishLocalWait(o, newRelayError(CodeResponseTimeout, "sync deadline elapsed"))
			return o.result, o.err
		}
	}
}

// 写前拦截和等待协程可能同时发现取消。只由首次结算的一方在解锁后发送取消意图。
func (c *Client) finishLocalWait(o *outbound, err *RelayError) {
	c.mu.Lock()
	notify := c.finishLocalWaitLocked(o, err)
	c.mu.Unlock()
	if !notify {
		return
	}
	switch err.Code {
	case CodeCancelled:
		c.sendCancelIntent(o.requestID, "caller")
	case CodeResponseTimeout:
		if o.envelope.TimeoutPolicy == TimeoutPolicyCancel {
			c.sendCancelIntent(o.requestID, "timeout")
		}
	}
}

func (c *Client) finishLocalWaitLocked(o *outbound, err *RelayError) bool {
	if o.settled {
		return false
	}
	// Close 先标记客户端关闭，再清空写队列。不能因写结果先于生命周期通知到达而误报断网。
	if c.closed {
		err = clientClosedError()
	}
	mayHaveReachedServer := o.writeStarted || o.isRetry
	return c.settleLocked(o, nil, nil, withLocalOutcome(err, mayHaveReachedServer)) && mayHaveReachedServer && !c.closed
}

// 网络回包、超时与取消只允许第一个结果生效。
func (c *Client) trySettle(o *outbound, resp *Response, receipt *Receipt, err *RelayError) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.settleLocked(o, resp, receipt, err)
}

// 调用方持有客户端锁，只有首次结算才能释放发送预算。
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
			} else if o.enqueued {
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

func (c *Client) serverNowMsLocked() int64 {
	return c.cfg.Clock.Now().Add(-c.serverTimeOffset).UnixMilli()
}

func (c *Client) loseMemoryEndpoint(endpoint string) {
	if endpoint == "" {
		return
	}
	c.mu.Lock()
	var victims []*outbound
	for _, o := range c.pendingSync {
		if o.memoryEndpointID == endpoint {
			victims = append(victims, o)
		}
	}
	for _, o := range c.pendingAsync {
		if o.memoryEndpointID == endpoint {
			victims = append(victims, o)
		}
	}
	c.mu.Unlock()
	for _, o := range victims {
		c.trySettle(o, nil, nil, newRelayError(CodeRequestStateLost, "original return endpoint is no longer recoverable"))
	}
}

func (c *Client) handleQueued(gen *activeConn, f *frame) {
	q, perr := parseQueuedFrame(f)
	if perr != nil {
		c.reportError(perr)
		return
	}
	c.mu.Lock()
	if c.conn != gen {
		c.mu.Unlock()
		return
	}
	o := c.pendingSync[q.RequestID]
	if o == nil {
		o = c.pendingAsync[q.RequestID]
	}
	if o == nil {
		_, recent := c.recentSent[q.RequestID]
		c.mu.Unlock()
		if !recent {
			c.reportError(errProtocol("queued for an unknown request"))
		}
		return
	}
	if o.memoryEndpointID == "" || o.memoryEndpointID != gen.returnEndpointID {
		c.mu.Unlock()
		c.reportError(errProtocol("queued requires the original memory endpoint"))
		return
	}
	if q.ReplyExpiresAt > gen.returnEndpointExpiresAt {
		c.mu.Unlock()
		c.reportError(errProtocol("queued reply exceeds return endpoint lifetime"))
		return
	}
	if o.memoryReplyExpiresAt != 0 {
		if o.memoryRequestExpiresAt != q.RequestExpiresAt || o.memoryReplyExpiresAt != q.ReplyExpiresAt || o.dedupExpiresAt != q.DedupExpiresAt {
			c.mu.Unlock()
			c.reportError(errProtocol("queued deadlines changed"))
			return
		}
		c.mu.Unlock()
		return
	}
	o.memoryRequestExpiresAt = q.RequestExpiresAt
	o.memoryReplyExpiresAt = q.ReplyExpiresAt
	o.dedupExpiresAt = q.DedupExpiresAt
	c.releaseAdmissionLocked(o)
	if o.mode == ModeSync && o.hasBusinessDeadline {
		nowMs := c.serverNowMsLocked()
		rem := time.Duration(q.RequestExpiresAt-nowMs) * time.Millisecond
		if rem < 0 {
			rem = 0
		}
		candidate := c.cfg.Clock.Now().Add(rem)
		if candidate.Before(o.businessDeadline) {
			o.businessDeadline = candidate
		}
	}
	ch := o.queuedCh
	c.mu.Unlock()
	if ch != nil {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}

// failPending settles every in-flight request when the connection or the
// client ends. Requests bound to an active recoverable memory_wait_v1 return
// endpoint survive transient disconnects until resume, deadline, or loss.
func (c *Client) failPending(code ErrorCode, message string) {
	c.mu.Lock()
	closed := c.closed
	activeMemEndpoint := c.memory.endpointID()
	pending := make([]*outbound, 0, len(c.pendingSync)+len(c.pendingAsync))
	for _, o := range c.pendingSync {
		if !closed && o.memoryEndpointID != "" && o.memoryEndpointID == activeMemEndpoint {
			c.releaseAdmissionLocked(o)
			continue
		}
		pending = append(pending, o)
	}
	for _, o := range c.pendingAsync {
		if !closed && o.memoryEndpointID != "" && o.memoryEndpointID == activeMemEndpoint {
			c.releaseAdmissionLocked(o)
			continue
		}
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
