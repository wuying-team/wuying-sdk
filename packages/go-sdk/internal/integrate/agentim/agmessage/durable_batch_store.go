package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

// DurableBatchEntry是现有Store中的有界KV记录，不要求额外数据库或业务表。
type DurableBatchEntry struct {
	Key   string
	Value []byte
}

// DurableBatchTx 的所有操作必须属于同一个本地事务。SQL适配器应批读/批写，
// Scan按Key升序、严格大于after，最多limit项；禁止把整个队列编码成一个大JSON。
type DurableBatchTx interface {
	GetMany(keys []string) (map[string][]byte, error)
	PutMany(entries []DurableBatchEntry) error
	DeleteMany(keys []string) error
	Scan(prefix, after string, limit int) ([]DurableBatchEntry, error)
}
type AtomicDurableBatchStore interface {
	UpdateDurableBatch(context.Context, func(DurableBatchTx) error) error
}

// DurableBatchViewStore是可选只读快照能力。枚举/读取冻结批次不应取得写预留或刷盘；
// 回调中的PutMany/DeleteMany必须拒绝。缺失时退回原事务接口，不破坏已有Store。
type DurableBatchViewStore interface {
	ViewDurableBatch(context.Context, func(DurableBatchTx) error) error
}

const batchLeaseMillis int64 = 10000
const batchMaxQueued = 1024
const batchMaxBytes = 32 * 1024 * 1024
const batchMaxGroups = 128

type batchLease struct {
	Owner, UserID string
	Generation    uint64
	UntilMs       int64
}
type batchQueueMeta struct {
	Next                 uint64
	Count, Bytes, Groups int
}
type batchGroupMeta struct{ Count, Bytes int }
type batchQueueIndex struct {
	ID    string
	Bytes int
}
type batchItem struct {
	ClientMessageID string          `json:"clientMessageId"`
	Data            json.RawMessage `json:"data"`
}
type batchRequest struct {
	Version   int         `json:"version"`
	BatchID   string      `json:"batchId"`
	GroupID   string      `json:"groupId"`
	Items     []batchItem `json:"items"`
	BatchHash string      `json:"batchHash"`
}
type storedBatch struct {
	Request batchRequest
	Keys    []string
}
type batchReceipt struct {
	Version   int    `json:"version"`
	BatchID   string `json:"batchId"`
	GroupID   string `json:"groupId"`
	BatchHash string `json:"batchHash"`
	State     string `json:"state"`
	Items     []struct {
		ClientMessageID string `json:"clientMessageId"`
		ServerMessageID string `json:"serverMessageId"`
	} `json:"items"`
}

func batchPut(key string, v any) (DurableBatchEntry, error) {
	var buf bytes.Buffer
	encoder := json.NewEncoder(&buf)
	encoder.SetEscapeHTML(false)
	err := encoder.Encode(v)
	return DurableBatchEntry{key, bytes.TrimSuffix(buf.Bytes(), []byte("\n"))}, err
}
func batchRead(rows map[string][]byte, key string, v any) error {
	if len(rows[key]) == 0 {
		return nil
	}
	return json.Unmarshal(rows[key], v)
}
func batchRows(tx DurableBatchTx, keys ...string) (map[string][]byte, error) { return tx.GetMany(keys) }
func batchWrite(tx DurableBatchTx, pairs ...DurableBatchEntry) error         { return tx.PutMany(pairs) }
func batchValue(key string, v any) DurableBatchEntry {
	entry, err := batchPut(key, v)
	if err != nil {
		panic(err)
	}
	return entry
}

// 本地代际是事务fence：租约接管后，旧实例不能入队/封批/确认新数据。
// 已在网络中的原批次仍允许晚到，最终由IM的原ID幂等处理。
func (b *durableBatchSender) lease(tx DurableBatchTx, now int64, claim bool) error {
	rows, err := batchRows(tx, "lease")
	if err != nil {
		return err
	}
	var l batchLease
	if err := batchRead(rows, "lease", &l); err != nil {
		return err
	}
	if l.UserID != "" && l.UserID != b.user {
		return newError(CodeUnauthorized, "durable batch store belongs to another identity")
	}
	if claim && (l.Owner == "" || l.UntilMs <= now) {
		if l.Generation >= 1<<53-1 {
			return newError(CodeInternal, "durable batch writer generation exhausted")
		}
		l.Generation++
		l.Owner = b.owner
		l.UserID = b.user
		b.epoch.Store(l.Generation)
	}
	if l.Owner != b.owner || l.Generation != b.epoch.Load() {
		return newError(CodeOverloaded, "durable batch queue has another active writer")
	}
	l.UntilMs = now + batchLeaseMillis
	return batchWrite(tx, batchValue("lease", l))
}

// 只读检查不续租；真正写入仍在同一原子事务中检查代际并续租。
func (b *durableBatchSender) checkLease(tx DurableBatchTx) error {
	rows, err := batchRows(tx, "lease")
	if err != nil {
		return err
	}
	var l batchLease
	if err := batchRead(rows, "lease", &l); err != nil {
		return err
	}
	if l.UserID != b.user {
		return newError(CodeUnauthorized, "durable batch identity changed")
	}
	if l.Owner != b.owner || l.Generation != b.epoch.Load() {
		return newError(CodeOverloaded, "durable batch writer is stale")
	}
	return nil
}

func (b *durableBatchSender) view(ctx context.Context, fn func(DurableBatchTx) error) error {
	if v, ok := b.store.(DurableBatchViewStore); ok {
		return v.ViewDurableBatch(ctx, fn)
	}
	return b.store.UpdateDurableBatch(ctx, fn)
}

func (b *durableBatchSender) enqueue(ctx context.Context, env OutboundEnvelope) (OutboundEnvelope, error) {
	results, err := b.enqueueMany(ctx, []OutboundEnvelope{env})
	if err != nil {
		return OutboundEnvelope{}, err
	}
	return results[0], nil
}

func (b *durableBatchSender) enqueueMany(ctx context.Context, envelopes []OutboundEnvelope) ([]OutboundEnvelope, error) {
	result := b.persistEnvelopes(ctx, envelopes, true)
	return result.envs, result.err
}

// 只有显式切片声明了项间顺序。自动攒批内的独立调用允许夹杂旧消息的幂等重试。
func (b *durableBatchSender) persistEnvelopes(ctx context.Context, envelopes []OutboundEnvelope, ordered bool) batchEnqueueResult {
	queued := batchEnqueueResult{envs: make([]OutboundEnvelope, len(envelopes))}
	queued.err = b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		if err := b.lease(tx, b.now(), false); err != nil {
			return err
		}
		keys := []string{"meta"}
		seenGroups := make(map[string]bool, len(envelopes))
		for _, env := range envelopes {
			// 群元数据只读一次；这里不取含整批正文的batch行，避免同群并发时
			// 每条入队又复制一份大批次。是否已有冻结批次由freezeInTx复核。
			if !seenGroups[env.GroupID] {
				keys = append(keys, "group/"+env.GroupID)
				seenGroups[env.GroupID] = true
			}
			keys = append(keys, "outbound/"+env.ClientMessageID)
		}
		rows, err := tx.GetMany(keys)
		if err != nil {
			return err
		}
		var meta batchQueueMeta
		if err := batchRead(rows, "meta", &meta); err != nil {
			return err
		}
		// 首次空闲群的入队与首批冻结共用一次提交，串行调用也不多一次fsync。
		idle := map[string]bool{}
		for _, env := range envelopes {
			var g batchGroupMeta
			if err := batchRead(rows, "group/"+env.GroupID, &g); err != nil {
				return err
			}
			idle[env.GroupID] = g.Count == 0
		}
		updates := map[string]DurableBatchEntry{}
		put := func(key string, v any) { entry := batchValue(key, v); updates[key] = entry; rows[key] = entry.Value }
		var lastPendingOrder uint64
		for i, env := range envelopes {
			gkey := "group/" + env.GroupID
			outkey := "outbound/" + env.ClientMessageID
			if len(rows[outkey]) > 0 {
				var result OutboundEnvelope
				if err := batchRead(rows, outkey, &result); err != nil {
					return err
				}
				if err := outboundConflict(result, env.GroupID, env.ConversationID, env.DeliveryClass, env.DataHash, nil); err != nil {
					return err
				}
				if result.Accepted || result.Persisted {
					queued.envs[i] = result
					continue
				}
				if result.DurableBatchOrder > 0 && result.State != "cancelled" {
					if ordered && result.DurableBatchOrder <= lastPendingOrder {
						return newError(CodeConflict, "durable batch order conflicts with earlier pending item")
					}
					lastPendingOrder = result.DurableBatchOrder
					if queued.reused == nil {
						queued.reused = make(map[string]bool)
					}
					queued.reused[env.ClientMessageID] = true
					queued.envs[i] = result
					continue
				}
				if result.DurableBatchOrder == 0 {
					return newError(CodeUnsupportedVersion, "legacy unresolved envelope has no durable send order")
				}
			}
			var group batchGroupMeta
			if err := batchRead(rows, gkey, &group); err != nil {
				return err
			}
			if meta.Count >= batchMaxQueued || meta.Bytes+len(env.Data) > batchMaxBytes || (group.Count == 0 && meta.Groups >= batchMaxGroups) {
				return newError(CodeOverloaded, "durable batch local queue capacity exhausted")
			}
			if meta.Next >= uint64(1<<53-1) {
				return newError(CodeInternal, "durable batch local sequence exhausted")
			}
			meta.Next++
			if ordered && meta.Next <= lastPendingOrder {
				return newError(CodeConflict, "durable batch order conflicts with earlier pending item")
			}
			lastPendingOrder = meta.Next
			env.DurableBatchOrder = meta.Next
			meta.Count++
			meta.Bytes += len(env.Data)
			if group.Count == 0 {
				meta.Groups++
			}
			group.Count++
			group.Bytes += len(env.Data)
			key := fmt.Sprintf("pending/%s/%020d", env.GroupID, meta.Next)
			queued.envs[i] = env
			put(gkey, group)
			put(outkey, env)
			put(key, batchQueueIndex{env.ClientMessageID, len(env.Data)})
		}
		put("meta", meta)
		entries := make([]DurableBatchEntry, 0, len(updates))
		ordered := make([]string, 0, len(updates))
		for key := range updates {
			ordered = append(ordered, key)
		}
		sort.Strings(ordered)
		for _, key := range ordered {
			entries = append(entries, updates[key])
		}
		if err := tx.PutMany(entries); err != nil {
			return err
		}
		for group, first := range idle {
			if first {
				if _, err := b.freezeInTx(tx, group); err != nil {
					return err
				}
			}
		}
		return nil
	})
	return queued
}

func (b *durableBatchSender) seal(ctx context.Context, groupID string) (storedBatch, error) {
	var result storedBatch
	// 正常情况已在入队或上批确认时冻结；发送前仅做只读恢复，不再重复写租约。
	err := b.view(ctx, func(tx DurableBatchTx) error {
		if err := b.checkLease(tx); err != nil {
			return err
		}
		rows, err := batchRows(tx, "batch/"+groupID)
		if err != nil {
			return err
		}
		return batchRead(rows, "batch/"+groupID, &result)
	})
	if err != nil || len(result.Request.Items) > 0 {
		return result, err
	}
	err = b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		if err := b.lease(tx, b.now(), false); err != nil {
			return err
		}
		var e error
		result, e = b.freezeInTx(tx, groupID)
		return e
	})
	return result, err
}

// freezeInTx只由有写权的本地事务调用；首批/下一批与相邻状态原子提交。
func (b *durableBatchSender) freezeInTx(tx DurableBatchTx, groupID string) (storedBatch, error) {
	var result storedBatch
	err := func() error {
		key := "batch/" + groupID
		rows, err := batchRows(tx, key)
		if err != nil {
			return err
		}
		if len(rows[key]) > 0 {
			return batchRead(rows, key, &result)
		}
		indices, err := tx.Scan("pending/"+groupID+"/", "", b.cfg.MaxItems)
		if err != nil {
			return err
		}
		if len(indices) == 0 {
			return nil
		}
		ids := make([]string, len(indices))
		indexes := make([]batchQueueIndex, len(indices))
		for i, e := range indices {
			if err := json.Unmarshal(e.Value, &indexes[i]); err != nil {
				return err
			}
			ids[i] = "outbound/" + indexes[i].ID
		}
		outbound, err := tx.GetMany(ids)
		if err != nil {
			return err
		}
		r := batchRequest{Version: 1, BatchID: b.client.cfg.IDs.NewID(), GroupID: groupID, Items: []batchItem{}, BatchHash: strings.Repeat("0", 71)}
		if !batchIDPattern.MatchString(r.BatchID) {
			return newError(CodeInvalidArgument, "invalid durable batch ID source")
		}
		base, e := batchPut("", r)
		if e != nil {
			return e
		}
		requestBytes := len(base.Value)
		for i, e := range indices {
			var env OutboundEnvelope
			if len(outbound[ids[i]]) == 0 {
				return newError(CodeInternal, "durable batch original message missing")
			}
			if err := json.Unmarshal(outbound[ids[i]], &env); err != nil {
				return err
			}
			if env.GroupID != groupID || env.Accepted || env.Persisted {
				return newError(CodeInternal, "durable batch index inconsistent")
			}
			item := batchItem{env.ClientMessageID, env.Data}
			encoded, err := batchPut("", item)
			if err != nil {
				return err
			}
			candidateBytes := requestBytes + len(encoded.Value)
			if len(r.Items) > 0 {
				candidateBytes++
			}
			if candidateBytes > b.effectiveSealMaxBytes() {
				if len(r.Items) == 0 {
					return newError(CodeDataTooLarge, "single durable message cannot fit batch")
				}
				break
			}
			r.Items = append(r.Items, item)
			requestBytes = candidateBytes
			result.Keys = append(result.Keys, e.Key)
		}
		if err := finishBatchRequest(&r); err != nil {
			return err
		}
		result.Request = r
		return batchWrite(tx, batchValue(key, result))
	}()
	return result, err
}

func (b *durableBatchSender) settle(ctx context.Context, batch storedBatch, receipt batchReceipt) error {
	trace := batchAttempt(ctx)
	return b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		if trace != nil {
			bodyStarted := time.Now()
			defer func() { trace.event.SettleBodyUs += time.Since(bodyStarted).Microseconds() }()
		}
		if err := b.lease(tx, b.now(), false); err != nil {
			return err
		}
		gkey := "group/" + batch.Request.GroupID
		batchkey := "batch/" + batch.Request.GroupID
		keys := []string{"meta", gkey, batchkey}
		for _, item := range batch.Request.Items {
			keys = append(keys, "outbound/"+item.ClientMessageID)
		}
		rows, err := tx.GetMany(keys)
		if err != nil {
			return err
		}
		var current storedBatch
		if err := batchRead(rows, batchkey, &current); err != nil {
			return err
		}
		if current.Request.BatchHash != batch.Request.BatchHash {
			return newError(CodeConflict, "stale durable batch confirmation")
		}
		var meta batchQueueMeta
		var group batchGroupMeta
		if err := batchRead(rows, "meta", &meta); err != nil {
			return err
		}
		if err := batchRead(rows, gkey, &group); err != nil {
			return err
		}
		entries := make([]DurableBatchEntry, 0, len(batch.Request.Items)+2)
		for i, item := range batch.Request.Items {
			key := "outbound/" + item.ClientMessageID
			var env OutboundEnvelope
			if len(rows[key]) == 0 {
				return newError(CodeInternal, "durable batch envelope missing")
			}
			if err := batchRead(rows, key, &env); err != nil {
				return err
			}
			if !env.Persisted {
				env.ServerMessageID = receipt.Items[i].ServerMessageID
				env.Accepted = true
				env.State = "accepted"
			}
			entries = append(entries, batchValue(key, env))
			meta.Count--
			meta.Bytes -= len(item.Data)
			group.Count--
			group.Bytes -= len(item.Data)
		}
		if meta.Count < 0 || meta.Bytes < 0 || group.Count < 0 || group.Bytes < 0 {
			return newError(CodeInternal, "durable batch counter corruption")
		}
		deletes := append([]string{batchkey}, batch.Keys...)
		if group.Count == 0 {
			meta.Groups--
			deletes = append(deletes, gkey)
		} else {
			entries = append(entries, batchValue(gkey, group))
		}
		if meta.Groups < 0 {
			return newError(CodeInternal, "durable batch group counter corruption")
		}
		entries = append(entries, batchValue("meta", meta))
		if err := tx.PutMany(entries); err != nil {
			return err
		}
		if err := tx.DeleteMany(deletes); err != nil {
			return err
		}
		// 已确认的连续前缀和下一批冻结同时提交，崩溃不产生可越过的空窗。
		if group.Count > 0 {
			var freezeStarted time.Time
			if trace != nil {
				freezeStarted = time.Now()
			}
			_, err := b.freezeInTx(tx, batch.Request.GroupID)
			if trace != nil {
				trace.event.NextFreezeUs += time.Since(freezeStarted).Microseconds()
			}
			return err
		}
		return nil
	})
}

func (b *durableBatchSender) groups(ctx context.Context) ([]string, error) {
	var groups []string
	err := b.view(ctx, func(tx DurableBatchTx) error {
		if err := b.checkLease(tx); err != nil {
			return err
		}
		rows, err := tx.Scan("group/", "", batchMaxGroups)
		if err != nil {
			return err
		}
		for _, row := range rows {
			groups = append(groups, strings.TrimPrefix(row.Key, "group/"))
		}
		return nil
	})
	return groups, err
}
