package relay

import "context"

// GetHistory runs a complete history scan for one relay group. It follows
// the frozen paging rule: an empty records array with a non-null nextCursor
// means the scan budget was consumed and the caller MUST continue, so the
// SDK keeps requesting pages until nextCursor is null. History pages never
// invoke a business handler and never enter local dedup state.
func (c *Client) GetHistory(ctx context.Context, query HistoryQuery) (*HistoryPage, error) {
	if query.GroupID == "" {
		return nil, errInvalid("HistoryQuery.GroupID is required")
	}
	if len(query.GroupID) > 128 {
		return nil, errInvalid("HistoryQuery.GroupID must not exceed 128 bytes")
	}
	if len(query.Cursor) > MaxCursorBytes {
		return nil, errInvalid("HistoryQuery.Cursor exceeds %d bytes", MaxCursorBytes)
	}
	limit := query.Limit
	if limit == 0 {
		limit = DefaultPageLimit
	}
	if limit < 1 || limit > MaxPageLimit {
		return nil, errInvalid("HistoryQuery.Limit must be within [1,%d]", MaxPageLimit)
	}

	page := &HistoryPage{GroupID: query.GroupID}
	cursor := query.Cursor
	for pages := 0; ; pages++ {
		if pages >= MaxHistoryPages {
			return nil, newRelayError(CodeInternalError, "history scan did not terminate within %d pages", MaxHistoryPages)
		}
		frameID := c.cfg.IDs.NewID()
		frameBytes, encErr := encodeHistoryGet(frameID, query.GroupID, cursor, limit)
		if encErr != nil {
			return nil, encErr
		}
		reply, xerr := c.exchangeControl(ctx, frameID, "history", frameBytes)
		if xerr != nil {
			return nil, xerr
		}
		parsed, perr := parseHistoryPageFrame(reply)
		if perr != nil {
			return nil, perr
		}
		if page.SnapshotMaxSeq == "" {
			page.SnapshotMaxSeq = parsed.SnapshotMaxSeq
		}
		page.Records = append(page.Records, parsed.Records...)
		page.Pages = pages + 1
		if parsed.NextCursor == "" {
			page.NextCursor = ""
			return page, nil
		}
		// An empty page with a non-null cursor is not the end.
		cursor = parsed.NextCursor
		page.NextCursor = parsed.NextCursor
	}
}

// GetRequest answers the caller's own request state. A live local waiter is
// answered from local evidence (lookup=found, waiterState=waiting); anything
// else performs a server-side request_get, whose unknown_or_expired answer is
// a successful query result and never a "never executed" conclusion.
func (c *Client) GetRequest(ctx context.Context, requestID string) (*RequestState, error) {
	if err := formatCheckRequestID(requestID); err != nil {
		return nil, err
	}
	if _, cerr := c.checkUsable(); cerr != nil {
		return nil, cerr
	}
	c.mu.Lock()
	o := c.pendingSync[requestID]
	if o == nil {
		o = c.pendingAsync[requestID]
	}
	if o != nil && !o.settled {
		state := &RequestState{
			RequestID:   requestID,
			GroupID:     o.groupID,
			Lookup:      LookupFound,
			Acceptance:  AcceptanceUnknown,
			Execution:   ExecutionUnknown,
			WaiterState: WaiterWaiting,
			CancelState: o.cancelState,
		}
		if state.CancelState == "" {
			state.CancelState = CancelStateNone
		}
		if o.accepted {
			state.Acceptance = AcceptanceAccepted
			state.DedupExpiresAt = o.dedupExpiresAt
		}
		c.mu.Unlock()
		return state, nil
	}
	c.mu.Unlock()

	frameID := c.cfg.IDs.NewID()
	frameBytes, encErr := encodeRequestGet(frameID, requestID)
	if encErr != nil {
		return nil, encErr
	}
	reply, xerr := c.exchangeControl(ctx, frameID, "query", frameBytes)
	if xerr != nil {
		return nil, xerr
	}
	parsed, perr := parseRequestStateFrame(reply)
	if perr != nil {
		return nil, perr
	}
	state := &RequestState{
		RequestID:      parsed.RequestID,
		GroupID:        parsed.GroupID,
		Lookup:         parsed.Data.Lookup,
		Acceptance:     parsed.Data.Acceptance,
		Execution:      parsed.Data.Execution,
		WaiterState:    parsed.Data.WaiterState,
		CancelState:    parsed.Data.CancelState,
		DedupExpiresAt: parsed.Data.DedupExpiresAt,
		Result:         parsed.Data.Result,
	}
	return state, nil
}
