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
		v.MaxBytes = DurableBatchLegacyMaxBytes
	}
	if v.MaxItems < 1 || v.MaxItems > 32 || v.MaxBytes < 34*1024 || v.MaxBytes > DurableBatchMaxBytes || v.MaxDelay < 0 || v.MaxDelay > 5*time.Millisecond {
		return v, fmt.Errorf("invalid durable batch limits")
	}
	return v, nil
}

type durableBatchSender struct {
	diagnostic       *batchDiagnosticSink
	client           *Client
	store            AtomicDurableBatchStore
	cfg              DurableBatchConfig
	explicitMaxBytes bool
	owner, user      string
	epoch            atomic.Uint64
	// 仅用于自适应攒批，不是发送顺序或持久化事实；串行调用无需固定等待窗口。
	publishers atomic.Int64
	mu         sync.Mutex
	ctx        context.Context
	cancel     context.CancelFunc
	started    bool
	wake       chan struct{}
	jobs       chan string
	intake     chan batchEnqueueJob
	done       chan struct{}
	busy       map[string]bool
	paused     map[string]bool
	// 取消事务内只查询等待者，不获取调度锁，避免与持有调度锁的租约续签互等。
	waiterMu        sync.Mutex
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
	envs []OutboundEnvelope
	// 已有待发记录由原调用或重启恢复负责，本次只附加等待者。
	reused map[string]bool
	err    error
}
type batchEnqueueJob struct {
	envs     []OutboundEnvelope
	explicit bool
	reply    chan batchEnqueueResult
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

func (b *durableBatchSender) registerWaiters(envs []OutboundEnvelope, replies []chan batchPublishResult) error {
	b.waiterMu.Lock()
	defer b.waiterMu.Unlock()
	// 先校验整个切片，防止中途冲突留下部分注册或覆盖其他群的重试凭据。
	for _, env := range envs {
		if current, ok := b.waiterEnvelopes[env.ClientMessageID]; ok {
			if err := outboundConflict(current, env.GroupID, env.ConversationID, env.DeliveryClass, env.DataHash, nil); err != nil {
				return err
			}
		}
	}
	for index, env := range envs {
		id := env.ClientMessageID
		if b.waiters[id] == nil {
			b.waiters[id] = make(map[chan batchPublishResult]bool)
			env.Data = nil
			b.waiterEnvelopes[id] = env
		}
		b.waiters[id][replies[index]] = true
	}
	return nil
}

func (b *durableBatchSender) unregisterWaiters(envs []OutboundEnvelope, replies []chan batchPublishResult) {
	b.waiterMu.Lock()
	defer b.waiterMu.Unlock()
	for index, env := range envs {
		id := env.ClientMessageID
		delete(b.waiters[id], replies[index])
		if len(b.waiters[id]) == 0 {
			delete(b.waiters, id)
			delete(b.waiterEnvelopes, id)
		}
	}
}

// 关闭和入队提交可能同时完成。优先使用已到的事务结果，未收到结果时不能断言未提交。
func (job batchEnqueueJob) awaitCommit(root context.Context) (batchEnqueueResult, bool) {
	select {
	case result := <-job.reply:
		return result, true
	case <-root.Done():
		select {
		case result := <-job.reply:
			return result, true
		default:
			return batchEnqueueResult{}, false
		}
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

func (b *durableBatchSender) effectiveSealMaxBytes() int {
	limit := b.cfg.MaxBytes
	if limit > DurableBatchLegacyMaxBytes {
		limit = DurableBatchLegacyMaxBytes
	}
	if b.client != nil {
		if gen, err := b.client.currentConn(); err == nil && gen.dataLimit256K.Load() {
			dataCap := int(gen.maxPublishDataBytes.Load())
			if dataCap > DefaultPublishDataBytes {
				if !b.explicitMaxBytes {
					return DurableBatchMaxBytes
				}
				candidate := b.cfg.MaxBytes
				if need := dataCap + 4096; need > candidate {
					candidate = need
				}
				if candidate > DurableBatchMaxBytes {
					candidate = DurableBatchMaxBytes
				}
				return candidate
			}
		}
	}
	return limit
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
	if b.client != nil {
		if limit := b.client.effectivePublishDataBytes(); len(canonical) > limit {
			return PublishReceipt{}, newError(CodeDataTooLarge, "data is %d bytes, exceeds negotiated limit %d", len(canonical), limit)
		}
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
	job := batchEnqueueJob{envs: []OutboundEnvelope{{ClientMessageID: id, GroupID: group, ConversationID: conversation, DeliveryClass: DeliveryClassDurable, Data: canonical, DataHash: hash, CreatedAtMs: b.now()}}, reply: make(chan batchEnqueueResult, 1)}
	if err := ctx.Err(); err != nil {
		return PublishReceipt{}, err
	}
	replies := []chan batchPublishResult{ch}
	if err := b.registerWaiters(job.envs, replies); err != nil {
		return PublishReceipt{}, err
	}
	defer b.unregisterWaiters(job.envs, replies)
	select {
	case b.intake <- job:
	default:
		return PublishReceipt{}, newError(CodeOverloaded, "durable batch intake capacity exhausted")
	}
	queued, known := job.awaitCommit(root)
	if !known {
		return PublishReceipt{}, batchUnknown(job.envs[0], "sender closed during durable enqueue")
	}
	err := queued.err
	if err != nil {
		return PublishReceipt{}, err
	}
	env := queued.envs[0]
	if b.diagnostic != nil {
		queuedAt = time.Now()
		enqueueUs = queuedAt.Sub(preparedAt).Microseconds()
	}
	if env.Accepted || env.Persisted {
		return receiptFromEnvelope(env), nil
	}
	if ctx.Err() != nil {
		return b.cancelPublish(env, queued.reused, ctx.Err())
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
		return b.cancelPublish(env, queued.reused, ctx.Err())
	case <-root.Done():
		return PublishReceipt{}, batchUnknown(env, "sender closed; batch retained")
	}
}

func (b *durableBatchSender) publishBatch(ctx context.Context, group, conversation string, items []DurablePublishItem) (BatchPublishResult, error) {
	if ctx == nil {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "context is required")
	}
	if len(items) == 0 || len(items) > MaxBatchPublishItems {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "durable batch items must be within [1,%d]", MaxBatchPublishItems)
	}
	if err := validatePublishArgs(group, conversation, ""); err != nil {
		return BatchPublishResult{}, err
	}
	if group == "" {
		group = GroupIDPrefix + conversation[len(ConversationIDPrefix):]
	}
	if !batchGroupPattern.MatchString(group) {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "invalid ordered batch identity")
	}
	expected := ConversationIDPrefix + group[len(GroupIDPrefix):]
	if conversation != "" && conversation != expected {
		return BatchPublishResult{}, newError(CodeInvalidArgument, "group and conversation mismatch")
	}
	conversation = expected

	var started time.Time
	var preparedAt time.Time
	var queuedAt time.Time
	var enqueueUs int64
	if b.diagnostic != nil {
		started = time.Now()
	}

	b.publishers.Add(1)
	defer b.publishers.Add(-1)

	limit := 0
	if b.client != nil {
		limit = b.client.effectivePublishDataBytes()
	}
	nowWall := b.now()
	envelopes := make([]OutboundEnvelope, len(items))
	seenIDs := make(map[string]struct{}, len(items))
	for i, item := range items {
		canonical, hash, e := canonicalBatchBusinessData(item.Data)
		if e != nil {
			return BatchPublishResult{}, e
		}
		if limit > 0 && len(canonical) > limit {
			return BatchPublishResult{}, newError(CodeDataTooLarge, "data is %d bytes, exceeds negotiated limit %d", len(canonical), limit)
		}
		id := item.ClientMessageID
		if id == "" {
			id = b.client.cfg.IDs.NewID()
		}
		if !batchIDPattern.MatchString(id) {
			return BatchPublishResult{}, newError(CodeInvalidArgument, "invalid ordered batch identity")
		}
		if _, dup := seenIDs[id]; dup {
			return BatchPublishResult{}, newError(CodeInvalidArgument, "duplicate clientMessageId %s in durable batch", id)
		}
		seenIDs[id] = struct{}{}
		envelopes[i] = OutboundEnvelope{
			ClientMessageID: id,
			GroupID:         group,
			ConversationID:  conversation,
			DeliveryClass:   DeliveryClassDurable,
			Data:            canonical,
			DataHash:        hash,
			CreatedAtMs:     nowWall,
		}
	}

	if b.diagnostic != nil {
		preparedAt = time.Now()
	}
	b.mu.Lock()
	ready := b.started
	root := b.ctx
	b.mu.Unlock()
	if b.client != nil && b.client.isClosed() {
		return BatchPublishResult{}, clientClosedError()
	}
	if b.client != nil {
		if gen, gerr := b.client.currentConn(); gerr == nil && !gen.batchOK.Load() {
			return BatchPublishResult{}, newError(CodeUnsupportedVersion, "the connection did not negotiate durableBatchMode=%s", durableBatchMode)
		}
	}
	if !ready || root == nil || root.Err() != nil {
		return BatchPublishResult{}, newError(CodeOverloaded, "durable batch sender is not authenticated")
	}
	if err := ctx.Err(); err != nil {
		return BatchPublishResult{}, err
	}

	out := make([]PublishItemResult, len(envelopes))
	chs := make([]chan batchPublishResult, len(envelopes))
	for i, env := range envelopes {
		out[i].ClientMessageID = env.ClientMessageID
		chs[i] = make(chan batchPublishResult, 1)
	}
	if err := b.registerWaiters(envelopes, chs); err != nil {
		return BatchPublishResult{}, err
	}
	defer b.unregisterWaiters(envelopes, chs)

	if b.diagnostic != nil {
		defer func() {
			completedAt := time.Now()
			totalUs := completedAt.Sub(started).Microseconds()
			prepareUs := preparedAt.Sub(started).Microseconds()
			var acceptedWaitUs int64
			if !queuedAt.IsZero() {
				acceptedWaitUs = completedAt.Sub(queuedAt).Microseconds()
			}
			for _, itemRes := range out {
				result := "error"
				if itemRes.Err == nil && (itemRes.Receipt.State == PublishStateAccepted || itemRes.Receipt.State == PublishStatePersisted) {
					result = "accepted"
				}
				b.diagnostic.emit(DurableBatchDiagnostic{
					Stage:           "publish",
					GroupID:         group,
					ClientMessageID: itemRes.ClientMessageID,
					Result:          result,
					StartedAtMs:     started.UnixMilli(),
					CompletedAtMs:   completedAt.UnixMilli(),
					PrepareUs:       prepareUs,
					EnqueueUs:       enqueueUs,
					AcceptedWaitUs:  acceptedWaitUs,
					TotalUs:         totalUs,
				})
			}
		}()
	}

	job := batchEnqueueJob{envs: envelopes, explicit: true, reply: make(chan batchEnqueueResult, 1)}
	select {
	case b.intake <- job:
	default:
		return BatchPublishResult{}, newError(CodeOverloaded, "durable batch intake capacity exhausted")
	}
	queued, known := job.awaitCommit(root)
	if !known {
		// 事务尚未返回时，按 ID 到达的回执可能属于重启恢复的旧信封。
		// 等存储确认群和正文身份后才能将其计入成功前缀。
		for index, env := range envelopes {
			out[index].Err = batchUnknown(env, "sender closed during durable enqueue")
		}
		return finalizeBatchPublishResult(out)
	}
	if b.diagnostic != nil {
		queuedAt = time.Now()
		enqueueUs = queuedAt.Sub(preparedAt).Microseconds()
	}
	if queued.err != nil {
		return BatchPublishResult{}, queued.err
	}

	resolved := make([]bool, len(queued.envs))
	remaining := 0
	for i, env := range queued.envs {
		if env.Accepted || env.Persisted {
			out[i].Receipt = receiptFromEnvelope(env)
			resolved[i] = true
		} else {
			remaining++
		}
	}
	if remaining == 0 {
		return finalizeBatchPublishResult(out)
	}

	drainArrived := func() {
		for j := range queued.envs {
			if resolved[j] {
				continue
			}
			select {
			case res := <-chs[j]:
				out[j].Receipt = res.receipt
				out[j].Err = res.err
				resolved[j] = true
			default:
			}
		}
	}
	fillCancelledOrUnknown := func(reason string, cancelErr error) {
		drainArrived()
		var cancelIDs []string
		for index, env := range queued.envs {
			if !resolved[index] {
				cancelIDs = append(cancelIDs, env.ClientMessageID)
			}
		}
		if len(cancelIDs) == 0 {
			return
		}
		cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
		cancelled, confirmed, _ := b.cancelUnsealedBatchSuffix(cleanup, group, cancelIDs, queued.reused)
		cancel()
		for j, env := range queued.envs {
			if resolved[j] {
				continue
			}
			if cenv, ok := confirmed[env.ClientMessageID]; ok {
				out[j].Receipt = receiptFromEnvelope(cenv)
				out[j].Err = nil
			} else if cancelled[env.ClientMessageID] {
				out[j].Receipt = PublishReceipt{
					GroupID:         group,
					ConversationID:  conversation,
					ClientMessageID: env.ClientMessageID,
					DeliveryClass:   DeliveryClassDurable,
					State:           PublishStateNotAccepted,
				}
				out[j].Err = cancelErr
			} else {
				out[j].Err = batchUnknown(env, reason)
			}
			resolved[j] = true
		}
	}

	if err := ctx.Err(); err != nil {
		fillCancelledOrUnknown("caller stopped waiting; batch retained", err)
		return finalizeBatchPublishResult(out)
	}

	b.mu.Lock()
	paused := b.paused[group]
	b.mu.Unlock()
	if paused {
		drainArrived()
		for j, env := range queued.envs {
			if !resolved[j] {
				out[j].Err = batchUnknown(env, "earlier batch recovery paused; queue retained")
				resolved[j] = true
			}
		}
		return finalizeBatchPublishResult(out)
	}

	b.notify()
	for i := range queued.envs {
		if resolved[i] {
			continue
		}
		select {
		case res := <-chs[i]:
			out[i].Receipt = res.receipt
			out[i].Err = res.err
			resolved[i] = true
		case <-ctx.Done():
			fillCancelledOrUnknown("caller stopped waiting; batch recovery retained", ctx.Err())
			return finalizeBatchPublishResult(out)
		case <-root.Done():
			drainArrived()
			for j, env := range queued.envs {
				if !resolved[j] {
					out[j].Err = batchUnknown(env, "sender closed; batch retained")
					resolved[j] = true
				}
			}
			return finalizeBatchPublishResult(out)
		}
	}
	return finalizeBatchPublishResult(out)
}

func finishBatchRequest(r *batchRequest) error {
	_, err := canonicalBatchRequest(r, false)
	return err
}

func parseBatchReceipt(raw []byte, request batchRequest) (batchReceipt, error) {
	if len(raw) > DurableBatchMaxBytes {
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
	b.waiterMu.Lock()
	defer b.waiterMu.Unlock()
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
	b.mu.Unlock()
	b.waiterMu.Lock()
	var waiters []OutboundEnvelope
	for _, env := range b.waiterEnvelopes {
		if env.GroupID == group {
			waiters = append(waiters, env)
		}
	}
	b.waiterMu.Unlock()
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
