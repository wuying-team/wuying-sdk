package business

import (
	"bytes"
	"context"
	"errors"
	"strings"

	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	bolt "go.etcd.io/bbolt"
)

var _ sdk.AtomicDurableBatchStore = (*State)(nil)
var _ sdk.DurableBatchViewStore = (*State)(nil)

type batchBoltTx struct{ bucket *bolt.Bucket }

func batchPhysicalKey(key string) string {
	if strings.HasPrefix(key, "outbound/") {
		return key
	}
	return "durable-batch/" + key
}
func (tx batchBoltTx) GetMany(keys []string) (map[string][]byte, error) {
	if len(keys) > 1024 {
		return nil, errors.New("batch read exceeds local bound")
	}
	out := make(map[string][]byte, len(keys))
	if tx.bucket == nil {
		return out, nil
	}
	for _, key := range keys {
		if raw := tx.bucket.Get([]byte(batchPhysicalKey(key))); raw != nil {
			out[key] = append([]byte(nil), raw...)
		}
	}
	return out, nil
}
func (tx batchBoltTx) PutMany(entries []sdk.DurableBatchEntry) error {
	if tx.bucket == nil {
		return bolt.ErrTxNotWritable
	}
	if len(entries) > 1024 {
		return errors.New("batch write exceeds local bound")
	}
	for _, entry := range entries {
		if err := tx.bucket.Put([]byte(batchPhysicalKey(entry.Key)), entry.Value); err != nil {
			return err
		}
	}
	return nil
}
func (tx batchBoltTx) DeleteMany(keys []string) error {
	if tx.bucket == nil {
		return bolt.ErrTxNotWritable
	}
	if len(keys) > 1024 {
		return errors.New("batch delete exceeds local bound")
	}
	for _, key := range keys {
		if err := tx.bucket.Delete([]byte(batchPhysicalKey(key))); err != nil {
			return err
		}
	}
	return nil
}
func (tx batchBoltTx) Scan(prefix, after string, limit int) ([]sdk.DurableBatchEntry, error) {
	if limit < 1 || limit > 1024 {
		return nil, errors.New("invalid local scan limit")
	}
	if tx.bucket == nil {
		return nil, nil
	}
	physical := []byte(batchPhysicalKey(prefix))
	seek := physical
	if after != "" {
		seek = []byte(batchPhysicalKey(after))
	}
	cursor := tx.bucket.Cursor()
	var out []sdk.DurableBatchEntry
	for key, value := cursor.Seek(seek); key != nil && bytes.HasPrefix(key, physical) && len(out) < limit; key, value = cursor.Next() {
		logical := strings.TrimPrefix(string(key), "durable-batch/")
		if after != "" && logical <= after {
			continue
		}
		out = append(out, sdk.DurableBatchEntry{Key: logical, Value: append([]byte(nil), value...)})
	}
	return out, nil
}

// UpdateDurableBatch 复用原账号/机器scope下的bbolt事务和独占文件锁，无新数据库。
func (s *State) UpdateDurableBatch(ctx context.Context, fn func(sdk.DurableBatchTx) error) error {
	return s.update(ctx, func(bucket *bolt.Bucket) error { return fn(batchBoltTx{bucket}) })
}

// 只读枚举复用原库View，不生成写事务，也不改变NoSync等持久化配置。
func (s *State) ViewDurableBatch(ctx context.Context, fn func(sdk.DurableBatchTx) error) error {
	return s.view(ctx, func(bucket *bolt.Bucket) error { return fn(batchBoltTx{bucket}) })
}
