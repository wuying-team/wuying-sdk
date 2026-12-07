package agmessage

import (
	"context"
	"encoding/json"
)

// cancelUnsealed 只有事务中证明该项尚未封批才移除；已封批/已发送仍保留完整批次。
func (b *durableBatchSender) cancelUnsealed(ctx context.Context, group, id string) (bool, error) {
	removed := false
	err := b.store.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		if err := b.lease(tx, b.now(), false); err != nil {
			return err
		}
		key := "outbound/" + id
		gkey := "group/" + group
		batchKey := "batch/" + group
		rows, err := tx.GetMany([]string{key, gkey, batchKey, "meta"})
		if err != nil {
			return err
		}
		var env OutboundEnvelope
		if err := batchRead(rows, key, &env); err != nil {
			return err
		}
		if env.Accepted || env.Persisted || env.ClientMessageID == "" {
			return nil
		}
		var batch storedBatch
		if err := batchRead(rows, batchKey, &batch); err != nil {
			return err
		}
		for _, item := range batch.Request.Items {
			if item.ClientMessageID == id {
				return nil
			}
		}
		pending, err := tx.Scan("pending/"+group+"/", "", batchMaxQueued)
		if err != nil {
			return err
		}
		var pendingKey string
		for _, entry := range pending {
			var index batchQueueIndex
			if err := json.Unmarshal(entry.Value, &index); err != nil {
				return err
			}
			if index.ID == id {
				pendingKey = entry.Key
				break
			}
		}
		if pendingKey == "" {
			return nil
		}
		var meta batchQueueMeta
		var g batchGroupMeta
		if err := batchRead(rows, "meta", &meta); err != nil {
			return err
		}
		if err := batchRead(rows, gkey, &g); err != nil {
			return err
		}
		meta.Count--
		meta.Bytes -= len(env.Data)
		g.Count--
		g.Bytes -= len(env.Data)
		env.State = "cancelled"
		if meta.Count < 0 || meta.Bytes < 0 || g.Count < 0 || g.Bytes < 0 {
			return newError(CodeInternal, "durable batch cancel counters invalid")
		}
		entries := []DurableBatchEntry{batchValue(key, env)}
		deletes := []string{pendingKey}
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
		if err := tx.DeleteMany(deletes); err != nil {
			return err
		}
		removed = true
		return nil
	})
	return removed, err
}
