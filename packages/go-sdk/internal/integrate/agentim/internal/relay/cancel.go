package relay

import "context"

// Cancel sends an explicit cancellation intent for one request and returns
// the cancel_ack mapping. A cancel intent is never reported as a confirmed
// cancellation: only cancel_ack=not_started proves the delivery never
// started. The original waiter is ended with CANCELLED only with that
// evidence.
func (c *Client) Cancel(ctx context.Context, requestID string) (*CancelResult, error) {
	if err := formatCheckRequestID(requestID); err != nil {
		return nil, err
	}
	if _, cerr := c.checkUsable(); cerr != nil {
		return nil, cerr
	}
	frameID := c.cfg.IDs.NewID()
	frameBytes, encErr := encodeCancelFrame(frameID, requestID, "caller")
	if encErr != nil {
		return nil, encErr
	}
	reply, xerr := c.exchangeControl(ctx, frameID, "cancel", frameBytes)
	if xerr != nil {
		return nil, xerr
	}
	state, terr := reply.text("cancelState")
	if terr != nil {
		return nil, terr
	}
	result := &CancelResult{
		RequestID: requestID,
		Ack:       CancelAckState(state),
	}
	c.mu.Lock()
	o := c.pendingSync[requestID]
	if o == nil {
		o = c.pendingAsync[requestID]
	}
	switch CancelAckState(state) {
	case CancelAckNotStarted:
		result.Local = CancelStateConfirmed
		result.Execution = ExecutionNotStarted
		if o != nil {
			o.cancelState = CancelStateConfirmed
			o.execution = ExecutionNotStarted
			o.waiterState = WaiterCancelled
		}
	case CancelAckRequested:
		result.Local = CancelStateRequested
		if o != nil {
			o.cancelState = CancelStateRequested
		}
	case CancelAckAlreadyFinished:
		result.Local = CancelStateTooLate
		if o != nil {
			o.cancelState = CancelStateTooLate
		}
	default:
		result.Local = CancelStateUnknown
		if o != nil {
			o.cancelState = CancelStateUnknown
		}
	}
	c.mu.Unlock()

	if CancelAckState(state) == CancelAckNotStarted && o != nil {
		err := newRelayError(CodeCancelled, "request was cancelled before dispatch")
		err.Acceptance = AcceptanceAccepted
		err.Execution = ExecutionNotStarted
		c.trySettle(o, nil, nil, err)
	}
	return result, nil
}

// handleCancelAck applies an unsolicited (or racing) cancel_ack and maps it
// onto the live waiter. Requested/unknown only update intent state; a
// not_started answer proves the request never started and settles the waiter
// with CANCELLED.
func (c *Client) handleCancelAck(f *frame) {
	requestID, err := f.text("requestId")
	if err != nil {
		c.reportError(err)
		return
	}
	state, err := f.text("cancelState")
	if err != nil {
		c.reportError(err)
		return
	}
	c.mu.Lock()
	o := c.pendingSync[requestID]
	if o == nil {
		o = c.pendingAsync[requestID]
	}
	if o == nil {
		c.mu.Unlock()
		return
	}
	switch CancelAckState(state) {
	case CancelAckNotStarted:
		o.cancelState = CancelStateConfirmed
		o.execution = ExecutionNotStarted
		o.waiterState = WaiterCancelled
		c.mu.Unlock()
		re := newRelayError(CodeCancelled, "request was cancelled before dispatch")
		re.Acceptance = AcceptanceAccepted
		re.Execution = ExecutionNotStarted
		c.trySettle(o, nil, nil, re)
	case CancelAckRequested:
		o.cancelState = CancelStateRequested
		c.mu.Unlock()
	case CancelAckAlreadyFinished:
		o.cancelState = CancelStateTooLate
		c.mu.Unlock()
	default:
		o.cancelState = CancelStateUnknown
		c.mu.Unlock()
	}
}

// sendCancelIntent is the best-effort internal cancel used when a local wait
// ends (caller context or sync deadline with timeoutPolicy=cancel). Failures
// are reported locally and never block the caller's return.
func (c *Client) sendCancelIntent(requestID, reason string) {
	gen, cerr := c.checkUsable()
	if cerr != nil {
		return
	}
	frameID := c.cfg.IDs.NewID()
	frameBytes, encErr := encodeCancelFrame(frameID, requestID, reason)
	if encErr != nil {
		return
	}
	if _, werr := gen.writer.enqueue(frameBytes, true, false); werr != nil {
		c.reportError(werr)
	}
}
