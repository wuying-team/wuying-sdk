package relay

import "errors"

// handleResponse applies a terminal business response, once, and classifies
// a response for an already-settled request as late.
func (c *Client) handleResponse(gen *activeConn, f *frame) {
	resp, perr := parseResponseFrame(f)
	if perr != nil {
		c.reportError(perr)
		return
	}
	c.mu.Lock()
	if c.conn != gen {
		c.mu.Unlock()
		return
	}
	if _, broadcast := c.broadcastSent[resp.RequestID]; broadcast {
		if !c.markResponseSeenLocked(resp.DeliveryID) {
			c.mu.Unlock()
			return
		}
		if pending := c.pendingSync[resp.RequestID]; pending != nil && !pending.settled {
			// The first reply completes only the caller's wait. The observer
			// still receives this and every later device result independently.
			pending.accepted = true
			pending.groupID = resp.GroupID
			pending.acceptedAt = resp.AcceptedAt
			pending.persisted = resp.Persisted
			c.settleLocked(pending, resp, nil, nil)
		}
		c.mu.Unlock()
		c.emitBroadcastResponse(resp)
		return
	}
	o := c.pendingSync[resp.RequestID]
	if o == nil {
		o = c.pendingAsync[resp.RequestID]
	}
	if o != nil && !o.settled {
		if o.memoryEndpointID != "" && (o.memoryEndpointID != gen.returnEndpointID || resp.SenderUserID != o.envelope.TargetUserID) {
			c.mu.Unlock()
			c.reportError(errProtocol("response does not match the retained return endpoint"))
			return
		}
		if !c.markResponseSeenLocked(resp.DeliveryID) {
			c.mu.Unlock()
			return
		}
		o.deliveryID = resp.DeliveryID
		o.execution = ExecutionSucceeded
		if resp.Status == ResponseFailed {
			o.execution = ExecutionFailed
			re := resp.Error
			if re == nil {
				re = newRelayError(CodeRemoteError, "peer business failure")
			}
			if re.Data == nil && len(resp.Data) > 0 && string(resp.Data) != "null" {
				// The peer may carry the failure payload on the top-level
				// data member; it must never be lost.
				re.Data = resp.Data
			}
			if re.Acceptance == "" {
				re.Acceptance = AcceptanceAccepted
			}
			if re.Execution == "" {
				re.Execution = ExecutionFailed
			}
			c.settleLocked(o, nil, nil, re)
			c.mu.Unlock()
			return
		}
		if o.mode == ModeAsync {
			receipt := &Receipt{
				RequestID:  resp.RequestID,
				GroupID:    resp.GroupID,
				AcceptedAt: resp.AcceptedAt,
				Persisted:  resp.Persisted,
				Acceptance: AcceptanceAccepted,
			}
			env := o.envelope
			receipt.RetryEnvelope = &env
			c.settleLocked(o, nil, receipt, nil)
			c.mu.Unlock()
			return
		}
		c.settleLocked(o, resp, nil, nil)
		c.mu.Unlock()
		return
	}
	late := false
	if _, ok := c.recentSent[resp.RequestID]; ok {
		late = c.markResponseSeenLocked(resp.DeliveryID)
	}
	c.mu.Unlock()
	if late {
		c.emitLateResponse(resp)
	}
}

// businessFailure converts a handler error into the wire error object.
func businessFailure(err error) *RelayError {
	var re *RelayError
	if errors.As(err, &re) && re != nil {
		code := re.Code
		if !knownErrorCodes[string(code)] {
			code = CodeRemoteError
		}
		out := &RelayError{Code: code, Message: re.Message, Acceptance: AcceptanceAccepted, Execution: ExecutionFailed}
		if re.Code != code {
			out.RemoteCode = string(re.Code)
		} else if re.RemoteCode != "" {
			out.RemoteCode = re.RemoteCode
		}
		out.Data = re.Data
		return out
	}
	return &RelayError{
		Code:       CodeRemoteError,
		Message:    "peer business handler failed",
		Acceptance: AcceptanceAccepted,
		Execution:  ExecutionFailed,
	}
}

// sendResponseAndAwaitAck transmits the response and retransmits the
// identical bytes until response_ack arrives or the bounded budget ends.
// This is transmission retry only: the handler never runs twice.
func (m *inboundManager) sendResponseAndAwaitAck(gen *activeConn, entry *inboundEntry, response []byte) {
	m.mu.Lock()
	entry.response = response
	entry.responded = true
	// The peer may acknowledge before enqueueAndWait returns. Retain that
	// signal until the response worker begins waiting; never block the reader.
	entry.ackCh = make(chan struct{}, 1)
	ackCh := entry.ackCh
	m.mu.Unlock()

	attempts := 1 + m.c.cfg.ResponseAckRetries
	for attempt := 0; attempt < attempts; attempt++ {
		if werr := gen.writer.enqueueAndWait(gen.ctx, response); werr != nil {
			m.c.reportError(werr)
			m.finishEntry(entry, true)
			return
		}
		timer := m.c.cfg.Clock.NewTimer(m.c.cfg.ResponseAckWait)
		select {
		case <-ackCh:
			timer.Stop()
			m.finishEntry(entry, true)
			return
		case <-timer.C():
			timer.Stop()
		case <-gen.ctx.Done():
			timer.Stop()
			m.finishEntry(entry, true)
			return
		}
	}
	m.c.reportError(newRelayError(CodeConnectionLost, "no response_ack within the bounded retry budget"))
	m.finishEntry(entry, true)
}
