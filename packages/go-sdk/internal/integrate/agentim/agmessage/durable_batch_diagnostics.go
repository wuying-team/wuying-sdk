package agmessage

import (
	"context"
	"sync"
	"sync/atomic"
	"time"
)

// DurableBatchDiagnostic仅描述机器合批的传输阶段，不含data、hash、Token或错误正文。
// Us字段来自进程单调时钟；AtMs只用于检索，不可直接相减当作跨机器网络延迟。
type DurableBatchDiagnostic struct {
	// SettleBodyUs包含NextFreezeUs；WaitCommit是Store调用减事务回调，含锁等待和提交，不能重复相加。
	SettleBodyUs, SettleWaitCommitUs, NextFreezeUs int64
	// 只出现在attempt事件，最多32个已验证ID，用于和逐条publish事件关联。
	ClientMessageIDs                                                                            []string
	Stage, BatchID, FrameID, GroupID, ClientMessageID, Result                                   string
	Attempt, Items, Bytes                                                                       int
	StartedAtMs, WriteStartedAtMs, WriteDoneAtMs, ReplyReceivedAtMs, CompletedAtMs              int64
	PrepareUs, EnqueueUs, AcceptedWaitUs, SealUs, WireEncodeUs, FrameEncodeUs                   int64
	WriterWaitUs, WriteUs, ReplyDecodeUs, ReplyDispatchUs, ReceiptValidateUs, SettleUs, TotalUs int64
	// SocketRoundTripUs为Transport Write开始到回执Read返回，包含服务端处理；不是纯网络RTT。
	SocketRoundTripUs    int64
	ReplyBeforeWriteDone bool
	DroppedEvents        uint64
}

// 每个启用诊断的发送器固定一个有界队列/协程；日志阻塞、panic和队列满不反压发送。
// 回调必须最终返回；Close不等待诊断回调，不为每条日志创建协程。
type batchDiagnosticSink struct {
	queue   chan DurableBatchDiagnostic
	write   func(DurableBatchDiagnostic)
	dropped atomic.Uint64
}

func newBatchDiagnosticSink(write func(DurableBatchDiagnostic)) *batchDiagnosticSink {
	if write == nil {
		return nil
	}
	return &batchDiagnosticSink{queue: make(chan DurableBatchDiagnostic, 128), write: write}
}
func (s *batchDiagnosticSink) emit(e DurableBatchDiagnostic) {
	if s == nil {
		return
	}
	e.DroppedEvents = s.dropped.Load()
	select {
	case s.queue <- e:
	default:
		s.dropped.Add(1)
	}
}
func (s *batchDiagnosticSink) run(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case e := <-s.queue:
			// 即使最后一次emit因队列满被丢，已排队事件仍能带出最新丢弃计数。
			e.DroppedEvents = s.dropped.Load()
			func() { defer func() { _ = recover() }(); s.write(e) }()
		}
	}
}

type batchAttemptContextKey struct{}

// 收包可能早于Write返回，用锁保护观测值；诊断不参与pending/重试/队列状态。
type batchAttemptTrace struct {
	mu                                                         sync.Mutex
	event                                                      DurableBatchDiagnostic
	start, writeStart, writeDone, received, decoded, delivered time.Time
}

func batchAttempt(ctx context.Context) *batchAttemptTrace {
	t, _ := ctx.Value(batchAttemptContextKey{}).(*batchAttemptTrace)
	return t
}
func (t *batchAttemptTrace) snapshot() DurableBatchDiagnostic {
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.event
	if e.SettleUs > 0 {
		e.SettleWaitCommitUs = e.SettleUs - e.SettleBodyUs
	}
	e.CompletedAtMs, e.TotalUs = time.Now().UnixMilli(), time.Since(t.start).Microseconds()
	if !t.writeStart.IsZero() {
		e.WriteStartedAtMs = t.writeStart.UnixMilli()
	}
	if !t.writeDone.IsZero() {
		e.WriteDoneAtMs = t.writeDone.UnixMilli()
		e.WriteUs = t.writeDone.Sub(t.writeStart).Microseconds()
	}
	if !t.received.IsZero() {
		e.ReplyReceivedAtMs = t.received.UnixMilli()
		if !t.writeStart.IsZero() {
			e.SocketRoundTripUs = t.received.Sub(t.writeStart).Microseconds()
		}
		e.ReplyBeforeWriteDone = !t.writeDone.IsZero() && t.received.Before(t.writeDone)
		e.ReplyDecodeUs = t.decoded.Sub(t.received).Microseconds()
		if !t.delivered.IsZero() {
			e.ReplyDispatchUs = t.delivered.Sub(t.decoded).Microseconds()
		}
	}
	return e
}

// 在真正Read返回和解码结束处取时间，再按既有frameId找本次合批等待者。
func (c *Client) observeBatchReply(f *frame, received, decoded time.Time) {
	if received.IsZero() || (f.Type != frameCallResult && f.Type != frameError) {
		return
	}
	id, err := f.text("frameId")
	if err != nil {
		return
	}
	c.mu.Lock()
	ex := c.pending[id]
	c.mu.Unlock()
	if ex != nil && ex.batchTrace != nil {
		t := ex.batchTrace
		t.mu.Lock()
		t.received, t.decoded = received, decoded
		t.mu.Unlock()
	}
}
