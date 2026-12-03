package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
	"github.com/google/uuid"
)

const durableBatchMode = "ordered_v1"
const durableBatchOperation = "durable_batch_publish_v1"

var batchIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)
var batchGroupPattern = regexp.MustCompile(`^agv_[0-9a-f]{64}$`)

// DurableBatchConfig 仅机器durable使用；Config.DurableBatch=nil时机器消息端默认开启。
// 非nil配置中的Enabled=false显式关闭，原publish API和其他消息类型不变。
type DurableBatchConfig struct {
	// Diagnostics为nil时不采集；只诊断新合批，不改变发送/回执/恢复机制。
	Diagnostics        func(DurableBatchDiagnostic) `json:"-" yaml:"-"`
	Enabled            bool
	MaxItems, MaxBytes int
	MaxDelay           time.Duration
}

func (v DurableBatchConfig) effective() (DurableBatchConfig, error) {
	if v.MaxItems == 0 {
		v.MaxItems = 32
	}
	if v.MaxBytes == 0 {
		v.MaxBytes = 192 * 1024
	}
	if v.MaxItems < 1 || v.MaxItems > 32 || v.MaxBytes < 34*1024 || v.MaxBytes > 192*1024 || v.MaxDelay < 0 || v.MaxDelay > 5*time.Millisecond {
		return v, fmt.Errorf("invalid durable batch limits")
	}
	return v, nil
}

type durableBatchSender struct {
	diagnostic  *batchDiagnosticSink
	client      *Client
	store       AtomicDurableBatchStore
	cfg         DurableBatchConfig
	owner, user string
	epoch       atomic.Uint64
	// 仅用于自适应攒批，不是发送顺序或持久化事实；串行调用无需固定等待窗口。
	publishers      atomic.Int64
	mu              sync.Mutex
	ctx             context.Context
	cancel          context.CancelFunc
	started         bool
	wake            chan struct{}
	jobs            chan string
	intake          chan batchEnqueueJob
	done            chan struct{}
	busy            map[string]bool
	paused          map[string]bool
	waiters         map[string]map[chan batchPublishResult]bool
	waiterEnvelopes map[string]OutboundEnvelope
	// 仅调度协程访问；轮转起点避免持续活跃的前几个群饿死其余队列。
	rotation int
}
type batchPublishResult struct {
	receipt PublishReceipt
	err     error
}

type batchEnqueueResult struct {
	env OutboundEnvelope
	err error
}
type batchEnqueueJob struct {
	env   OutboundEnvelope
	reply chan batchEnqueueResult
}

func newDurableBatchSender(c *Client, store AtomicDurableBatchStore, cfg DurableBatchConfig) *durableBatchSender {
	return &durableBatchSender{diagnostic: newBatchDiagnosticSink(cfg.Diagnostics), client: c, store: store, cfg: cfg, owner: uuid.NewString(), wake: make(chan struct{}, 1), jobs: make(chan string, 4), intake: make(chan batchEnqueueJob, 128), done: make(chan struct{}), busy: map[string]bool{}, paused: map[string]bool{}, waiters: map[string]map[chan batchPublishResult]bool{}, waiterEnvelopes: map[string]OutboundEnvelope{}}
}
func (b *durableBatchSender) now() int64 { return b.client.cfg.Clock.Now().UnixMilli() }
func (b *durableBatchSender) notify() {
	select {
	case b.wake <- struct{}{}:
	default:
	}
}

func (b *durableBatchSender) activate(ctx context.Context, user string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.user != "" && b.user != user {
		return newError(CodeUnauthorized, "durable batch identity changed")
	}
	if b.user == "" {
		b.user = user
	}
	if err := b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error { return b.lease(tx, b.now(), true) }); err != nil {
		return err
	}
	b.paused = map[string]bool{}
	if !b.started {
		b.ctx, b.cancel = context.WithCancel(ctx)
		b.started = true
		if b.diagnostic != nil {
			go b.diagnostic.run(b.ctx)
		}
		go b.run()
	}
	b.notify()
	return nil
}

func (b *durableBatchSender) publish(ctx context.Context, group, conversation, id string, data json.RawMessage) (receipt PublishReceipt, returnErr error) {
	var started time.Time
	if b.diagnostic != nil {
		started = time.Now()
	}
	b.publishers.Add(1)
	defer b.publishers.Add(-1)
	if err := validatePublishArgs(group, conversation, id); err != nil {
		return PublishReceipt{}, err
	}
	if group == "" {
		group = GroupIDPrefix + conversation[len(ConversationIDPrefix):]
	}
	expected := ConversationIDPrefix + group[len(GroupIDPrefix):]
	if conversation != "" && conversation != expected {
		return PublishReceipt{}, newError(CodeInvalidArgument, "group and conversation mismatch")
	}
	conversation = expected
	canonical, hash, e := canonicalBatchBusinessData(data)
	if e != nil {
		return PublishReceipt{}, e
	}
	if id == "" {
		id = b.client.cfg.IDs.NewID()
	}
	if !batchIDPattern.MatchString(id) || !batchGroupPattern.MatchString(group) {
		return PublishReceipt{}, newError(CodeInvalidArgument, "invalid ordered batch identity")
	}
	var queuedAt time.Time
	var preparedAt time.Time
	var enqueueUs int64
	if b.diagnostic != nil {
		preparedAt = time.Now()
		defer func() {
			result := "error"
			if returnErr == nil {
				result = "accepted"
			}
			e := DurableBatchDiagnostic{Stage: "publish", GroupID: group, ClientMessageID: id, Result: result, StartedAtMs: started.UnixMilli(), CompletedAtMs: time.Now().UnixMilli(), PrepareUs: preparedAt.Sub(started).Microseconds(), EnqueueUs: enqueueUs, TotalUs: time.Since(started).Microseconds()}
			if !queuedAt.IsZero() {
				e.AcceptedWaitUs = time.Since(queuedAt).Microseconds()
			}
			b.diagnostic.emit(e)
		}()
	}
	b.mu.Lock()
	ready := b.started
	root := b.ctx
	b.mu.Unlock()
	if !ready || root.Err() != nil {
		return PublishReceipt{}, newError(CodeOverloaded, "durable batch sender is not authenticated")
	}
	ch := make(chan batchPublishResult, 1)
	b.mu.Lock()
	if b.waiters[id] == nil {
		b.waiters[id] = map[chan batchPublishResult]bool{}
	}
	b.waiters[id][ch] = true
	b.waiterEnvelopes[id] = OutboundEnvelope{ClientMessageID: id, GroupID: group, ConversationID: conversation, DeliveryClass: DeliveryClassDurable, DataHash: hash}
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.waiters[id], ch)
		if len(b.waiters[id]) == 0 {
			delete(b.waiters, id)
			delete(b.waiterEnvelopes, id)
		}
		b.mu.Unlock()
	}()
	job := batchEnqueueJob{env: OutboundEnvelope{ClientMessageID: id, GroupID: group, ConversationID: conversation, DeliveryClass: DeliveryClassDurable, Data: canonical, DataHash: hash, CreatedAtMs: b.now()}, reply: make(chan batchEnqueueResult, 1)}
	if err := ctx.Err(); err != nil {
		return PublishReceipt{}, err
	}
	select {
	case b.intake <- job:
	default:
		return PublishReceipt{}, newError(CodeOverloaded, "durable batch intake capacity exhausted")
	}
	var queued batchEnqueueResult
	// 进入本地事务后先确定提交结果；不会为每条取消创建后台协程。
	select {
	case queued = <-job.reply:
	case <-root.Done():
		return PublishReceipt{}, clientClosedError()
	}
	env, err := queued.env, queued.err
	if b.diagnostic != nil {
		queuedAt = time.Now()
		enqueueUs = queuedAt.Sub(preparedAt).Microseconds()
	}
	if err != nil {
		return PublishReceipt{}, err
	}
	if env.Accepted || env.Persisted {
		return receiptFromEnvelope(env), nil
	}
	if ctx.Err() != nil {
		cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
		removed, _ := b.cancelUnsealed(cleanup, group, id)
		cancel()
		if removed {
			return PublishReceipt{}, ctx.Err()
		}
		return PublishReceipt{}, batchUnknown(env, "caller stopped waiting; batch retained")
	}
	b.mu.Lock()
	paused := b.paused[group]
	b.mu.Unlock()
	if paused {
		return PublishReceipt{}, batchUnknown(env, "earlier batch recovery paused; queue retained")
	}
	b.notify()
	select {
	case result := <-ch:
		return result.receipt, result.err
	case <-ctx.Done():
		cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
		removed, _ := b.cancelUnsealed(cleanup, group, id)
		cancel()
		if removed {
			return PublishReceipt{}, ctx.Err()
		}
		return PublishReceipt{}, batchUnknown(env, "caller stopped waiting; batch recovery retained")
	case <-root.Done():
		return PublishReceipt{}, batchUnknown(env, "sender closed; batch retained")
	}
}

func finishBatchRequest(r *batchRequest) error {
	_, err := canonicalBatchRequest(r, false)
	return err
}

func parseBatchReceipt(raw []byte, request batchRequest) (batchReceipt, error) {
	if len(raw) > 192*1024 {
		return batchReceipt{}, newError(CodePersistenceUnknown, "oversize batch receipt")
	}
	canonical, err := jcs.Canonicalize(raw)
	if err != nil {
		return batchReceipt{}, err
	}
	var r batchReceipt
	decoder := json.NewDecoder(bytes.NewReader(canonical))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&r); err != nil {
		return r, err
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(canonical, &fields) != nil || len(fields) != 6 {
		return r, newError(CodePersistenceUnknown, "invalid batch receipt fields")
	}
	for _, key := range []string{"version", "batchId", "groupId", "batchHash", "state", "items"} {
		if fields[key] == nil || string(fields[key]) == "null" {
			return r, newError(CodePersistenceUnknown, "invalid batch receipt field")
		}
	}
	if r.Version != 1 || r.BatchID != request.BatchID || r.GroupID != request.GroupID || r.BatchHash != request.BatchHash || r.State != "accepted" || len(r.Items) != len(request.Items) {
		return r, newError(CodePersistenceUnknown, "incomplete batch receipt")
	}
	var items []map[string]json.RawMessage
	_ = json.Unmarshal(fields["items"], &items)
	seen := map[string]bool{}
	for i, item := range r.Items {
		if len(items[i]) != 2 || items[i]["clientMessageId"] == nil || items[i]["serverMessageId"] == nil || item.ClientMessageID != request.Items[i].ClientMessageID || !batchIDPattern.MatchString(item.ServerMessageID) || seen[item.ServerMessageID] {
			return r, newError(CodePersistenceUnknown, "invalid batch member receipt")
		}
		seen[item.ServerMessageID] = true
	}
	return r, nil
}

func (b *durableBatchSender) run() {
	var workers sync.WaitGroup
	workers.Add(1)
	go func() { defer workers.Done(); b.runIntake() }()
	for range 4 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for {
				select {
				case <-b.ctx.Done():
					return
				case group := <-b.jobs:
					b.sendGroup(group)
				}
			}
		}()
	}
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	// 枚举不再写租约；空闲存活只由固定低频ticker续租，不逐次唤醒刷盘。
	leaseTicker := time.NewTicker(time.Duration(batchLeaseMillis/3) * time.Millisecond)
	defer leaseTicker.Stop()
	defer func() { workers.Wait(); close(b.done) }()
	for {
		select {
		case <-b.ctx.Done():
			return
		case <-leaseTicker.C:
			if err := b.store.UpdateDurableBatch(b.ctx, func(tx DurableBatchTx) error { return b.lease(tx, b.now(), false) }); err != nil {
				b.client.reportError(err)
				if e, ok := err.(*AGMessageError); ok && (e.Code == CodeUnauthorized || e.Code == CodeOverloaded) {
					b.cancel()
					return
				}
			}
			continue
		case <-ticker.C:
		case <-b.wake:
		}
		groups, err := b.groups(b.ctx)
		if err != nil {
			b.client.reportError(err)
			if e, ok := err.(*AGMessageError); ok && (e.Code == CodeUnauthorized || e.Code == CodeOverloaded) {
				b.cancel()
				return
			}
			continue
		}
		for i := range groups {
			group := groups[(b.rotation+i)%len(groups)]
			b.mu.Lock()
			if !b.busy[group] && !b.paused[group] {
				select {
				case b.jobs <- group:
					b.busy[group] = true
				default:
				}
			}
			b.mu.Unlock()
		}
		if len(groups) > 0 {
			b.rotation = (b.rotation + 1) % len(groups)
		}
	}
}

func (b *durableBatchSender) sendGroup(group string) {
	var sealedAt time.Time
	if b.diagnostic != nil {
		sealedAt = time.Now()
	}
	defer func() { b.mu.Lock(); delete(b.busy, group); b.mu.Unlock(); b.notify() }()
	batch, err := b.seal(b.ctx, group)
	if err != nil {
		b.fail(group, nil, err)
		return
	}
	if len(batch.Request.Items) == 0 {
		return
	}
	var sealUs, wireUs int64
	var encodingAt time.Time
	if b.diagnostic != nil {
		encodingAt = time.Now()
		sealUs = encodingAt.Sub(sealedAt).Microseconds()
	}
	wire, err := canonicalBatchRequest(&batch.Request, true)
	if b.diagnostic != nil {
		wireUs = time.Since(encodingAt).Microseconds()
	}
	if err != nil {
		b.fail(group, &batch, err)
		return
	}
	var receipt batchReceipt
	for attempt := 0; attempt < 5; attempt++ {
		if b.ctx.Err() != nil {
			return
		}
		gen, gerr := b.client.currentConn()
		if gerr == nil && gen.batchOK.Load() {
			ctx, cancel := context.WithTimeout(b.ctx, b.client.cfg.AcceptTimeout)
			var trace *batchAttemptTrace
			if b.diagnostic != nil {
				trace = &batchAttemptTrace{start: time.Now(), event: DurableBatchDiagnostic{Stage: "attempt", GroupID: group, BatchID: batch.Request.BatchID, Attempt: attempt + 1, Items: len(batch.Request.Items), Bytes: len(wire), SealUs: sealUs, WireEncodeUs: wireUs, Result: "error"}}
				trace.event.StartedAtMs = trace.start.UnixMilli()
				// seal与wire只准备一次，重试事件不重复累计这两项。
				if attempt > 0 {
					trace.event.SealUs, trace.event.WireEncodeUs = 0, 0
				}
				for _, item := range batch.Request.Items {
					trace.event.ClientMessageIDs = append(trace.event.ClientMessageIDs, item.ClientMessageID)
				}
				ctx = context.WithValue(ctx, batchAttemptContextKey{}, trace)
			}
			var raw json.RawMessage
			raw, err = b.client.callDurableBatch(ctx, wire)
			cancel()
			if err == nil {
				begin := time.Now()
				receipt, err = parseBatchReceipt(raw, batch.Request)
				if trace != nil {
					trace.event.ReceiptValidateUs = time.Since(begin).Microseconds()
				}
			}
			if err == nil {
				begin := time.Now()
				settleCtx := b.ctx
				if trace != nil {
					settleCtx = context.WithValue(settleCtx, batchAttemptContextKey{}, trace)
				}
				err = b.settle(settleCtx, batch, receipt)
				if trace != nil {
					trace.event.SettleUs = time.Since(begin).Microseconds()
				}
			}
			if trace != nil {
				if err == nil {
					trace.event.Result = "accepted"
				}
				b.diagnostic.emit(trace.snapshot())
			}
			if err == nil {
				for i, item := range batch.Request.Items {
					b.complete(item.ClientMessageID, batchPublishResult{receipt: PublishReceipt{GroupID: group, ConversationID: ConversationIDPrefix + group[len(GroupIDPrefix):], ClientMessageID: item.ClientMessageID, ServerMessageID: receipt.Items[i].ServerMessageID, DeliveryClass: DeliveryClassDurable, State: PublishStateAccepted}})
				}
				return
			}
		} else {
			err = newError(CodePersistenceUnknown, "batch link unavailable")
		}
		if definiteBatchRejection(err) {
			// 与Node一致：当前尝试明确被拒绝就暂停，但不能证明更早unknown未提交，
			// 因此仍保留原批次和后续队列，绝不自动拆批重组或放行。
			b.fail(group, &batch, err)
			return
		}
		timer := time.NewTimer(time.Duration(100*(1<<attempt)) * time.Millisecond)
		select {
		case <-timer.C:
		case <-b.ctx.Done():
			timer.Stop()
			return
		}
	}
	b.fail(group, &batch, err)
}

func definiteBatchRejection(err error) bool {
	e, ok := err.(*AGMessageError)
	if !ok {
		return false
	}
	switch e.Code {
	case CodeInvalidArgument, CodeDataTooLarge, CodeMessageConflict, CodeStaleMemberRevision,
		CodeNotFound, CodeConflict, CodeUnsupportedVersion, CodeUnauthorized,
		CodeNotVirtualGroupMember, CodeVirtualGroupClosed:
		return true
	}
	return false
}

func (b *durableBatchSender) complete(id string, result batchPublishResult) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for ch := range b.waiters[id] {
		select {
		case ch <- result:
		default:
		}
	}
}
func (b *durableBatchSender) fail(group string, batch *storedBatch, err error) {
	b.mu.Lock()
	b.paused[group] = true
	var waiters []OutboundEnvelope
	for _, env := range b.waiterEnvelopes {
		if env.GroupID == group {
			waiters = append(waiters, env)
		}
	}
	b.mu.Unlock()
	b.client.reportError(err)
	for _, env := range waiters {
		b.complete(env.ClientMessageID, batchPublishResult{err: batchUnknown(env, "batch recovery paused; original data retained").WithCause(err)})
	}
}

// 批量未知结果只返回已有持久队列的句柄，不通过旧SaveOutbound覆盖新代际的确认状态。
func batchUnknown(env OutboundEnvelope, reason string) *AGMessageError {
	e := newError(CodePersistenceUnknown, "%s", reason)
	// 原批次仍保留；只修正公开错误标识，不改变合批重试预算或顺序。
	e.Retryable = true
	e.ClientMessageID = env.ClientMessageID
	e.GroupID = env.GroupID
	e.ConversationID = env.ConversationID
	e.Retry = &PublishRetry{ClientMessageID: env.ClientMessageID, GroupID: env.GroupID, ConversationID: env.ConversationID, DeliveryClass: env.DeliveryClass, DataHash: env.DataHash}
	return e
}
func (b *durableBatchSender) close() {
	b.mu.Lock()
	cancel := b.cancel
	started := b.started
	b.mu.Unlock()
	if !started {
		return
	}
	cancel()
	select {
	case <-b.done:
	case <-time.After(5 * time.Second):
		return
	}
	ctx, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	_ = b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		rows, e := batchRows(tx, "lease")
		if e != nil {
			return e
		}
		var l batchLease
		if e = batchRead(rows, "lease", &l); e != nil {
			return e
		}
		if l.Owner == b.owner && l.Generation == b.epoch.Load() {
			l.Owner = ""
			l.UntilMs = 0
			return batchWrite(tx, batchValue("lease", l))
		}
		return nil
	})
}
