package agmessage

import (
	"context"
	"encoding/json"
	"time"
)

func (b *durableBatchSender) cancelPublish(env OutboundEnvelope, reused map[string]bool, cause error) (PublishReceipt, error) {
	cleanup, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	id := env.ClientMessageID
	cancelled, confirmed, _ := b.cancelUnsealedBatchSuffix(cleanup, env.GroupID, []string{id}, reused)
	if receipt, ok := confirmed[id]; ok {
		return receiptFromEnvelope(receipt), nil
	}
	if cancelled[id] {
		return PublishReceipt{}, cause
	}
	return PublishReceipt{}, batchUnknown(env, "caller stopped waiting; batch retained")
}

// 在入队使用的同一存储写事务内判定独占。稍后注册的调用只能在本次撤销提交后入队。
func (b *durableBatchSender) soleWaiter(id string) bool {
	b.waiterMu.Lock()
	defer b.waiterMu.Unlock()
	return len(b.waiters[id]) == 1
}

// 只撤销本次新建、尚未封批且没有其他等待者的连续后缀，保留原请求和共享重试。
func (b *durableBatchSender) cancelUnsealedBatchSuffix(ctx context.Context, group string, ids []string, reused map[string]bool) (map[string]bool, map[string]OutboundEnvelope, error) {
	cancelled := make(map[string]bool)
	confirmed := make(map[string]OutboundEnvelope)
	if len(ids) == 0 {
		return cancelled, confirmed, nil
	}
	err := b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		if err := b.lease(tx, b.now(), false); err != nil {
			return err
		}
		gkey := "group/" + group
		batchKey := "batch/" + group
		keys := make([]string, 0, len(ids)+3)
		keys = append(keys, gkey, batchKey, "meta")
		for _, id := range ids {
			keys = append(keys, "outbound/"+id)
		}
		rows, err := tx.GetMany(keys)
		if err != nil {
			return err
		}
		var batch storedBatch
		if err := batchRead(rows, batchKey, &batch); err != nil {
			return err
		}
		sealed := make(map[string]bool, len(batch.Request.Items))
		for _, item := range batch.Request.Items {
			sealed[item.ClientMessageID] = true
		}
		envs := make(map[string]OutboundEnvelope, len(ids))
		for _, id := range ids {
			var env OutboundEnvelope
			if err := batchRead(rows, "outbound/"+id, &env); err != nil {
				return err
			}
			envs[id] = env
			if env.Accepted || env.Persisted {
				confirmed[id] = env
			}
		}
		pending, err := tx.Scan("pending/"+group+"/", "", batchMaxQueued)
		if err != nil {
			return err
		}
		var meta batchQueueMeta
		var g batchGroupMeta
		if err := batchRead(rows, "meta", &meta); err != nil {
			return err
		}
		if err := batchRead(rows, gkey, &g); err != nil {
			return err
		}
		var entries []DurableBatchEntry
		var deletes []string
		for i := len(ids) - 1; i >= 0; i-- {
			id := ids[i]
			env := envs[id]
			if env.Accepted || env.Persisted || env.ClientMessageID == "" || sealed[id] || reused[id] || !b.soleWaiter(id) {
				break
			}
			// 后续调用可能已经入队，只能从同群实际队尾撤销，不能抽走中间记录。
			if len(pending) == 0 {
				break
			}
			tail := pending[len(pending)-1]
			var index batchQueueIndex
			if err := json.Unmarshal(tail.Value, &index); err != nil {
				return err
			}
			if index.ID != id {
				break
			}
			pending = pending[:len(pending)-1]
			meta.Count--
			meta.Bytes -= len(env.Data)
			g.Count--
			g.Bytes -= len(env.Data)
			if meta.Count < 0 || meta.Bytes < 0 || g.Count < 0 || g.Bytes < 0 {
				return newError(CodeInternal, "durable batch cancel counters invalid")
			}
			env.State = "cancelled"
			entries = append(entries, batchValue("outbound/"+id, env))
			deletes = append(deletes, tail.Key)
			cancelled[id] = true
		}
		if len(deletes) == 0 {
			return nil
		}
		if g.Count == 0 {
			meta.Groups--
			deletes = append(deletes, gkey)
		} else {
			entries = append(entries, batchValue(gkey, g))
		}
		if meta.Groups < 0 {
			return newError(CodeInternal, "durable batch cancel groups invalid")
		}
		entries = append(entries, batchValue("meta", meta))
		if err := tx.PutMany(entries); err != nil {
			return err
		}
		return tx.DeleteMany(deletes)
	})
	if err != nil {
		return nil, confirmed, err
	}
	return cancelled, confirmed, nil
}
