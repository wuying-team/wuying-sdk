package agmessage

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

// Receive-side per-stream sequencing (replay_v1). Packets of one stream are
// delivered contiguously: a packet is handed to the handlers only after every
// earlier seq arrived. Gaps are healed by replaying stream_history from replay
// worker goroutines -- never from the WebSocket read loop, because the fetch
// waits for a call_result that only that loop can settle. Nothing here touches
// the durable inbox or cursors: a stream cursor is in-memory and lives as long
// as the Client, so a reconnect of the same Client keeps it while a new Client
// never claims to have recovered old streams.
const (
	// maxTransientStreamTracks bounds the simultaneously tracked streams per
	// group (LRU).
	maxTransientStreamTracks = 64
	// maxStreamSeqsTracked bounds one stream's dedup window.
	maxStreamSeqsTracked = 2048
	// maxStreamPendingPackets bounds one stream's out-of-order buffer.
	maxStreamPendingPackets = 256
	// maxStreamReplayPages bounds the stream_history fetches of one replay run.
	maxStreamReplayPages = 64
	// streamReplayWorkers bounds the concurrent replay fetches of the client.
	streamReplayWorkers = 2
)

type streamRecvKey struct {
	groupID      string
	senderUserID string
	streamID     string
}

type streamPacketMark struct {
	phase string
	hash  string
}

type streamPendingPacket struct {
	msg  TransientMessage
	mark streamPacketMark
}

// streamRecvTrack is the in-memory receive state of one stream. memberGeneration
// fences it against re-joins, endSeq/nextExpected fence it against post-end and
// out-of-order packets, and broken marks unrecoverable loss until a fresh
// start restarts the stream.
type streamRecvTrack struct {
	pendingBytes      int
	memberGeneration  uint64
	lastAtMs          int64
	silenceProbeCount int
	lastProbeAtMs     int64
	// nextExpected is the lowest seq not delivered yet; seq 1 is the first
	// packet, so a fresh track starts at 1.
	nextExpected uint64
	endSeq       uint64
	broken       bool
	overflowed   bool
	// queued is true while one replay job for this track is pending or running.
	queued bool

	seen    map[uint64]streamPacketMark
	order   []uint64
	pending map[uint64]*streamPendingPacket
}

// streamSequencer owns the receive-side stream state and the bounded replay
// pool. It is created per inbound manager (per Client), so its cursors survive
// reconnects of the same Client and are never persisted.
type streamSequencer struct {
	once sync.Once
	m    *inboundManager

	mu     sync.Mutex
	tracks map[streamRecvKey]*streamRecvTrack
	lru    map[string][]streamRecvKey

	queue []streamRecvKey
	wake  chan struct{}
}

func newStreamSequencer(m *inboundManager) *streamSequencer {
	s := &streamSequencer{
		m:      m,
		tracks: make(map[streamRecvKey]*streamRecvTrack),
		lru:    make(map[string][]streamRecvKey),
		wake:   make(chan struct{}, 1),
	}
	return s
}

// forgetGroup释放已撤销群的回放/去重正文；空groupID仅用于Client最终关闭。
// 不发RPC、不等待回放任务；运行中的旧任务由track指针及成员代际检查拒绝续写。
func (s *streamSequencer) forgetGroup(groupID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for key := range s.tracks {
		if groupID == "" || key.groupID == groupID {
			delete(s.tracks, key)
		}
	}
	if groupID == "" {
		s.lru = make(map[string][]streamRecvKey)
	} else {
		delete(s.lru, groupID)
	}
	queue := s.queue[:0]
	for _, key := range s.queue {
		if groupID != "" && key.groupID != groupID {
			queue = append(queue, key)
		}
	}
	// 尾部也清零，不能让slice容量继续持有退群ID。
	clear(s.queue[len(queue):])
	s.queue = queue
}

func (s *streamSequencer) start() {
	s.once.Do(func() {
		for range streamReplayWorkers {
			go s.worker()
		}
		go s.tailSilenceLoop()
	})
}

// tailSilenceLoop 定期探测活跃但长时间未收新帧且尚未闭合的流，
// 防止网关慢会话跳帧恰巧跳过最后一个 end 尾帧且连接未断开时 UI 长期停留在“生成中”。
// 采用 3 次指数退避（默认 8s -> 16s -> 32s），新包到达后复位计数。
const maxStreamTailSilenceProbes = 3

func (s *streamSequencer) tailSilenceLoop() {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-s.m.ctx.Done():
			return
		case <-ticker.C:
		}
		baseMs := streamTailSilenceProbeAfter.Milliseconds()
		nowMs := s.m.c.cfg.Clock.Now().UnixMilli()
		s.mu.Lock()
		for key, tr := range s.tracks {
			if tr.broken || tr.endSeq != 0 || tr.nextExpected <= 1 || tr.queued || tr.silenceProbeCount >= maxStreamTailSilenceProbes {
				continue
			}
			waitMs := baseMs << tr.silenceProbeCount
			refMs := tr.lastAtMs
			if tr.silenceProbeCount > 0 && tr.lastProbeAtMs > refMs {
				refMs = tr.lastProbeAtMs
			}
			if nowMs-refMs < waitMs {
				continue
			}
			tr.silenceProbeCount++
			tr.lastProbeAtMs = nowMs
			s.scheduleLocked(key)
		}
		s.mu.Unlock()
	}
}

// worker drains the replay queue. Jobs run until the client closes.
func (s *streamSequencer) worker() {
	for {
		select {
		case <-s.m.ctx.Done():
			return
		case <-s.wake:
		}
		for {
			s.mu.Lock()
			if len(s.queue) == 0 {
				s.mu.Unlock()
				break
			}
			key := s.queue[0]
			s.queue = s.queue[1:]
			if len(s.queue) > 0 {
				wakeChan(s.wake)
			}
			s.mu.Unlock()
			s.runReplay(key)
		}
	}
}

// admitPush is the read-loop entry: one stream packet arrived over the
// WebSocket. It never performs RPC, so it can never deadlock the read loop.
func (s *streamSequencer) admitPush(d *deliveryInfo, data json.RawMessage, hash string) {
	s.start()
	s.admit(streamRecvKey{groupID: d.GroupID, senderUserID: d.SenderUserID, streamID: d.Stream.ID},
		d.MessageID, d.ClientMessageID, d.Stream.Phase, d.Stream.Seq, d.Stream.IssuedAtMs, d.Stream.SeqString, data, hash, false)
}

// admit applies the frozen receive rules for one packet and hands contiguous
// packets to the group queue. It is the single admission path for pushes (read
// loop) and replayed records (replay workers). It returns true when the packet
// was newly admitted; duplicates, conflicts and refused packets return false.
func (s *streamSequencer) admit(key streamRecvKey, messageID, clientMessageID, phase string, seq uint64, issuedAtMs int64, seqString string, data json.RawMessage, hash string, fromReplay bool, expected ...*streamRecvTrack) bool {
	c := s.m.c
	if s.m.ctx.Err() != nil {
		return false
	}
	identity, _ := json.Marshal([]any{messageID, clientMessageID, phase, seq, issuedAtMs, hash})
	sum := sha256.Sum256(identity)
	hash = hex.EncodeToString(sum[:])
	nowMs := c.cfg.Clock.Now().UnixMilli()
	var memberGeneration uint64
	if c.demand != nil {
		memberGeneration = c.demand.memberGeneration(key.groupID)
	}
	overflowing := false

	s.mu.Lock()
	// Close与admit并发时必须在状态锁内复查，不能清理后又插入旧流。
	if s.m.ctx.Err() != nil {
		s.mu.Unlock()
		return false
	}
	if fromReplay && (len(expected) != 1 || s.tracks[key] != expected[0]) {
		s.mu.Unlock()
		return false
	}
	if c.demand != nil && !c.demand.isActive(key.groupID) {
		s.mu.Unlock()
		return false
	}
	tr := s.touchLocked(key, nowMs)
	if fromReplay && tr.memberGeneration != memberGeneration {
		s.mu.Unlock()
		return false
	}
	if prev := tr.memberGeneration; prev != 0 && memberGeneration != 0 && prev != memberGeneration {
		// 重新入群后旧代际的游标与去重窗口全部作废，新流必须从头开始。
		resetTrack(tr)
	}
	tr.memberGeneration = memberGeneration

	// 已结束/失去连续性的流不能被迟到start重开；新流必须使用新ID。

	if seq == 0 {
		s.mu.Unlock()
		c.reportError(streamConflictError(key, seq, "carries no replay seq"))
		return false
	}
	if mark, ok := tr.seen[seq]; ok {
		if mark.hash == hash && phasesCompatible(mark.phase, phase) {
			s.mu.Unlock()
			return false // 同seq同内容：静默去重
		}
		s.mu.Unlock()
		c.reportError(streamConflictError(key, seq, "was already delivered with different metadata or content"))
		return false
	}
	if tr.broken {
		s.mu.Unlock()
		c.reportError(streamConflictError(key, seq, "arrived after the stream was torn down for unrecoverable packet loss; a fresh start is required"))
		return false
	}
	if seq < tr.nextExpected {
		s.mu.Unlock()
		return false // 已交付过的旧包再次出现（去重窗口之外）：静默丢弃
	}
	if tr.endSeq != 0 && seq > tr.endSeq {
		s.mu.Unlock()
		c.reportError(streamConflictError(key, seq, "arrived after the end (seq %d)", tr.endSeq))
		return false
	}
	if phase == StreamPhaseStart && seq != 1 {
		s.mu.Unlock()
		c.reportError(streamConflictError(key, seq, "start must carry seq 1"))
		return false
	}
	if seq == 1 && phase != "" && phase != StreamPhaseStart {
		s.mu.Unlock()
		c.reportError(streamConflictError(key, seq, "seq 1 must carry phase start"))
		return false
	}

	tr.seen[seq] = streamPacketMark{phase: phase, hash: hash}
	tr.silenceProbeCount = 0
	tr.lastProbeAtMs = 0
	tr.order = append(tr.order, seq)
	if len(tr.order) > maxStreamSeqsTracked {
		oldest := tr.order[0]
		tr.order = tr.order[1:]
		delete(tr.seen, oldest)
	}
	if phase == StreamPhaseEnd && (tr.endSeq == 0 || seq > tr.endSeq) {
		tr.endSeq = seq
	}

	out := make([]TransientMessage, 0, 4)
	if seq == tr.nextExpected {
		out = append(out, transientForStream(key, messageID, clientMessageID, phase, seq, seqString, issuedAtMs, data))
		tr.nextExpected++
		for {
			p := tr.pending[tr.nextExpected]
			if p == nil {
				break
			}
			delete(tr.pending, tr.nextExpected)
			tr.pendingBytes -= len(p.msg.Data)
			out = append(out, p.msg)
			tr.nextExpected++
		}
	} else if seq > tr.nextExpected {
		if len(tr.pending) >= maxStreamPendingPackets || tr.pendingBytes+len(data) > 4<<20 {
			overflowing = !tr.overflowed
			tr.overflowed = true
			// 没有进入缓冲的包不能登记为已接收，否则后续历史重放会被错误去重。
			delete(tr.seen, seq)
			tr.order = tr.order[:len(tr.order)-1]
		} else {
			tr.pendingBytes += len(data)
			tr.pending[seq] = &streamPendingPacket{
				msg:  transientForStream(key, messageID, clientMessageID, phase, seq, seqString, issuedAtMs, data),
				mark: streamPacketMark{phase: phase, hash: hash},
			}
		}
	}
	// 结束包交付后，缓冲中比结束更大的seq永远不可能被合法交付。
	var strays []uint64
	endSeq := tr.endSeq
	if endSeq != 0 && tr.nextExpected > endSeq && len(tr.pending) > 0 {
		for pendingSeq := range tr.pending {
			delete(tr.pending, pendingSeq)
			strays = append(strays, pendingSeq)
		}
		tr.pendingBytes = 0
	}
	if len(tr.pending) == 0 {
		tr.overflowed = false
	}
	if !fromReplay && len(tr.pending) > 0 {
		s.scheduleLocked(key)
	}
	// 在s.mu内入队：并发admit之间seq顺序不能倒置（s.mu → m.mu → g.mu，
	// 不存在相反方向的持锁路径）。
	for i := range out {
		out[i].streamMemberGeneration = memberGeneration
	}
	queued := s.m.queueTransients(key.groupID, out)
	s.mu.Unlock()
	if !queued {
		c.reportError(newError(CodeOverloaded, "stream callback queue exceeded its bounded capacity"))
	}

	if overflowing {
		c.reportError(streamOverflowError(key))
	}
	for _, stray := range strays {
		c.reportError(streamConflictError(key, stray, "exceeds the end (seq %d) and can never be delivered", endSeq))
	}
	return true
}

// admitRecords feeds one replay page through the shared admission path.
// Unlike runReplay it returns whether any record was newly admitted and the
// highest record seq, so the run can pick its continuation point.
func (s *streamSequencer) admitRecords(key streamRecvKey, page *StreamHistoryPage, afterSeq uint64, expected *streamRecvTrack) (progress bool, maxRecordSeq uint64) {
	for i := range page.Records {
		rec := &page.Records[i]
		if rec.Seq == 0 || rec.Seq <= afterSeq {
			continue
		}
		if rec.Seq > maxRecordSeq {
			maxRecordSeq = rec.Seq
		}
		canonical, hash, derr := canonicalBusinessData(rec.Data)
		if derr != nil {
			s.m.c.reportError(newError(CodeInvalidArgument,
				"replay record for stream %s (group %s) seq %d has invalid data", key.streamID, key.groupID, rec.Seq).WithCause(derr))
			continue
		}
		if s.admit(key, rec.MessageID, rec.ClientMessageID, rec.Phase, rec.Seq, rec.IssuedAtMs, "", canonical, hash, true, expected) {
			progress = true
		}
	}
	return progress, maxRecordSeq
}

// runReplay heals one stream by fetching stream_history pages from the
// beginning of the missing window. It runs on a replay worker; the exchange
// inside streamHistoryOnGen must never run on the WebSocket read loop.
func (s *streamSequencer) runReplay(key streamRecvKey) {
	c := s.m.c
	s.mu.Lock()
	owned := s.tracks[key]
	s.mu.Unlock()
	if owned == nil {
		return
	}
	var generation *activeConn
	requeue := false
	defer func() {
		next, nextErr := c.currentConn()
		changed := nextErr == nil && generation != nil && next != generation && next.streamOK.Load()
		s.mu.Lock()
		if tr := s.tracks[key]; tr == owned {
			tr.queued = false
			if requeue || changed {
				s.scheduleLocked(key)
			}
		}
		s.mu.Unlock()
	}()
	if c.cfg.StreamMode == "" || s.m.isClosed() {
		return
	}
	gen, gerr := c.currentConn()
	if gerr != nil || gen == nil || !gen.streamOK.Load() {
		return
	}
	generation = gen
	pages := 0
	var target uint64
	for pages < maxStreamReplayPages {
		if s.m.ctx.Err() != nil || gen.ctx.Err() != nil {
			return
		}
		// 快照请求起点；成员代际/活跃性在这里做连接代际与成员代际围栏。
		s.mu.Lock()
		tr := s.tracks[key]
		if tr != owned || tr.broken || len(tr.seen) == 0 {
			s.mu.Unlock()
			return
		}
		if tr.endSeq != 0 && tr.nextExpected > tr.endSeq {
			s.mu.Unlock()
			return
		}
		if c.demand != nil {
			if !c.demand.isActive(key.groupID) {
				s.mu.Unlock()
				return
			}
			if mg := c.demand.memberGeneration(key.groupID); mg != 0 && mg != tr.memberGeneration {
				s.mu.Unlock()
				return
			}
		}
		afterSeq := tr.nextExpected - 1
		memberGeneration := tr.memberGeneration
		s.mu.Unlock()

		page, ferr := c.streamHistoryOnGen(gen, key, afterSeq, StreamHistoryMaxRecords)
		if ferr != nil {
			if gen.ctx.Err() != nil || s.m.ctx.Err() != nil {
				return // 连接代际已失效：交给下一次重连补齐
			}
			var ae *AGMessageError
			if errors.As(ferr, &ae) && ae.Code == CodeNotFound {
				s.tearDown(key, streamLifecycleError(CodeNotFound, key,
					"the server no longer retains packets after seq %d (not_found)", afterSeq))
				return
			}
			c.reportError(newError(CodeInternal,
				"stream_history failed for stream %s (group %s, sender %s)", key.streamID, key.groupID, key.senderUserID).WithCause(ferr))
			return
		}
		current, currentErr := c.currentConn()
		if currentErr != nil || current != gen || gen.ctx.Err() != nil || s.m.ctx.Err() != nil {
			return
		}
		if c.demand != nil && (!c.demand.isActive(key.groupID) || c.demand.memberGeneration(key.groupID) != memberGeneration) {
			return
		}
		if target == 0 {
			target = page.MaxSeq
		}
		progress, maxRecordSeq := s.admitRecords(key, page, afterSeq, tr)
		pages++

		// 推进续取游标：取快照nextExpected、页尾与最大记录seq的最大值，
		// 避免在缺口未闭合时反复抓取同一页。
		s.mu.Lock()
		tr = s.tracks[key]
		if tr != owned || tr.broken {
			s.mu.Unlock()
			return
		}
		if tr.nextExpected-1 > afterSeq {
			afterSeq = tr.nextExpected - 1
		}
		gapOpen := len(tr.pending) > 0
		nextExpected := tr.nextExpected
		ended := tr.endSeq != 0 && tr.nextExpected > tr.endSeq
		s.mu.Unlock()
		if ended {
			return
		}
		if page.NextAfterSeq > afterSeq {
			afterSeq = page.NextAfterSeq
		}
		if maxRecordSeq > afterSeq {
			afterSeq = maxRecordSeq
		}
		if !gapOpen && !page.More && page.Status != StreamStatusClosed && page.Status != StreamStatusNotFound && page.Status != StreamStatusTruncated {
			return // 缺口已闭合，等待后续Push
		}
		switch page.Status {
		case StreamStatusNotFound:
			s.tearDown(key, streamLifecycleError(CodeNotFound, key,
				"the stream is no longer retained while seq %d is missing", nextExpected))
			return
		case StreamStatusTruncated:
			// 与Node一致：先明确通知早期数据丢失，再补拉仍保留的尾部；不伪装完整流。
			if page.MinSeq > nextExpected {
				s.mu.Lock()
				if s.tracks[key] != owned {
					s.mu.Unlock()
					return
				}
				for n := range owned.pending {
					delete(owned.seen, n)
				}
				owned.pending = make(map[uint64]*streamPendingPacket)
				owned.pendingBytes = 0
				owned.nextExpected = page.MinSeq
				s.mu.Unlock()
				s.notifyLifecycle(key, StreamStatusTruncated)
				continue
			}
			s.tearDown(key, streamLifecycleError(CodeNotFound, key,
				"the replay window dropped packets while seq %d is missing (truncated)", nextExpected))
			return
		case StreamStatusClosed, StreamStatusClosing:
			if !page.More {
				s.tearDown(key, streamLifecycleError(CodeNotFound, key,
					"the stream is %s and seq %d is no longer retained", page.Status, nextExpected))
				return
			}
		}
		if !page.More {
			// active流：缺口只能由后续Push或下一次重连触发，不在这里忙等。
			return
		}
		if nextExpected > target {
			return
		}
		if !progress {
			return // 本页没有任何新增记录：避免空转，等下一次触发
		}
	}
	// 页数达到上限且仍有进展：释放worker，排下一轮继续。
	requeue = true
}

// tearDown marks one stream broken after unrecoverable loss: buffered packets
// are dropped, the loss is reported visibly, and new packets are refused with
// MESSAGE_CONFLICT until a fresh start (phase start, seq 1) restarts the id.
func (s *streamSequencer) tearDown(key streamRecvKey, err *AGMessageError) {
	s.mu.Lock()
	if tr := s.tracks[key]; tr != nil {
		tr.broken = true
		tr.pending = make(map[uint64]*streamPendingPacket)
		tr.pendingBytes = 0
		tr.queued = false
	}
	s.mu.Unlock()
	s.m.c.reportError(err)
	status := StreamStatusNotFound
	if strings.Contains(err.Message, "truncated") {
		status = StreamStatusTruncated
	} else if strings.Contains(err.Message, "closed") {
		status = StreamStatusClosed
	}
	s.notifyLifecycle(key, status)
}

// 生命周期事件不携带业务正文，截断通知不能被误认为完整恢复成功。
func (s *streamSequencer) notifyLifecycle(key streamRecvKey, status string) {
	if handler := s.m.c.streamHandlerFn(); handler != nil && s.m.ctx.Err() == nil {
		func() {
			defer func() {
				if recover() != nil {
					s.m.c.reportError(newError(CodeInternal, "stream lifecycle observer panicked"))
				}
			}()
			_ = handler(s.m.ctx, StreamEvent{Type: "lifecycle", Status: status, GroupID: key.groupID, SenderUserID: key.senderUserID, Stream: StreamMeta{ID: key.streamID}})
		}()
	}
}

// catchup queues a history fetch for every live stream after a (re)connect of
// this Client. The in-memory cursor is kept across reconnects, so a fetch from
// nextExpected-1 closes the gap even when no further Push arrives.
func (s *streamSequencer) catchup(gen *activeConn) {
	s.start()
	c := s.m.c
	if c.cfg.StreamMode == "" || !gen.streamOK.Load() || s.m.isClosed() {
		return
	}
	s.mu.Lock()
	for key, tr := range s.tracks {
		if tr.broken || len(tr.seen) == 0 {
			continue
		}
		if tr.endSeq != 0 && tr.nextExpected > tr.endSeq {
			continue // 该流已完整结束，无需补齐
		}
		if c.demand != nil {
			if !c.demand.isActive(key.groupID) {
				continue
			}
			if mg := c.demand.memberGeneration(key.groupID); mg != 0 && mg != tr.memberGeneration {
				continue // 成员代际已变化，旧流状态不再适用
			}
		}
		tr.silenceProbeCount = 0
		tr.lastProbeAtMs = 0
		s.scheduleLocked(key)
	}
	s.mu.Unlock()
}

// scheduleLocked queues one replay job per track; the caller holds s.mu.
func (s *streamSequencer) scheduleLocked(key streamRecvKey) {
	tr := s.tracks[key]
	if tr == nil || tr.queued || tr.broken {
		return
	}
	if len(s.queue) >= 128 {
		return
	}
	tr.queued = true
	s.queue = append(s.queue, key)
	wakeChan(s.wake)
}

// touchLocked returns the track of one stream, adopting per-group LRU bounds.
func (s *streamSequencer) touchLocked(key streamRecvKey, nowMs int64) *streamRecvTrack {
	tr := s.tracks[key]
	if tr != nil {
		tr.lastAtMs = nowMs
		order := s.lru[key.groupID]
		for i, k := range order {
			if k == key {
				order = append(order[:i], order[i+1:]...)
				break
			}
		}
		s.lru[key.groupID] = append(order, key)
		return tr
	}
	order := s.lru[key.groupID]
	// 整个Client的跟踪与排队上限，不只是每群上限。优先淘汰已结束流。
	if len(s.tracks) >= 128 {
		var oldest streamRecvKey
		var candidate *streamRecvTrack
		for k, v := range s.tracks {
			if candidate == nil || ((v.broken || v.endSeq > 0 && v.nextExpected > v.endSeq) && !(candidate.broken || candidate.endSeq > 0 && candidate.nextExpected > candidate.endSeq)) || ((v.broken || v.endSeq > 0 && v.nextExpected > v.endSeq) == (candidate.broken || candidate.endSeq > 0 && candidate.nextExpected > candidate.endSeq) && v.lastAtMs < candidate.lastAtMs) {
				oldest = k
				candidate = v
			}
		}
		delete(s.tracks, oldest)
		filtered := s.lru[oldest.groupID][:0]
		for _, k := range s.lru[oldest.groupID] {
			if k != oldest {
				filtered = append(filtered, k)
			}
		}
		s.lru[oldest.groupID] = filtered
		queue := s.queue[:0]
		for _, k := range s.queue {
			if k != oldest {
				queue = append(queue, k)
			}
		}
		s.queue = queue
		order = s.lru[key.groupID]
	}
	if len(order) >= maxTransientStreamTracks {
		oldest := order[0]
		order = order[1:]
		delete(s.tracks, oldest)
		queue := s.queue[:0]
		for _, k := range s.queue {
			if k != oldest {
				queue = append(queue, k)
			}
		}
		s.queue = queue
	}
	s.lru[key.groupID] = append(order, key)
	tr = &streamRecvTrack{
		lastAtMs:     nowMs,
		nextExpected: 1,
		seen:         make(map[uint64]streamPacketMark),
		pending:      make(map[uint64]*streamPendingPacket),
	}
	s.tracks[key] = tr
	return tr
}

func resetTrack(tr *streamRecvTrack) {
	tr.seen = make(map[uint64]streamPacketMark)
	tr.order = nil
	tr.pending = make(map[uint64]*streamPendingPacket)
	tr.pendingBytes = 0
	tr.nextExpected = 1
	tr.endSeq = 0
	tr.broken = false
	tr.overflowed = false
	tr.silenceProbeCount = 0
	tr.lastProbeAtMs = 0
}

// phasesCompatible reports whether two packet phases can describe the same
// seq. A missing phase (replay records without nested stream metadata) is a
// wildcard and never by itself turns a repeat into a conflict.
func phasesCompatible(a, b string) bool {
	return a == b
}

func transientForStream(key streamRecvKey, messageID, clientMessageID, phase string, seq uint64, seqString string, issuedAtMs int64, data json.RawMessage) TransientMessage {
	if seqString == "" {
		seqString = strconv.FormatUint(seq, 10)
	}
	return TransientMessage{
		GroupID:         key.groupID,
		MessageID:       messageID,
		ClientMessageID: clientMessageID,
		SenderUserID:    key.senderUserID,
		Data:            data,
		Stream: &StreamMeta{
			ID:         key.streamID,
			Phase:      phase,
			Seq:        seq,
			SeqString:  seqString,
			IssuedAtMs: issuedAtMs,
		},
	}
}

func streamConflictError(key streamRecvKey, seq uint64, format string, args ...any) *AGMessageError {
	e := newError(CodeMessageConflict, "stream %s seq %d "+format, append([]any{key.streamID, seq}, args...)...)
	e.GroupID = key.groupID
	return e
}

func streamLifecycleError(code ErrorCode, key streamRecvKey, format string, args ...any) *AGMessageError {
	e := newError(code, "stream %s (group %s, sender %s): "+format, append([]any{key.streamID, key.groupID, key.senderUserID}, args...)...)
	e.GroupID = key.groupID
	return e
}

func streamOverflowError(key streamRecvKey) *AGMessageError {
	e := newError(CodeOverloaded,
		"stream %s (group %s) buffered %d out-of-order packets; further out-of-order packets are dropped until the gap is healed by replay",
		key.streamID, key.groupID, maxStreamPendingPackets)
	e.GroupID = key.groupID
	return e
}

// streamHistoryOnGen fetches one history page over a specific connection
// generation. It fences on gen (not the client's current connection) so a
// stale replay can never read history on behalf of a newer link, and it is
// only ever called from replay workers -- never from the read loop.
func (c *Client) streamHistoryOnGen(gen *activeConn, key streamRecvKey, afterSeq uint64, maxRecords int) (*StreamHistoryPage, error) {
	body, err := json.Marshal(map[string]any{
		"groupId":      key.groupID,
		"senderUserId": key.senderUserID,
		"streamId":     key.streamID,
		"afterSeq":     strconv.FormatUint(afterSeq, 10),
		"maxRecords":   maxRecords,
	})
	if err != nil {
		return nil, newError(CodeInvalidArgument, "stream_history request cannot be encoded")
	}
	canonical, cerr := jcs.Canonicalize(body)
	if cerr != nil {
		return nil, newError(CodeInvalidArgument, "stream_history request cannot be canonicalized")
	}
	frameID := c.cfg.IDs.NewID()
	raw, encErr := encodeCall(frameID, OpStreamHistory, canonical, nil)
	if encErr != nil {
		return nil, encErr
	}
	reply, xerr := c.exchange(gen.ctx, gen, frameID, "call", raw)
	if xerr != nil {
		return nil, xerr
	}
	if reply.Type != frameCallResult {
		return nil, newError(CodeInvalidArgument, "unexpected reply type %s", reply.Type)
	}
	repOp, oerr := reply.text("operation")
	if oerr != nil {
		return nil, oerr
	}
	if repOp != OpStreamHistory {
		return nil, newError(CodeConflict, "call_result operation mismatch")
	}
	var wire streamHistoryWire
	if derr := json.Unmarshal(reply.rawField("result"), &wire); derr != nil {
		return nil, newError(CodeInvalidArgument, "call_result could not be decoded")
	}
	info, derr := streamInfoFromWire(wire.GroupID, wire.SenderUserID, wire.StreamID, wire.Status, wire.MinSeq, wire.MaxSeq, wire.UpdatedAtMs, wire.ExpiresAtMs)
	if derr != nil {
		return nil, derr
	}
	if info.GroupID == "" {
		info.GroupID = key.groupID
	}
	if info.SenderUserID == "" {
		info.SenderUserID = key.senderUserID
	}
	if info.StreamID == "" {
		info.StreamID = key.streamID
	}
	page := &StreamHistoryPage{StreamInfo: info, More: wire.More}
	page.NextAfterSeq, _ = decodeSeqValue(wire.NextAfterSeq)
	for i := range wire.Records {
		rec, rerr := streamRecordFromWire(&wire.Records[i])
		if rerr != nil {
			return nil, rerr
		}
		page.Records = append(page.Records, rec)
	}
	if err := validateStreamPage(page, key.groupID, key.senderUserID, key.streamID, afterSeq); err != nil {
		return nil, err
	}
	return page, nil
}
