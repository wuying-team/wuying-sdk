package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"time"
)

// maxHistoryPages bounds the automatic cursor-following loop so a broken
// server can never spin forever.
const maxHistoryPages = 10000

// The final Gateway byte budget is authoritative. This estimate prevents
// sustained over-fetching when only a few large records fit in each frame.
func nextBackfillPageLimit(records []historyRecord, cap int) int {
	if len(records) == 0 {
		return min(HistoryPageDefaultLimit, cap)
	}
	total := 0
	for _, record := range records {
		var buf bytes.Buffer
		encoder := json.NewEncoder(&buf)
		encoder.SetEscapeHTML(false)
		if err := encoder.Encode(map[string]any{
			"seq": strconv.FormatUint(record.Seq, 10), "messageId": record.MessageID,
			"clientMessageId": record.ClientMessageID, "senderUserId": record.SenderUserID, "data": record.Data,
		}); err != nil {
			return 1
		}
		total += buf.Len() // trailing newline conservatively covers the comma
	}
	average := (total + len(records) - 1) / len(records)
	return max(1, min(cap, (MaxFrameBytes-1024)/max(1, average)))
}

// GetHistory reads durable records after afterSeq without invoking any
// handler. The SDK's automatic backfill feeds the local inbox instead.
func (c *Client) GetHistory(ctx context.Context, groupID string, afterSeq uint64, limit int) ([]DurableMessage, error) {
	if !IsVirtualGroupID(groupID) {
		return nil, newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if limit <= 0 {
		limit = c.cfg.HistoryPageLimit
	}
	if limit > HistoryPageMaxLimit {
		limit = HistoryPageMaxLimit
	}
	cursor := afterSeq
	var out []DurableMessage
	for pages := 0; pages < maxHistoryPages && len(out) < limit; pages++ {
		if err := ctx.Err(); err != nil {
			return out, newError(CodeInternal, "history fetch was cancelled").WithCause(err)
		}
		pageSize := limit - len(out)
		if pageSize > c.cfg.HistoryPageLimit {
			pageSize = c.cfg.HistoryPageLimit
		}
		page, err := c.historyScan(ctx, groupID, cursor, pageSize)
		if err != nil {
			return out, err
		}
		for _, rec := range page.Records {
			// 页内也检查取消，防止Close/换连接后继续向已失效的本地Store处理记录。
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			data, _, derr := canonicalBusinessData(rec.Data)
			if derr != nil {
				c.reportError(newError(CodeInvalidArgument, "history record %s has invalid data", rec.MessageID).WithCause(derr))
				continue
			}
			out = append(out, DurableMessage{
				GroupID:         groupID,
				Seq:             rec.Seq,
				MessageID:       rec.MessageID,
				ClientMessageID: rec.ClientMessageID,
				SenderUserID:    rec.SenderUserID,
				Data:            data,
			})
		}
		if !page.More {
			break
		}
		if page.NextAfterSeq <= cursor {
			c.reportError(newError(CodeInvalidArgument, "history_page made no progress"))
			break
		}
		cursor = page.NextAfterSeq
	}
	return out, nil
}

// historyScan performs one bounded history_get exchange.
func (c *Client) historyScan(ctx context.Context, groupID string, afterSeq uint64, maxRecords int) (*historyPageInfo, error) {
	gen, gerr := c.currentConn()
	if gerr != nil {
		return nil, gerr
	}
	return c.historyScanOn(ctx, gen, groupID, afterSeq, maxRecords)
}

func (c *Client) historyScanOn(ctx context.Context, gen *activeConn, groupID string, afterSeq uint64, maxRecords int) (*historyPageInfo, error) {
	if maxRecords <= 0 {
		maxRecords = c.cfg.HistoryPageLimit
	}
	// 继承原调用deadline并绑定原连接；退避不能续命或转到新连接读旧页。
	pageTimeout := c.cfg.AcceptTimeout
	if pageTimeout <= 0 {
		pageTimeout = DefaultAcceptTimeout
	}
	scanCtx, cancel := context.WithTimeout(ctx, pageTimeout)
	stop := context.AfterFunc(gen.ctx, cancel)
	defer cancel()
	defer stop()
	var memberGeneration uint64
	var memberActive, memberExists bool
	if c.demand != nil {
		c.demand.mu.Lock()
		memberGeneration = c.demand.states[groupID].MembershipGeneration
		memberActive = c.demand.active[groupID]
		c.demand.mu.Unlock()
	} else {
		state, exists, err := c.store.LoadGroupState(scanCtx, groupID)
		if err != nil {
			return nil, newError(CodeInternal, "loading history membership failed").WithCause(err)
		}
		memberExists, memberGeneration = exists, state.MembershipGeneration
	}
	current := func() error {
		if err := scanCtx.Err(); err != nil {
			return err
		}
		if err := gen.ctx.Err(); err != nil {
			return err
		}
		live, err := c.currentConn()
		if err != nil {
			return err
		}
		if live != gen {
			return newError(CodeInternal, "history connection changed")
		}
		if c.demand != nil {
			c.demand.mu.Lock()
			valid := c.demand.gen == gen && c.demand.active[groupID] == memberActive && c.demand.states[groupID].MembershipGeneration == memberGeneration
			c.demand.mu.Unlock()
			if !valid {
				return newError(CodeStaleMemberRevision, "history membership changed")
			}
		} else {
			// legacy没有内存成员视图，逐次核对本地存在性和成员代次，失败即退出。
			state, exists, err := c.store.LoadGroupState(scanCtx, groupID)
			if err != nil {
				return newError(CodeInternal, "loading history membership failed").WithCause(err)
			}
			if exists != memberExists || state.MembershipGeneration != memberGeneration {
				return newError(CodeStaleMemberRevision, "history membership changed")
			}
		}
		return nil
	}
	for attempt := 0; ; attempt++ {
		if err := current(); err != nil {
			return nil, err
		}
		frameID := c.cfg.IDs.NewID()
		raw, encErr := encodeHistoryGet(frameID, groupID, afterSeq, maxRecords)
		if encErr != nil {
			return nil, encErr
		}
		reply, xerr := c.exchange(scanCtx, gen, frameID, "history_get", raw, current)
		if xerr != nil {
			if err := current(); err != nil {
				return nil, err
			}
			// 只重试服务端明确允许恢复的只读历史页，最多四次，参数保持不变。
			if xerr.Code != CodePersistenceUnknown || !xerr.Retryable || attempt >= 3 {
				return nil, xerr
			}
			if err := c.sleep(scanCtx, (50*time.Millisecond)<<attempt); err != nil {
				return nil, err
			}
			continue
		}
		if err := current(); err != nil {
			return nil, err
		}
		page, perr := parseHistoryPageFrame(reply)
		if perr != nil {
			return nil, perr
		}
		if page.GroupID != groupID {
			return nil, newError(CodeConflict, "history_page groupId mismatch")
		}
		return page, nil
	}
}

type historyRunKey struct {
	membership uint64
	groupID    string
	gen        *activeConn
}

type historyRun struct {
	done chan struct{}
	err  error
}

// backfillGroup coalesces scans within one connection generation. A waiter may
// cancel independently; the initiating scan is bounded by its context and the
// connection lifecycle, including background gap-repair callers.
func (c *Client) backfillGroup(ctx context.Context, groupID string) error {
	if err := c.requireReception(); err != nil {
		return err
	}
	gen, err := c.currentConn()
	if err != nil {
		return err
	}
	key := historyRunKey{groupID: groupID, gen: gen}
	if c.demand != nil {
		key.membership = c.demand.memberGeneration(groupID)
	}
	c.backfillMu.Lock()
	if run := c.backfills[key]; run != nil {
		c.backfillMu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-gen.ctx.Done():
			return gen.ctx.Err()
		case <-run.done:
			return run.err
		}
	}
	if c.backfills == nil {
		c.backfills = make(map[historyRunKey]*historyRun)
	}
	run := &historyRun{done: make(chan struct{})}
	c.backfills[key] = run
	c.backfillMu.Unlock()
	scanCtx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(gen.ctx, cancel)
	defer cancel()
	defer stop()
	run.err = c.runBackfillGroup(scanCtx, gen, groupID)
	c.backfillMu.Lock()
	delete(c.backfills, key)
	close(run.done)
	c.backfillMu.Unlock()
	return run.err
}

// runBackfillGroup follows returned cursors in batches, never guessing an
// offset. The first page freezes the readable target; Redis-readable progress
// must not be written into the OTS persistedSeq fact.
func (c *Client) runBackfillGroup(ctx context.Context, gen *activeConn, groupID string) error {
	if !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "groupId must be virtual")
	}
	state, ok, err := c.store.LoadGroupState(ctx, groupID)
	if err != nil || !ok {
		return newError(CodeInternal, "loading the history group state failed").WithCause(err)
	}
	cursor, err := c.store.LoadReceivedSeq(ctx, groupID)
	if err != nil {
		return newError(CodeInternal, "loading receivedSeq failed").WithCause(err)
	}
	if state.JoinedAfterSeq > cursor {
		cursor = state.JoinedAfterSeq
	}
	frontier := cursor
	pageLimit := min(c.cfg.HistoryPageLimit, c.cfg.BackfillPageMaxRecords)
	var target uint64
	for pages := 0; pages < maxHistoryPages; pages++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		page, serr := c.historyScanOn(ctx, gen, groupID, cursor, pageLimit)
		if serr != nil {
			return serr
		}
		if pages == 0 {
			target = page.SnapshotMaxSeq
			if c.demand != nil {
				target = c.demand.captureTarget(gen, groupID, target, state.MembershipGeneration)
			}
		}
		if len(page.Records) == 0 && page.NextAfterSeq > cursor {
			// Only the membership projection can authorize a new starting floor.
			// Never interpret an arbitrary empty-page cursor as stored history.
			c.refreshGroupState(ctx, groupID)
			return newError(CodeInternal, "history advanced without records; membership refreshed for retry")
		}
		for _, rec := range page.Records {
			// 逐记录取消检查不改变seq连续性或冻结快照边界，只终止已失效任务。
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if rec.Seq > frontier && rec.Seq-frontier > 1 {
				c.refreshGroupState(ctx, groupID)
				return newError(CodeInternal, "history contains a gap before seq %d", rec.Seq)
			}
			data, hash, derr := canonicalBusinessData(rec.Data)
			if derr != nil {
				return newError(CodeInvalidArgument, "history record %s has invalid data", rec.MessageID).WithCause(derr)
			}
			own, originErr := c.ownDurableByID(ctx, groupID, rec.ClientMessageID, hash)
			if originErr != nil {
				return newError(CodeInternal, "checking backfilled publish origin failed").WithCause(originErr)
			}
			result, aerr := c.appendForGroup(ctx, DurableRecord{
				GroupID:         groupID,
				Seq:             rec.Seq,
				MessageID:       rec.MessageID,
				ClientMessageID: rec.ClientMessageID,
				SenderUserID:    rec.SenderUserID,
				Data:            data,
				DataHash:        hash,
				ReceivedAtMs:    c.cfg.Clock.Now().UnixMilli(),
				LocalOrigin:     own,
			}, state.MembershipGeneration)
			if aerr != nil {
				return newError(CodeInternal, "storing a backfilled record failed").WithCause(aerr)
			}
			if result.Gap {
				return newError(CodeInternal, "stored history has a gap at seq %d", rec.Seq)
			}
			if result.ReceivedSeq > frontier {
				frontier = result.ReceivedSeq
			}
		}
		c.inbound.wake(groupID)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if frontier >= target {
			return nil
		}
		if len(page.Records) == 0 || !page.More || page.NextAfterSeq <= cursor || page.NextAfterSeq != page.Records[len(page.Records)-1].Seq {
			return newError(CodeInternal, "history stopped before its frozen snapshot")
		}
		cursor = page.NextAfterSeq
		pageLimit = nextBackfillPageLimit(page.Records, c.cfg.BackfillPageMaxRecords)
	}
	return newError(CodeInternal, "history exceeded the page budget before its frozen snapshot")
}

// SyncGroup refreshes one group from the entry: it re-reads the group
// projection (membership/generation/watermark) and backfills its durable
// history to the local receivedSeq. It never blocks other groups.
func (c *Client) SyncGroup(ctx context.Context, groupID string) error {
	if err := c.requireReception(); err != nil {
		return err
	}
	if !IsVirtualGroupID(groupID) {
		return newError(CodeInvalidArgument, "groupId must have the %s prefix", GroupIDPrefix)
	}
	if c.demand != nil {
		gen, err := c.currentConn()
		if err != nil {
			return err
		}
		task, e := c.demand.enqueue(gen, groupID, true)
		if e != nil {
			return e
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-gen.ctx.Done():
			return gen.ctx.Err()
		case <-task.done:
			if task.err != nil {
				return task.err
			}
			state, ok := c.GetGroupSyncState(groupID)
			if !ok || state.State != "ready" || state.MembershipGeneration != task.memberGeneration {
				return newError(CodeStaleMemberRevision, "group changed before readiness was observed")
			}
			return nil
		}
	}
	c.refreshGroupState(ctx, groupID)
	return c.backfillGroup(ctx, groupID)
}

// Sync refreshes the visible group list and backfills every visible group.
// It is the manual entry point of the same work the periodic reconciliation
// performs.
func (c *Client) Sync(ctx context.Context) error {
	if err := c.requireReception(); err != nil {
		return err
	}
	if err := c.refreshVisibleGroups(ctx); err != nil {
		return err
	}
	if c.demand != nil {
		groups, err := c.store.LoadVisibleGroups(ctx)
		if err != nil {
			return err
		}
		for _, g := range groups {
			if err := c.SyncGroup(ctx, g.GroupID); err != nil {
				return err
			}
		}
		return nil
	}
	return c.reconcileGroups(ctx)
}

// LoadDurableMessage returns one inbox record at exactly seq, if present.
func (c *Client) LoadDurableMessage(ctx context.Context, groupID string, seq uint64) (*DurableMessage, error) {
	if seq == 0 {
		return nil, nil
	}
	recs, err := c.store.LoadDurable(ctx, groupID, seq-1, 1)
	if err != nil {
		return nil, newError(CodeInternal, "loading the durable inbox failed").WithCause(err)
	}
	if len(recs) == 0 || recs[0].Seq != seq {
		return nil, nil
	}
	rec := recs[0]
	return &DurableMessage{
		GroupID:         rec.GroupID,
		Seq:             rec.Seq,
		MessageID:       rec.MessageID,
		ClientMessageID: rec.ClientMessageID,
		SenderUserID:    rec.SenderUserID,
		Data:            json.RawMessage(rec.Data),
		LocalOrigin:     rec.LocalOrigin,
	}, nil
}
