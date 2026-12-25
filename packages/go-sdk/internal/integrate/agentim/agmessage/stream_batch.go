package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"sync"
	"time"
)

// 同一流内按入队顺序发送。单条调用沿用自适应合批，显式切片独立拆包和结算。
// 旧 Store 必须先结算所有未决包，才能单独分配 end。
type streamBatchSender struct {
	c     *Client
	mu    sync.Mutex
	lanes map[string]*streamBatchLane
	// 只记录需要核对未决序号的流，实际进度以 Store 为准。由 mu 保护。
	recovering      map[string]bool
	checkAllStreams bool
}

type streamBatchLane struct {
	inFlight bool
	pending  []*streamBatchEntry
}

type preparedStreamBatchItem struct {
	clientMessageID string
	phase           string
	data            json.RawMessage
	hash            string
}

// 同一次显式调用拆出的各个网络批次共享失败和取消状态。
// 只在本地分配序号和记录冻结结果时持锁，不跨网络等待。
type streamBatchCallGroup struct {
	mu        sync.Mutex
	abortErr  error
	cancelled bool
	frozen    map[int]OutboundEnvelope
}

func newStreamBatchCallGroup(n int) *streamBatchCallGroup {
	return &streamBatchCallGroup{
		frozen: make(map[int]OutboundEnvelope, n),
	}
}

func (g *streamBatchCallGroup) fail(err error) {
	if g == nil || err == nil {
		return
	}
	g.mu.Lock()
	if g.abortErr == nil {
		g.abortErr = err
	}
	g.mu.Unlock()
}

func (g *streamBatchCallGroup) haltedErr() error {
	if g == nil {
		return nil
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.abortErr
}

func (g *streamBatchCallGroup) isCancelled() bool {
	if g == nil {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.cancelled
}

func (g *streamBatchCallGroup) markFrozen(idx int, env OutboundEnvelope) {
	if g == nil {
		return
	}
	g.mu.Lock()
	g.frozen[idx] = env
	g.mu.Unlock()
}

func (g *streamBatchCallGroup) cancelAndSnapshot() map[int]OutboundEnvelope {
	g.mu.Lock()
	g.cancelled = true
	snap := make(map[int]OutboundEnvelope, len(g.frozen))
	for k, v := range g.frozen {
		snap[k] = v
	}
	g.mu.Unlock()
	return snap
}

type streamBatchEntry struct {
	ctx             context.Context
	gen             *activeConn
	groupID         string
	conversationID  string
	streamID        string
	clientMessageID string
	phase           string
	data            json.RawMessage
	hash            string
	result          chan streamBatchResult
	batchGroup      *streamBatchCallGroup
	batchIndex      int
}

type streamBatchResult struct {
	receipt PublishReceipt
	err     error
}

func newStreamBatchSender(c *Client) *streamBatchSender {
	return &streamBatchSender{c: c, lanes: map[string]*streamBatchLane{}}
}

func (s *streamBatchSender) cutoffBytes(gen *activeConn) int {
	if gen != nil && gen.dataLimit256K.Load() && gen.maxPublishDataBytes.Load() > DefaultPublishDataBytes {
		return StreamBatchExpandedCutoffBytes
	}
	return StreamBatchLegacyCutoffBytes
}

func (s *streamBatchSender) publish(
	ctx context.Context,
	gen *activeConn,
	groupID, conversationID, clientMessageID string,
	canonical json.RawMessage,
	hash string,
	stream *StreamMeta,
) (PublishReceipt, error) {
	if clientMessageID == "" {
		clientMessageID = s.c.cfg.IDs.NewID()
	}
	if len(clientMessageID) > MaxClientMessageIDBytes {
		return PublishReceipt{}, newError(CodeInvalidArgument, "clientMessageId exceeds %d bytes", MaxClientMessageIDBytes)
	}
	entry := &streamBatchEntry{
		ctx:             ctx,
		gen:             gen,
		groupID:         groupID,
		conversationID:  conversationID,
		streamID:        stream.ID,
		clientMessageID: clientMessageID,
		phase:           stream.Phase,
		data:            canonical,
		hash:            hash,
		result:          make(chan streamBatchResult, 1),
	}
	key := groupID + "\x00" + stream.ID
	s.mu.Lock()
	lane := s.lanes[key]
	if lane == nil {
		lane = &streamBatchLane{}
		s.lanes[key] = lane
	}
	lane.pending = append(lane.pending, entry)
	shouldStart := !lane.inFlight
	if shouldStart {
		lane.inFlight = true
	}
	s.mu.Unlock()
	if shouldStart {
		go s.drainLane(key, lane)
	}
	select {
	case res := <-entry.result:
		return res.receipt, res.err
	case <-ctx.Done():
		return PublishReceipt{}, ctx.Err()
	}
}

func (s *streamBatchSender) publishBatch(
	ctx context.Context,
	gen *activeConn,
	groupID, conversationID, streamID string,
	items []preparedStreamBatchItem,
) (BatchPublishResult, error) {
	if err := ctx.Err(); err != nil {
		return BatchPublishResult{}, err
	}
	group := newStreamBatchCallGroup(len(items))
	entries := make([]*streamBatchEntry, len(items))
	for i, it := range items {
		entries[i] = &streamBatchEntry{
			ctx:             ctx,
			gen:             gen,
			groupID:         groupID,
			conversationID:  conversationID,
			streamID:        streamID,
			clientMessageID: it.clientMessageID,
			phase:           it.phase,
			data:            it.data,
			hash:            it.hash,
			result:          make(chan streamBatchResult, 1),
			batchGroup:      group,
			batchIndex:      i,
		}
	}
	key := groupID + "\x00" + streamID
	// 在同一临界区按切片顺序一次性追加整批条目，确保不被并发单条或其他批量请求插队。
	s.mu.Lock()
	lane := s.lanes[key]
	if lane == nil {
		lane = &streamBatchLane{}
		s.lanes[key] = lane
	}
	lane.pending = append(lane.pending, entries...)
	shouldStart := !lane.inFlight
	if shouldStart {
		lane.inFlight = true
	}
	s.mu.Unlock()
	if shouldStart {
		go s.drainLane(key, lane)
	}

	out := make([]PublishItemResult, len(entries))
	resolved := make([]bool, len(entries))
	for i, e := range entries {
		out[i].ClientMessageID = e.clientMessageID
	}
	for i, e := range entries {
		select {
		case res := <-e.result:
			out[i].Receipt = res.receipt
			out[i].Err = res.err
			resolved[i] = true
		case <-ctx.Done():
			frozenSnap := group.cancelAndSnapshot()
			// 快速移除 lane.pending 中仍未弹出的本批条目，避免空转。
			s.dropPendingByGroup(key, lane, group)
			// 先非阻塞保留已经到达的真实结果。
			for j, ej := range entries {
				if resolved[j] {
					continue
				}
				select {
				case res := <-ej.result:
					out[j].Receipt = res.receipt
					out[j].Err = res.err
					resolved[j] = true
				default:
				}
			}
			for j, ej := range entries {
				if resolved[j] {
					continue
				}
				if env, ok := frozenSnap[j]; ok {
					out[j].Err = s.c.unknownWithoutSave(env, "caller context ended while stream batch was in flight", ctx.Err())
				} else {
					out[j].Receipt = PublishReceipt{
						GroupID:         groupID,
						ConversationID:  conversationID,
						ClientMessageID: ej.clientMessageID,
						DeliveryClass:   DeliveryClassTransient,
						State:           PublishStateNotAccepted,
					}
					out[j].Err = ctx.Err()
				}
				resolved[j] = true
			}
			return s.finishStreamCall(entries, out)
		}
	}
	return s.finishStreamCall(entries, out)
}

// 尚未在本次调用中分配序号，不代表该 ID 在之前的调用中未被受理。
// 仅在有未发送项时核对原始账本，正常成功不增加存储读取。
func (s *streamBatchSender) finishStreamCall(entries []*streamBatchEntry, out []PublishItemResult) (BatchPublishResult, error) {
	var lookup context.Context
	for index, item := range out {
		if item.Receipt.State != PublishStateNotAccepted {
			continue
		}
		if lookup == nil {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			lookup = ctx
		}
		entry := entries[index]
		env, exists, err := s.c.store.LoadOutbound(lookup, item.ClientMessageID)
		if err != nil {
			identity := OutboundEnvelope{
				ClientMessageID: item.ClientMessageID, GroupID: entry.groupID, ConversationID: entry.conversationID,
				DeliveryClass: DeliveryClassTransient, DataHash: entry.hash,
			}
			out[index].Receipt = PublishReceipt{}
			out[index].Err = s.c.unknownWithoutSave(identity, "cannot verify previous stream submission", err)
			continue
		}
		if !exists {
			continue
		}
		meta := &StreamMeta{ID: entry.streamID, Phase: entry.phase}
		if conflict := outboundConflict(env, entry.groupID, entry.conversationID, DeliveryClassTransient, entry.hash, meta); conflict != nil {
			out[index].Err = conflict
			continue
		}
		if env.Accepted || env.Persisted {
			out[index].Receipt = receiptFromEnvelope(env)
			out[index].Err = nil
			continue
		}
		out[index].Receipt = PublishReceipt{}
		out[index].Err = s.c.unknownWithoutSave(env, "previous stream packet is unresolved", item.Err)
	}
	return finalizeBatchPublishResult(out)
}

func (s *streamBatchSender) dropPendingByGroup(key string, lane *streamBatchLane, group *streamBatchCallGroup) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lanes[key] != lane || len(lane.pending) == 0 {
		return
	}
	kept := lane.pending[:0]
	for _, e := range lane.pending {
		if e.batchGroup == group {
			continue
		}
		kept = append(kept, e)
	}
	// 清除切片尾部对已取消消息的引用。
	for i := len(kept); i < len(lane.pending); i++ {
		lane.pending[i] = nil
	}
	lane.pending = kept
}

// 只有失败或恢复中的流才回读账本。已结算、已结束的流及时释放提示记录。
func (s *streamBatchSender) refreshRecoveryHint(key string, first *streamBatchEntry) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(first.gen.ctx), time.Second)
	defer cancel()
	state, found, err := s.c.streamOutbox.LoadStreamSendState(ctx, first.groupID, first.streamID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil && (!found || len(state.Unresolved) == 0 || state.Ended || state.Broken) {
		delete(s.recovering, key)
		return
	}
	if s.checkAllStreams || s.recovering[key] {
		return
	}
	// 故障期间限制保留的流 ID 数量，达到上限后保守地从存储核实。
	if len(s.recovering) >= MaxOutstandingPerConn {
		s.checkAllStreams = true
		s.recovering = nil
		return
	}
	if s.recovering == nil {
		s.recovering = make(map[string]bool)
	}
	s.recovering[key] = true
}

func (s *streamBatchSender) drainLane(key string, lane *streamBatchLane) {
	_, supportsBatchStore := s.c.streamOutbox.(AtomicStreamBatchOutboxStore)
	for {
		s.mu.Lock()
		if len(lane.pending) == 0 {
			lane.inFlight = false
			delete(s.lanes, key)
			s.mu.Unlock()
			return
		}
		first := lane.pending[0]
		cutoff := s.cutoffBytes(first.gen)
		batch := make([]*streamBatchEntry, 0, min(len(lane.pending), StreamBatchMaxItems))
		seenIDs := make(map[string]struct{}, min(len(lane.pending), StreamBatchMaxItems))
		estBytes := 128 + len(first.groupID) + len(first.streamID)
		for len(batch) < len(lane.pending) && len(batch) < StreamBatchMaxItems {
			cand := lane.pending[len(batch)]
			// 显式切片独占本次发送，避免失败或取消波及另一调用的部分条目。
			if cand.gen != first.gen || cand.batchGroup != first.batchGroup {
				break
			}
			// 重复 clientMessageId 延迟到下一轮处理，保证前轮结算完后走幂等回执或冲突检测。
			if _, dup := seenIDs[cand.clientMessageID]; dup {
				break
			}
			if len(batch) > 0 && cand.phase == StreamPhaseStart {
				break
			}
			// 非批量 Store 不允许在 Unresolved 非空时分配 end，因此在 end 之前截断。
			if !supportsBatchStore && len(batch) > 0 && cand.phase == StreamPhaseEnd {
				break
			}
			itemBytes := len(cand.data) + len(cand.clientMessageID) + len(cand.streamID) + 128
			if len(batch) > 0 && estBytes+itemBytes > cutoff {
				break
			}
			estBytes += itemBytes
			batch = append(batch, cand)
			seenIDs[cand.clientMessageID] = struct{}{}
			if cand.phase == StreamPhaseEnd {
				break
			}
		}
		lane.pending = append([]*streamBatchEntry(nil), lane.pending[len(batch):]...)
		recovering, checkAll := s.recovering[key], s.checkAllStreams
		s.mu.Unlock()

		s.flushBatch(batch, recovering || checkAll)
		if !checkAll && (recovering || first.batchGroup.haltedErr() != nil) {
			s.refreshRecoveryHint(key, first)
		}
	}
}

type streamBatchChunk struct {
	isNew   bool
	entries []*streamBatchEntry
	envs    []OutboundEnvelope
}

// 同流锁内检查持久化进度。跨调用或重启后，只能从最早的未决包恢复。
// 同批中旧包先结算，再为后面的新包分配序号。
func (s *streamBatchSender) checkStreamOrder(chunk streamBatchChunk, verifyOrder bool) error {
	first := chunk.entries[0]
	if chunk.isNew && first.batchGroup == nil && !verifyOrder {
		return nil
	}
	if chunk.isNew && first.phase == StreamPhaseStart {
		return nil
	}
	state, found, err := s.c.streamOutbox.LoadStreamSendState(first.gen.ctx, first.groupID, first.streamID)
	if err != nil {
		return streamStoreError("checking pending stream packets", err)
	}
	if !found || len(state.Unresolved) == 0 || state.Ended || state.Broken {
		return nil
	}
	earliest := state.NextSeq
	for seq := range state.Unresolved {
		if seq < earliest {
			earliest = seq
		}
	}
	if !chunk.isNew && chunk.envs[0].Stream.Seq == earliest &&
		state.Unresolved[earliest] == first.clientMessageID {
		return nil
	}
	blocked := newError(CodeOverloaded, "retry unresolved stream packet %d before publishing later packets", earliest)
	blocked.Retryable = true
	return blocked
}

func (s *streamBatchSender) notAcceptedResult(e *streamBatchEntry, err error) streamBatchResult {
	return streamBatchResult{
		receipt: PublishReceipt{
			GroupID:         e.groupID,
			ConversationID:  e.conversationID,
			ClientMessageID: e.clientMessageID,
			DeliveryClass:   DeliveryClassTransient,
			State:           PublishStateNotAccepted,
		},
		err: err,
	}
}

func (s *streamBatchSender) batchHaltedError(cause error) *AGMessageError {
	return newError(CodeConflict, "stream batch halted after earlier packet failure").WithCause(cause)
}

func (s *streamBatchSender) abortRemainingEntries(entries []*streamBatchEntry, cause error) {
	if len(entries) == 0 {
		return
	}
	haltErr := s.batchHaltedError(cause)
	for _, e := range entries {
		if e.batchGroup != nil {
			if e.batchGroup.isCancelled() {
				e.result <- s.notAcceptedResult(e, e.ctx.Err())
				continue
			}
			if ae := e.batchGroup.haltedErr(); ae != nil {
				e.result <- s.notAcceptedResult(e, s.batchHaltedError(ae))
				continue
			}
		}
		e.result <- s.notAcceptedResult(e, haltErr)
	}
}

func (s *streamBatchSender) flushBatch(batch []*streamBatchEntry, verifyOrder bool) {
	c := s.c
	first := batch[0]
	// 若全批调用方均已取消，直接返回，避免占锁或分配序号。
	allCanceled := true
	for _, e := range batch {
		if e.ctx.Err() == nil && !e.batchGroup.isCancelled() {
			allCanceled = false
			break
		}
	}
	if allCanceled {
		for _, e := range batch {
			err := e.ctx.Err()
			if err == nil {
				err = context.Canceled
			}
			e.result <- s.notAcceptedResult(e, err)
		}
		return
	}

	// 绑定连接级 gen.ctx（而非 single first.ctx），杜绝单条调用方取消连坐整批健康调用方。
	streamLock, lerr := c.streams.acquire(first.gen.ctx, first.gen.ctx.Done(), first.groupID, first.streamID)
	if lerr != nil {
		for _, e := range batch {
			if e.batchGroup != nil {
				e.batchGroup.fail(lerr)
			}
			e.result <- s.notAcceptedResult(e, lerr)
		}
		return
	}
	defer c.streams.release(streamLock)

	settleBase := context.WithoutCancel(first.gen.ctx)
	var chunks []streamBatchChunk
	for idx, e := range batch {
		if e.batchGroup != nil {
			if e.batchGroup.isCancelled() {
				err := e.ctx.Err()
				if err == nil {
					err = context.Canceled
				}
				e.result <- s.notAcceptedResult(e, err)
				s.abortRemainingEntries(batch[idx+1:], err)
				break
			}
			if ae := e.batchGroup.haltedErr(); ae != nil {
				e.result <- s.notAcceptedResult(e, s.batchHaltedError(ae))
				continue
			}
		}
		if e.ctx.Err() != nil {
			if e.batchGroup != nil {
				e.batchGroup.fail(e.ctx.Err())
				e.result <- s.notAcceptedResult(e, e.ctx.Err())
				s.abortRemainingEntries(batch[idx+1:], e.ctx.Err())
				break
			}
			e.result <- streamBatchResult{err: e.ctx.Err()}
			continue
		}
		existing, exists, err := c.store.LoadOutbound(first.gen.ctx, e.clientMessageID)
		if err != nil {
			le := newError(CodeInternal, "loading the outbound envelope failed").WithCause(err)
			if e.batchGroup != nil {
				e.batchGroup.fail(le)
				e.result <- s.notAcceptedResult(e, le)
				s.abortRemainingEntries(batch[idx+1:], le)
				break
			}
			e.result <- streamBatchResult{err: le}
			continue
		}
		if exists {
			if conflict := outboundConflict(existing, e.groupID, e.conversationID, DeliveryClassTransient, e.hash, &StreamMeta{ID: e.streamID, Phase: e.phase}); conflict != nil {
				if e.batchGroup != nil {
					e.batchGroup.fail(conflict)
					e.result <- s.notAcceptedResult(e, conflict)
					s.abortRemainingEntries(batch[idx+1:], conflict)
					break
				}
				e.result <- streamBatchResult{err: conflict}
				continue
			}
			if existing.Persisted || existing.Accepted {
				settleCtx, settleCancel := context.WithTimeout(settleBase, 5*time.Second)
				serr := c.settleAcceptedEnvelopeErr(settleCtx, existing)
				settleCancel()
				if serr != nil {
					c.reportError(serr)
					unk := c.unknownWithoutSave(existing, "settling the accepted stream envelope failed", serr)
					if e.batchGroup != nil {
						e.batchGroup.fail(unk)
						e.result <- streamBatchResult{err: unk}
						s.abortRemainingEntries(batch[idx+1:], unk)
						break
					}
					e.result <- streamBatchResult{err: unk}
					continue
				}
				e.result <- streamBatchResult{receipt: receiptFromEnvelope(existing)}
				continue
			}
			if serr := c.checkStreamRetry(first.gen.ctx, e.groupID, existing.Stream.ID); serr != nil {
				if e.batchGroup != nil {
					e.batchGroup.fail(serr)
					// 历史包已有序号，流已结束或损坏时保持明确冲突，不生成虚假重试句柄。
					e.result <- streamBatchResult{err: serr}
					s.abortRemainingEntries(batch[idx+1:], serr)
					break
				}
				e.result <- streamBatchResult{err: serr}
				continue
			}
			e.batchGroup.markFrozen(e.batchIndex, existing)
			// 严格按到达顺序分段：仅当与上一条 existing 重发包 seq 严格连续且前条非 end 时合并。
			canMerge := false
			if n := len(chunks); n > 0 && !chunks[n-1].isNew {
				prev := chunks[n-1].envs[len(chunks[n-1].envs)-1]
				if prev.Stream != nil && existing.Stream != nil &&
					prev.Stream.Phase != StreamPhaseEnd &&
					existing.Stream.Seq == prev.Stream.Seq+1 {
					canMerge = true
				}
			}
			if canMerge {
				last := &chunks[len(chunks)-1]
				last.entries = append(last.entries, e)
				last.envs = append(last.envs, existing)
			} else {
				chunks = append(chunks, streamBatchChunk{
					isNew:   false,
					entries: []*streamBatchEntry{e},
					envs:    []OutboundEnvelope{existing},
				})
			}
			continue
		}
		// 新包仅与紧邻的上一组新包合并，绝不越过前序未结算重发包提前分配 seq。
		if n := len(chunks); n > 0 && chunks[n-1].isNew {
			chunks[n-1].entries = append(chunks[n-1].entries, e)
		} else {
			chunks = append(chunks, streamBatchChunk{
				isNew:   true,
				entries: []*streamBatchEntry{e},
			})
		}
	}

	batchStore, hasBatchStore := c.streamOutbox.(AtomicStreamBatchOutboxStore)
	abortChunkSuffix := func(ci int, cause error) {
		for _, rem := range chunks[ci+1:] {
			if rem.isNew {
				s.abortRemainingEntries(rem.entries, cause)
			} else {
				for j, e := range rem.entries {
					e.result <- streamBatchResult{err: c.unknownWithoutSave(rem.envs[j], "preceding stream sub-batch was not accepted", cause)}
				}
			}
		}
	}
	for ci, ch := range chunks {
		if err := s.checkStreamOrder(ch, verifyOrder); err != nil {
			first.batchGroup.fail(err)
			if ch.isNew {
				for _, entry := range ch.entries {
					entry.result <- s.notAcceptedResult(entry, err)
				}
			} else {
				for index, entry := range ch.entries {
					entry.result <- streamBatchResult{err: c.unknownWithoutSave(ch.envs[index], "earlier stream packet is unresolved", err)}
				}
			}
			abortChunkSuffix(ci, err)
			return
		}
		if ch.isNew {
			liveEntries := make([]*streamBatchEntry, 0, len(ch.entries))
			rawEnvs := make([]OutboundEnvelope, 0, len(ch.entries))
			sends := make([]StreamSend, 0, len(ch.entries))
			nowWall := c.cfg.Clock.Now().UnixMilli()
			var groupHalted error
			for ei, e := range ch.entries {
				if e.batchGroup != nil {
					if e.batchGroup.isCancelled() {
						groupHalted = e.ctx.Err()
						if groupHalted == nil {
							groupHalted = context.Canceled
						}
						e.result <- s.notAcceptedResult(e, groupHalted)
						s.abortRemainingEntries(ch.entries[ei+1:], groupHalted)
						break
					}
					if ae := e.batchGroup.haltedErr(); ae != nil {
						groupHalted = ae
						s.abortRemainingEntries(ch.entries[ei:], ae)
						break
					}
				}
				if e.ctx.Err() != nil {
					if e.batchGroup != nil {
						groupHalted = e.ctx.Err()
						e.batchGroup.fail(groupHalted)
						e.result <- s.notAcceptedResult(e, groupHalted)
						s.abortRemainingEntries(ch.entries[ei+1:], groupHalted)
						break
					}
					e.result <- streamBatchResult{err: e.ctx.Err()}
					continue
				}
				liveEntries = append(liveEntries, e)
				rawEnvs = append(rawEnvs, OutboundEnvelope{
					ClientMessageID: e.clientMessageID,
					GroupID:         e.groupID,
					ConversationID:  e.conversationID,
					DeliveryClass:   DeliveryClassTransient,
					Data:            e.data,
					DataHash:        e.hash,
					CreatedAtMs:     nowWall,
					Stream:          &StreamMeta{ID: e.streamID, Phase: e.phase},
				})
				sends = append(sends, StreamSend{ID: e.streamID, Phase: e.phase})
			}
			if len(liveEntries) == 0 {
				if groupHalted != nil {
					abortChunkSuffix(ci, groupHalted)
					return
				}
				continue
			}
			if hasBatchStore {
				begun, serr := s.beginBatchWithGroupFence(first.gen, first.groupID, batchStore, liveEntries, rawEnvs, sends)
				if serr != nil {
					if len(begun) == 0 && len(liveEntries) > 0 {
						// 取消在分配前生效时，沿用原调用的取消原因。
						if liveEntries[0].batchGroup != nil && liveEntries[0].batchGroup.isCancelled() {
							for _, e := range liveEntries {
								err := e.ctx.Err()
								if err == nil {
									err = context.Canceled
								}
								e.result <- s.notAcceptedResult(e, err)
							}
							abortChunkSuffix(ci, serr)
							return
						}
						se := streamStoreError("beginning the stream batch failed", serr)
						for _, e := range liveEntries {
							e.batchGroup.fail(se)
							e.result <- s.notAcceptedResult(e, se)
						}
						abortChunkSuffix(ci, se)
						return
					}
				}
				ch.entries = liveEntries
				ch.envs = begun
			} else {
				keptEntries := make([]*streamBatchEntry, 0, len(liveEntries))
				keptEnvs := make([]OutboundEnvelope, 0, len(liveEntries))
				var allocErr error
				for i, e := range liveEntries {
					begun, serr := s.beginSingleWithGroupFence(first.gen, e, rawEnvs[i], sends[i])
					if serr != nil {
						se := streamStoreError("beginning the stream packet failed", serr)
						allocErr = se
						e.batchGroup.fail(se)
						e.result <- s.notAcceptedResult(e, se)
						// 绝不继续分配后续包，防止后包冒用失败包序号。
						s.abortRemainingEntries(liveEntries[i+1:], se)
						break
					}
					keptEntries = append(keptEntries, e)
					keptEnvs = append(keptEnvs, begun)
				}
				if len(keptEntries) == 0 {
					if allocErr != nil {
						abortChunkSuffix(ci, allocErr)
						return
					}
					continue
				}
				ch.entries = keptEntries
				ch.envs = keptEnvs
				if allocErr != nil {
					// 旧存储只能逐包分配。部分成功时保留原序号，先重试未决前缀。
					for i, env := range keptEnvs {
						keptEntries[i].result <- streamBatchResult{err: c.unknownWithoutSave(env, "stream batch allocation aborted before send", allocErr)}
					}
					abortChunkSuffix(ci, allocErr)
					return
				}
			}
			if groupHalted != nil {
				// liveEntries 之前已分配成功，先按顺序发完 liveEntries（它们在失败项之前），
				// 若成功再中止后续；如果失败则在 sendWireBatch 后直接退出。
				runs := splitContiguousRuns(ch.entries, ch.envs)
				for si, sub := range runs {
					if ok, serr := s.sendWireBatch(first.gen, first.groupID, first.streamID, sub.entries, sub.envs); !ok {
						for _, rem := range runs[si+1:] {
							for j, e := range rem.entries {
								e.result <- streamBatchResult{err: c.unknownWithoutSave(rem.envs[j], "preceding stream sub-batch was not accepted", serr)}
							}
						}
						abortChunkSuffix(ci, serr)
						return
					}
				}
				abortChunkSuffix(ci, groupHalted)
				return
			}
		}
		// 纵深防御：按严格连续 seq 且唯一 clientMessageId 且 end 仅在批尾切片发送。
		runs := splitContiguousRuns(ch.entries, ch.envs)
		for si, sub := range runs {
			if ok, serr := s.sendWireBatch(first.gen, first.groupID, first.streamID, sub.entries, sub.envs); !ok {
				for _, rem := range runs[si+1:] {
					for j, e := range rem.entries {
						e.result <- streamBatchResult{err: c.unknownWithoutSave(rem.envs[j], "preceding stream sub-batch was not accepted", serr)}
					}
				}
				abortChunkSuffix(ci, serr)
				return
			}
		}
	}
}

// 同一个网络批次只属于一个显式调用，或全部来自单条调用。
// 取消方取快照时，分配事务和冻结结果必须同时可见。
func (s *streamBatchSender) beginBatchWithGroupFence(
	gen *activeConn,
	groupID string,
	batchStore AtomicStreamBatchOutboxStore,
	liveEntries []*streamBatchEntry,
	rawEnvs []OutboundEnvelope,
	sends []StreamSend,
) ([]OutboundEnvelope, error) {
	group := liveEntries[0].batchGroup
	if group != nil {
		group.mu.Lock()
		defer group.mu.Unlock()
		if group.cancelled {
			return nil, context.Canceled
		}
		if group.abortErr != nil {
			return nil, group.abortErr
		}
	}
	begun, err := batchStore.BeginStreamBatch(gen.ctx, groupID, rawEnvs, sends, s.c.nowMillis(gen))
	if err != nil {
		return nil, err
	}
	if len(begun) != len(liveEntries) {
		return nil, newError(CodeInternal, "stream store returned an incomplete batch")
	}
	if group != nil {
		for i, entry := range liveEntries {
			group.frozen[entry.batchIndex] = begun[i]
		}
	}
	return begun, nil
}

func (s *streamBatchSender) beginSingleWithGroupFence(
	gen *activeConn,
	e *streamBatchEntry,
	rawEnv OutboundEnvelope,
	send StreamSend,
) (OutboundEnvelope, error) {
	if e.batchGroup != nil {
		e.batchGroup.mu.Lock()
		defer e.batchGroup.mu.Unlock()
		if e.batchGroup.cancelled {
			return OutboundEnvelope{}, context.Canceled
		}
		if e.batchGroup.abortErr != nil {
			return OutboundEnvelope{}, e.batchGroup.abortErr
		}
		begun, serr := s.c.streamOutbox.BeginStreamPacket(gen.ctx, e.groupID, rawEnv, send, s.c.nowMillis(gen))
		if serr != nil {
			return OutboundEnvelope{}, serr
		}
		e.batchGroup.frozen[e.batchIndex] = begun
		return begun, nil
	}
	return s.c.streamOutbox.BeginStreamPacket(gen.ctx, e.groupID, rawEnv, send, s.c.nowMillis(gen))
}

func splitContiguousRuns(entries []*streamBatchEntry, envs []OutboundEnvelope) []streamBatchChunk {
	if len(envs) == 0 {
		return nil
	}
	var out []streamBatchChunk
	start := 0
	seen := map[string]struct{}{envs[0].ClientMessageID: {}}
	for i := 1; i < len(envs); i++ {
		prev, cur := envs[i-1], envs[i]
		_, dup := seen[cur.ClientMessageID]
		contiguous := prev.Stream != nil && cur.Stream != nil &&
			prev.Stream.Phase != StreamPhaseEnd &&
			cur.Stream.Seq == prev.Stream.Seq+1 &&
			!dup
		if !contiguous {
			out = append(out, streamBatchChunk{entries: entries[start:i], envs: envs[start:i]})
			start = i
			seen = map[string]struct{}{}
		}
		seen[cur.ClientMessageID] = struct{}{}
	}
	out = append(out, streamBatchChunk{entries: entries[start:], envs: envs[start:]})
	return out
}

func (s *streamBatchSender) settleBatchOutcome(gen *activeConn, groupID, streamID string, outcome StreamPacketOutcome, envs []OutboundEnvelope) error {
	if len(envs) == 0 {
		return nil
	}
	settleCtx, cancel := context.WithTimeout(context.WithoutCancel(gen.ctx), 5*time.Second)
	defer cancel()
	if bs, ok := s.c.streamOutbox.(AtomicStreamBatchOutboxStore); ok {
		if serr := bs.SettleStreamBatch(settleCtx, groupID, streamID, outcome, envs); serr != nil {
			wrapped := newError(CodeInternal, "settling the stream batch failed").WithCause(serr)
			s.c.reportError(wrapped)
			return wrapped
		}
		return nil
	}
	for _, env := range envs {
		if serr := s.c.streamOutbox.SettleStreamPacket(settleCtx, env.GroupID, env.Stream.ID, env.Stream.Seq, outcome, env); serr != nil {
			wrapped := newError(CodeInternal, "settling the stream packet failed").WithCause(serr)
			s.c.reportError(wrapped)
			return wrapped
		}
	}
	return nil
}

func (s *streamBatchSender) sendWireBatch(gen *activeConn, groupID, streamID string, entries []*streamBatchEntry, envs []OutboundEnvelope) (bool, error) {
	c := s.c
	failGroup := entries[0].batchGroup.fail
	reqBody := buildStreamBatchRequest(groupID, streamID, envs)
	frameID := c.cfg.IDs.NewID()
	raw, encErr := encodeCall(frameID, OpStreamBatchPublishV1, reqBody, nil)
	if encErr != nil {
		for i := range envs {
			envs[i].State = "failed"
		}
		_ = s.settleBatchOutcome(gen, groupID, streamID, StreamPacketBroken, envs)
		failGroup(encErr)
		for _, e := range entries {
			e.result <- streamBatchResult{err: encErr}
		}
		return false, encErr
	}

	// 整批 exchange 绑定连接级 gen.ctx（加 AcceptTimeout），避免首条调用方取消连坐全批。
	callCtx, cancel := context.WithTimeout(gen.ctx, c.cfg.AcceptTimeout)
	reply, xerr := c.exchange(callCtx, gen, frameID, "call", raw)
	cancel()
	if xerr != nil {
		// 含 end 的尾批断连超 30s 后服务端 XStream 已回收可能返回 CONFLICT，按流已终结收敛。
		if xerr.Code == CodeConflict {
			expiredTail := false
			for _, env := range envs {
				if env.Stream != nil && env.Stream.Phase == StreamPhaseEnd && c.nowMillis(gen)-env.Stream.IssuedAtMs > 30_000 {
					expiredTail = true
					break
				}
			}
			if expiredTail {
				for i := range envs {
					envs[i].State = "failed"
				}
				_ = s.settleBatchOutcome(gen, groupID, streamID, StreamPacketBroken, envs)
				failGroup(xerr)
				for _, e := range entries {
					e.result <- streamBatchResult{err: xerr}
				}
				return false, xerr
			}
		}
		definite := xerr.Code == CodeMessageConflict || xerr.Code == CodeInvalidArgument ||
			xerr.Code == CodeDataTooLarge || xerr.Code == CodeNotVirtualGroupMember ||
			xerr.Code == CodeVirtualGroupClosed || xerr.Code == CodeStaleMemberRevision ||
			xerr.Code == CodeUnauthorized || xerr.Code == CodeNotFound ||
			xerr.Code == CodeConflict || xerr.Code == CodeUnsupportedVersion
		switch {
		case xerr.Code == CodeOverloaded:
			settleCtx, settleCancel := context.WithTimeout(context.WithoutCancel(gen.ctx), 5*time.Second)
			failGroup(xerr)
			for i, env := range envs {
				c.markEnvelopeState(settleCtx, env.ClientMessageID, "failed")
				itemErr := &AGMessageError{
					Code:            CodeOverloaded,
					Message:         xerr.Message,
					Retryable:       true,
					ClientMessageID: env.ClientMessageID,
					GroupID:         env.GroupID,
					ConversationID:  env.ConversationID,
					Retry: &PublishRetry{
						ClientMessageID: env.ClientMessageID,
						GroupID:         env.GroupID,
						ConversationID:  env.ConversationID,
						DeliveryClass:   env.DeliveryClass,
						DataHash:        env.DataHash,
					},
				}
				entries[i].result <- streamBatchResult{err: itemErr}
			}
			settleCancel()
		case definite:
			for i := range envs {
				envs[i].State = "failed"
			}
			_ = s.settleBatchOutcome(gen, groupID, streamID, StreamPacketBroken, envs)
			failGroup(xerr)
			for i, env := range envs {
				itemErr := *xerr
				itemErr.ClientMessageID = env.ClientMessageID
				itemErr.GroupID = env.GroupID
				itemErr.ConversationID = env.ConversationID
				entries[i].result <- streamBatchResult{err: &itemErr}
			}
		default:
			failGroup(xerr)
			for i, env := range envs {
				entries[i].result <- streamBatchResult{err: c.unknownPublish(env, xerr.Message)}
			}
		}
		return false, xerr
	}

	// 先核验整帧，避免中间项未确认却提前结算 end，令原序号无法重试。
	receipt, err := validateStreamBatchReceipt(reply, groupID, streamID, envs)
	if err != nil {
		failGroup(err)
		for i, env := range envs {
			entries[i].result <- streamBatchResult{err: c.unknownWithoutSave(env, err.Error(), err)}
		}
		return false, err
	}
	for i := range envs {
		envs[i].ServerMessageID = receipt.Items[i].ServerMessageID
		envs[i].Accepted = true
		envs[i].State = "accepted"
	}
	if serr := s.settleBatchOutcome(gen, groupID, streamID, StreamPacketAccepted, envs); serr != nil {
		failGroup(serr)
		for i, env := range envs {
			entries[i].result <- streamBatchResult{err: c.unknownWithoutSave(env, "settling the stream batch failed", serr)}
		}
		return false, serr
	}
	for i, env := range envs {
		entries[i].result <- streamBatchResult{receipt: receiptFromEnvelope(env)}
	}
	return true, nil
}

type streamBatchReceipt struct {
	GroupID        string `json:"groupId"`
	ConversationID string `json:"conversationId"`
	StreamID       string `json:"streamId"`
	State          string `json:"state"`
	Items          []struct {
		ClientMessageID string `json:"clientMessageId"`
		ServerMessageID string `json:"serverMessageId"`
		Seq             string `json:"seq"`
		Phase           string `json:"phase"`
	} `json:"items"`
}

func validateStreamBatchReceipt(reply *frame, groupID, streamID string, envs []OutboundEnvelope) (*streamBatchReceipt, error) {
	var receipt streamBatchReceipt
	if reply == nil || reply.Type != frameCallResult {
		return nil, newError(CodePersistenceUnknown, "missing stream batch call_result")
	}
	op, err := reply.text("operation")
	if err != nil || op != OpStreamBatchPublishV1 || json.Unmarshal(reply.rawField("result"), &receipt) != nil ||
		receipt.GroupID != groupID || receipt.ConversationID != envs[0].ConversationID || receipt.StreamID != streamID ||
		receipt.State != "accepted" || len(receipt.Items) != len(envs) {
		return nil, newError(CodePersistenceUnknown, "invalid stream batch receipt")
	}
	for i, env := range envs {
		item := receipt.Items[i]
		if item.ClientMessageID != env.ClientMessageID || item.ServerMessageID == "" ||
			item.Seq != strconv.FormatUint(env.Stream.Seq, 10) || item.Phase != env.Stream.Phase {
			return nil, newError(CodePersistenceUnknown, "stream batch receipt mismatch at index %d", i)
		}
	}
	return &receipt, nil
}

func buildStreamBatchRequest(groupID, streamID string, envs []OutboundEnvelope) []byte {
	var buf bytes.Buffer
	buf.WriteString(`{"groupId":`)
	b, _ := json.Marshal(groupID)
	buf.Write(b)
	buf.WriteString(`,"streamId":`)
	b, _ = json.Marshal(streamID)
	buf.Write(b)
	buf.WriteString(`,"items":[`)
	for i, env := range envs {
		if i > 0 {
			buf.WriteByte(',')
		}
		buf.WriteString(`{"clientMessageId":`)
		b, _ = json.Marshal(env.ClientMessageID)
		buf.Write(b)
		buf.WriteString(`,"stream":{"id":`)
		b, _ = json.Marshal(env.Stream.ID)
		buf.Write(b)
		buf.WriteString(`,"phase":`)
		b, _ = json.Marshal(env.Stream.Phase)
		buf.Write(b)
		buf.WriteString(`,"seq":"`)
		buf.WriteString(strconv.FormatUint(env.Stream.Seq, 10))
		buf.WriteString(`","issuedAtMs":`)
		buf.WriteString(strconv.FormatInt(env.Stream.IssuedAtMs, 10))
		buf.WriteString(`},"data":`)
		buf.Write(env.Data)
		buf.WriteByte('}')
	}
	buf.WriteString(`]}`)
	return buf.Bytes()
}
