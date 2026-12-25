package business

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"github.com/google/uuid"
	bolt "go.etcd.io/bbolt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Database is the sole durable owner of transport and derived business records.
// bbolt's exclusive file lock prevents concurrent processes corrupting one installation.
type Database struct{ db *bolt.DB }
type State struct {
	database *Database
	scope    string
}

func OpenDatabase(path string) (*Database, error) {
	if path == "" {
		return nil, errors.New("storage path is required")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	db, err := bolt.Open(path, 0600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		return nil, err
	}
	return &Database{db: db}, nil
}
func (d *Database) Close() error              { return d.db.Close() }
func (d *Database) State(scope string) *State { return &State{database: d, scope: scope} }
func (s *State) bucket(tx *bolt.Tx, create bool) (*bolt.Bucket, error) {
	if create {
		return tx.CreateBucketIfNotExists([]byte(s.scope))
	}
	return tx.Bucket([]byte(s.scope)), nil
}
func read(b *bolt.Bucket, key string, v any) (bool, error) {
	if b == nil {
		return false, nil
	}
	raw := b.Get([]byte(key))
	if raw == nil {
		return false, nil
	}
	return true, json.Unmarshal(raw, v)
}
func put(b *bolt.Bucket, key string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return b.Put([]byte(key), raw)
}
func (s *State) view(ctx context.Context, f func(*bolt.Bucket) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.database.db.View(func(tx *bolt.Tx) error {
		b, e := s.bucket(tx, false)
		if e != nil {
			return e
		}
		return f(b)
	})
}
func (s *State) update(ctx context.Context, f func(*bolt.Bucket) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.database.db.Update(func(tx *bolt.Tx) error {
		b, e := s.bucket(tx, true)
		if e != nil {
			return e
		}
		if e = f(b); e != nil {
			return e
		}
		return ctx.Err()
	})
}
func (s *State) get(ctx context.Context, k string, v any) (ok bool, err error) {
	err = s.view(ctx, func(b *bolt.Bucket) error { var e error; ok, e = read(b, k, v); return e })
	return
}
func (s *State) save(ctx context.Context, k string, v any) error {
	return s.update(ctx, func(b *bolt.Bucket) error { return put(b, k, v) })
}
func (s *State) GetOrCreateClientInstanceID(ctx context.Context) (id string, err error) {
	err = s.update(ctx, func(b *bolt.Bucket) error {
		ok, e := read(b, "identity", &id)
		if e != nil || ok {
			return e
		}
		id = uuid.NewString()
		return put(b, "identity", id)
	})
	return
}
func (s *State) LoadGroupState(ctx context.Context, id string) (v sdk.GroupState, ok bool, err error) {
	ok, err = s.get(ctx, "group/"+id, &v)
	return
}
func (s *State) SaveGroupState(ctx context.Context, v sdk.GroupState) error {
	return s.save(ctx, "group/"+v.GroupID, v)
}
func (s *State) LoadVisibleGroups(ctx context.Context) (v []sdk.VisibleGroup, err error) {
	_, err = s.get(ctx, "visible", &v)
	return
}
func (s *State) SaveVisibleGroups(ctx context.Context, v []sdk.VisibleGroup) error {
	return s.save(ctx, "visible", v)
}

// 完整目录基线与热点缓存独立保存，避免进程重启将历史群全部识别为新入群。
func (s *State) LoadDirectoryBaseline(ctx context.Context) (v []sdk.VisibleGroup, ok bool, err error) {
	ok, err = s.get(ctx, "directory-baseline-v1", &v)
	return
}
func (s *State) SaveDirectoryBaseline(ctx context.Context, v []sdk.VisibleGroup) error {
	return s.save(ctx, "directory-baseline-v1", v)
}
func cursor(b *bolt.Bucket, id, kind string) (uint64, error) {
	var v uint64
	ok, e := read(b, kind+"/"+id, &v)
	if e != nil || ok {
		return v, e
	}
	var g sdk.GroupState
	_, e = read(b, "group/"+id, &g)
	return g.JoinedAfterSeq, e
}
func (s *State) LoadReceivedSeq(ctx context.Context, id string) (v uint64, err error) {
	err = s.view(ctx, func(b *bolt.Bucket) error { v, err = cursor(b, id, "received"); return err })
	return
}
func (s *State) LoadAppliedSeq(ctx context.Context, id string) (v uint64, err error) {
	err = s.view(ctx, func(b *bolt.Bucket) error { v, err = cursor(b, id, "applied"); return err })
	return
}
func recordKey(id string, seq uint64) string { return fmt.Sprintf("inbox/%s/%020d", id, seq) }
func (s *State) AppendDurable(ctx context.Context, rec sdk.DurableRecord) (result sdk.AppendResult, err error) {
	err = s.update(ctx, func(b *bolt.Bucket) error {
		var old sdk.DurableRecord
		ok, e := read(b, recordKey(rec.GroupID, rec.Seq), &old)
		if e != nil {
			return e
		}
		if ok {
			if old.DataHash != rec.DataHash {
				return errors.New("durable sequence conflict")
			}
			result.Duplicate = true
		} else {
			if e = put(b, recordKey(rec.GroupID, rec.Seq), rec); e != nil {
				return e
			}
		}
		v, e := cursor(b, rec.GroupID, "received")
		if e != nil {
			return e
		}
		for v < ^uint64(0) {
			ok, e = read(b, recordKey(rec.GroupID, v+1), &old)
			if e != nil {
				return e
			}
			if !ok {
				break
			}
			v++
		}
		result.ReceivedSeq = v
		result.Gap = rec.Seq > v
		return put(b, "received/"+rec.GroupID, v)
	})
	return
}
func (s *State) LoadDurable(ctx context.Context, id string, after uint64, limit int) (out []sdk.DurableRecord, err error) {
	if limit < 1 {
		return nil, errors.New("invalid limit")
	}
	err = s.view(ctx, func(b *bolt.Bucket) error {
		if b == nil {
			return nil
		}
		c := b.Cursor()
		prefix := []byte("inbox/" + id + "/")
		for k, v := c.Seek([]byte(recordKey(id, after))); k != nil && bytes.HasPrefix(k, prefix) && len(out) < limit; k, v = c.Next() {
			var r sdk.DurableRecord
			if e := json.Unmarshal(v, &r); e != nil {
				return e
			}
			if r.Seq > after {
				out = append(out, r)
			}
		}
		return nil
	})
	return
}
func (s *State) MarkApplied(ctx context.Context, id string, seq uint64) error {
	return s.update(ctx, func(b *bolt.Bucket) error {
		v, e := cursor(b, id, "applied")
		if e != nil || seq <= v {
			return e
		}
		if seq != v+1 {
			return errors.New("applied sequence gap")
		}
		var r sdk.DurableRecord
		ok, e := read(b, recordKey(id, seq), &r)
		if e != nil {
			return e
		}
		if !ok {
			return errors.New("missing durable record")
		}
		return put(b, "applied/"+id, seq)
	})
}
func (s *State) SaveOutbound(ctx context.Context, v sdk.OutboundEnvelope) error {
	return s.update(ctx, func(b *bolt.Bucket) error { return saveOutbound(b, v) })
}
func saveOutbound(b *bolt.Bucket, v sdk.OutboundEnvelope) error {
	var old sdk.OutboundEnvelope
	ok, err := read(b, "outbound/"+v.ClientMessageID, &old)
	if err != nil {
		return err
	}
	if ok && (old.DataHash != v.DataHash || old.GroupID != v.GroupID || old.DeliveryClass != v.DeliveryClass) {
		return errors.New("outbound identity conflict")
	}
	if ok && old.DurableBatchOrder > 0 {
		// 仅新批量记录：查询/迟到回调不可降级accepted，且不能抹掉持久发送顺序。
		v.DurableBatchOrder = old.DurableBatchOrder
		if old.Persisted || old.Accepted && !v.Persisted {
			return nil
		}
	}
	if ok && old.ConversationID != v.ConversationID {
		// agv_/agc_使用相同后缀。只允许已冻结群对应的规范会话ID补全空值，
		// 不允许跨群改绑；旧重试携带空值时也不能抹掉已经确认的路由。
		if !strings.HasPrefix(v.GroupID, sdk.GroupIDPrefix) || len(v.GroupID) <= len(sdk.GroupIDPrefix) {
			return errors.New("outbound identity conflict")
		}
		canonical := sdk.ConversationIDPrefix + strings.TrimPrefix(v.GroupID, sdk.GroupIDPrefix)
		if (old.ConversationID != "" && old.ConversationID != canonical) || (v.ConversationID != "" && v.ConversationID != canonical) {
			return errors.New("outbound identity conflict")
		}
		v.ConversationID = canonical
	}
	if ok && (old.Stream != nil || v.Stream != nil) {
		if old.Stream == nil || v.Stream == nil || old.Stream.ID != v.Stream.ID || old.Stream.Phase != v.Stream.Phase || old.Stream.Seq != v.Stream.Seq || old.Stream.IssuedAtMs != v.Stream.IssuedAtMs {
			return errors.New("stream outbound identity conflict")
		}
	}
	return put(b, "outbound/"+v.ClientMessageID, v)
}
func (s *State) LoadOutbound(ctx context.Context, id string) (v sdk.OutboundEnvelope, ok bool, err error) {
	ok, err = s.get(ctx, "outbound/"+id, &v)
	return
}

// 目录增量游标、首次服务端边界与待处理变化页必须与业务状态一起持久化；
// 游标只会在 pending 页落盘并应用后推进。
func (s *State) LoadDirectoryState(ctx context.Context) (v sdk.DirectoryState, ok bool, err error) {
	ok, err = s.get(ctx, "directory-state-v1", &v)
	return
}

func (s *State) SaveDirectoryState(ctx context.Context, v sdk.DirectoryState) error {
	return s.save(ctx, "directory-state-v1", v)
}

func streamSendKey(groupID, streamID string) string { return "streamsend/" + groupID + "/" + streamID }
func loadStreamSendState(b *bolt.Bucket, groupID, streamID string) (*sdk.StreamSendState, error) {
	var v sdk.StreamSendState
	ok, err := read(b, streamSendKey(groupID, streamID), &v)
	if err != nil || !ok {
		return nil, err
	}
	if v.Unresolved == nil {
		v.Unresolved = map[uint64]string{}
	}
	return &v, nil
}
func streamConflict(message string) error {
	return &sdk.AGMessageError{Code: sdk.CodeConflict, Message: message}
}

// BeginStreamPacket 在一个事务里分配下个连续 seq、冻结进信封 Stream 元数据，
// 并同时写入出站信封与流发送状态（NextSeq、unresolved 集）；顺序与上限校验
// 都在事务内完成，重放同一已存包幂等返回原信封、不再分配 seq。
func (s *State) BeginStreamPacket(ctx context.Context, groupID string, env sdk.OutboundEnvelope, send sdk.StreamSend, issuedAtMs int64) (result sdk.OutboundEnvelope, err error) {
	if env.Stream == nil || env.Stream.ID != send.ID || env.Stream.Phase != send.Phase || env.Stream.Seq != 0 {
		return result, errors.New("stream envelope does not match the begun packet")
	}
	if issuedAtMs <= 0 {
		return result, errors.New("issuedAtMs must be positive")
	}
	err = s.update(ctx, func(b *bolt.Bucket) error {
		var old sdk.OutboundEnvelope
		ok, e := read(b, "outbound/"+env.ClientMessageID, &old)
		if e != nil {
			return e
		}
		if ok {
			if old.DataHash != env.DataHash || old.GroupID != env.GroupID || old.ConversationID != env.ConversationID || old.DeliveryClass != env.DeliveryClass ||
				old.Stream == nil || old.Stream.ID != send.ID || old.Stream.Phase != send.Phase || old.Stream.Seq == 0 {
				return errors.New("outbound identity conflict")
			}
			// 同一包（同 clientMessageId、同冻结元数据）的重入：原样返回已存
			// 信封，不分配新 seq，也不改动状态。
			result = old
			return nil
		}
		state, e := loadStreamSendState(b, groupID, send.ID)
		if e != nil {
			return e
		}
		if state == nil {
			if send.Phase != sdk.StreamPhaseStart {
				return streamConflict("stream " + send.ID + " is not tracked; a stream must start locally with phase=start")
			}
			state = &sdk.StreamSendState{GroupID: groupID, StreamID: send.ID, NextSeq: 1, Unresolved: map[uint64]string{}}
		} else {
			if state.Closing {
				return streamConflict("stream end is already pending")
			}
			if state.Ended {
				return streamConflict("stream " + send.ID + " already ended; a closed stream cannot reopen with the same id")
			}
			if state.Broken {
				return streamConflict("stream " + send.ID + " was broken by a failed packet; a new stream requires a new id")
			}
			switch send.Phase {
			case sdk.StreamPhaseStart:
				if state.NextSeq != 1 {
					return streamConflict("stream " + send.ID + " already started; a new stream must use a new id")
				}
			case sdk.StreamPhaseDelta, sdk.StreamPhaseEnd:
				if state.NextSeq == 1 {
					return streamConflict("stream " + send.ID + " is not tracked; a stream must start locally with phase=start")
				}
			}
			if send.Phase == sdk.StreamPhaseEnd && len(state.Unresolved) > 0 {
				return streamConflict("stream " + send.ID + " cannot end yet: earlier packets are not definitely accepted")
			}
		}
		// 2000 包/8MiB 是服务端 Redis 保留窗口，不是发送上限：这里只守
		// 2^53-1 的安全 seq 边界。
		if state.NextSeq > sdk.StreamSafetyMaxSeq {
			return streamConflict(fmt.Sprintf("stream %s has reached the maximum replay seq %d", send.ID, uint64(sdk.StreamSafetyMaxSeq)))
		}
		seq := state.NextSeq
		result = env
		result.Stream = &sdk.StreamMeta{ID: send.ID, Phase: send.Phase, Seq: seq, SeqString: strconv.FormatUint(seq, 10), IssuedAtMs: issuedAtMs}
		if e = saveOutbound(b, result); e != nil {
			return e
		}
		state.NextSeq = seq + 1
		if send.Phase == sdk.StreamPhaseEnd {
			state.Closing = true
		}
		state.Unresolved[seq] = result.ClientMessageID
		return put(b, streamSendKey(groupID, send.ID), state)
	})
	return result, err
}

// SettleStreamPacket 在一个事务里写入更新后的信封与流状态：定局包不再计入
// unresolved，accepted 的 end 关闭流，明确拒绝则隔离该流。幂等。
func (s *State) SettleStreamPacket(ctx context.Context, groupID, streamID string, seq uint64, outcome sdk.StreamPacketOutcome, env sdk.OutboundEnvelope) error {
	if env.Stream == nil || env.Stream.ID != streamID || env.Stream.Seq != seq {
		return errors.New("stream envelope does not match the settled packet")
	}
	if outcome != sdk.StreamPacketAccepted && outcome != sdk.StreamPacketBroken {
		return errors.New("unknown stream packet outcome")
	}
	return s.update(ctx, func(b *bolt.Bucket) error {
		state, e := loadStreamSendState(b, groupID, streamID)
		if e != nil {
			return e
		}
		if state == nil {
			return streamConflict("stream state was removed; refusing late settlement")
		}
		if seq >= state.NextSeq {
			return streamConflict("stream packet was not allocated")
		}
		if err := saveOutbound(b, env); err != nil {
			return err
		}
		delete(state.Unresolved, seq)
		switch outcome {
		case sdk.StreamPacketAccepted:
			if env.Stream.Phase == sdk.StreamPhaseEnd {
				state.Ended = true
			}
		case sdk.StreamPacketBroken:
			state.Broken = true
		}
		return put(b, streamSendKey(groupID, streamID), state)
	})
}

// BeginStreamBatch 在单个事务内为同一条流分配严格连续的 seq（支持批尾携带 end），
// 并原子落盘所有信封与流发送状态。若前批仍有未决包且本批包含 end，则拒绝分配。
func (s *State) BeginStreamBatch(ctx context.Context, groupID string, envs []sdk.OutboundEnvelope, sends []sdk.StreamSend, issuedAtMs int64) ([]sdk.OutboundEnvelope, error) {
	if len(envs) == 0 || len(envs) != len(sends) {
		return nil, errors.New("stream batch envs and sends must be non-empty and match in length")
	}
	streamID := sends[0].ID
	if streamID == "" {
		return nil, errors.New("stream id is required")
	}
	seenIDs := make(map[string]struct{}, len(envs))
	hasEnd := false
	for i := range envs {
		if envs[i].DeliveryClass != sdk.DeliveryClassTransient {
			return nil, errors.New("stream packets are always transient")
		}
		if sends[i].ID != streamID {
			return nil, errors.New("stream batch sends must share one stream id")
		}
		if _, dup := seenIDs[envs[i].ClientMessageID]; dup {
			return nil, streamConflict("duplicate clientMessageId in stream batch")
		}
		seenIDs[envs[i].ClientMessageID] = struct{}{}
		if hasEnd {
			return nil, streamConflict("stream end must be the last packet in a batch")
		}
		if sends[i].Phase == sdk.StreamPhaseEnd {
			hasEnd = true
		}
	}
	results := make([]sdk.OutboundEnvelope, len(envs))
	err := s.update(ctx, func(b *bolt.Bucket) error {
		state, e := loadStreamSendState(b, groupID, streamID)
		if e != nil {
			return e
		}
		if state == nil {
			if sends[0].Phase != sdk.StreamPhaseStart {
				return streamConflict("stream " + streamID + " is not tracked; a stream must start locally with phase=start")
			}
			state = &sdk.StreamSendState{GroupID: groupID, StreamID: streamID, NextSeq: 1, Unresolved: map[uint64]string{}}
		} else {
			if state.Closing {
				return streamConflict("stream end is already pending")
			}
			if state.Ended {
				return streamConflict("stream " + streamID + " already ended; a closed stream cannot reopen with the same id")
			}
			if state.Broken {
				return streamConflict("stream " + streamID + " was broken by a failed packet; a new stream requires a new id")
			}
			if hasEnd && len(state.Unresolved) > 0 {
				return streamConflict("stream " + streamID + " cannot end yet: earlier packets are not definitely accepted")
			}
		}
		for i := range envs {
			send := sends[i]
			switch send.Phase {
			case sdk.StreamPhaseStart:
				if state.NextSeq != 1 {
					return streamConflict("stream " + streamID + " already started; a new stream must use a new id")
				}
			case sdk.StreamPhaseDelta, sdk.StreamPhaseEnd:
				if state.NextSeq == 1 {
					return streamConflict("stream " + streamID + " is not tracked; a stream must start locally with phase=start")
				}
			default:
				return streamConflict("invalid stream phase: " + send.Phase)
			}
			if state.NextSeq > sdk.StreamSafetyMaxSeq {
				return streamConflict(fmt.Sprintf("stream %s has reached the maximum replay seq %d", streamID, uint64(sdk.StreamSafetyMaxSeq)))
			}
			seq := state.NextSeq
			res := envs[i]
			res.Stream = &sdk.StreamMeta{ID: streamID, Phase: send.Phase, Seq: seq, SeqString: strconv.FormatUint(seq, 10), IssuedAtMs: issuedAtMs}
			if e = saveOutbound(b, res); e != nil {
				return e
			}
			results[i] = res
			state.NextSeq = seq + 1
			if send.Phase == sdk.StreamPhaseEnd {
				state.Closing = true
			}
			state.Unresolved[seq] = res.ClientMessageID
		}
		return put(b, streamSendKey(groupID, streamID), state)
	})
	if err != nil {
		return nil, err
	}
	return results, nil
}

// SettleStreamBatch 在单个事务内批量结算同一条流多个已定局包。幂等。
func (s *State) SettleStreamBatch(ctx context.Context, groupID, streamID string, outcome sdk.StreamPacketOutcome, envs []sdk.OutboundEnvelope) error {
	if len(envs) == 0 {
		return errors.New("stream batch envs must be non-empty")
	}
	if outcome != sdk.StreamPacketAccepted && outcome != sdk.StreamPacketBroken {
		return errors.New("unknown stream packet outcome")
	}
	for i := range envs {
		if envs[i].Stream == nil || envs[i].Stream.ID != streamID {
			return errors.New("stream envelope does not match the settled batch")
		}
	}
	return s.update(ctx, func(b *bolt.Bucket) error {
		state, e := loadStreamSendState(b, groupID, streamID)
		if e != nil {
			return e
		}
		if state == nil {
			return streamConflict("stream state was removed; refusing late settlement")
		}
		for i := range envs {
			env := envs[i]
			if env.Stream.Seq >= state.NextSeq {
				return streamConflict("stream packet was not allocated")
			}
			if err := saveOutbound(b, env); err != nil {
				return err
			}
			delete(state.Unresolved, env.Stream.Seq)
			switch outcome {
			case sdk.StreamPacketAccepted:
				if env.Stream.Phase == sdk.StreamPhaseEnd {
					state.Ended = true
				}
			case sdk.StreamPacketBroken:
				state.Broken = true
			}
		}
		return put(b, streamSendKey(groupID, streamID), state)
	})
}

func (s *State) LoadStreamSendState(ctx context.Context, groupID, streamID string) (v sdk.StreamSendState, ok bool, err error) {
	err = s.view(ctx, func(b *bolt.Bucket) error {
		var e error
		ok, e = read(b, streamSendKey(groupID, streamID), &v)
		return e
	})
	return
}
func (s *State) CleanupGroup(ctx context.Context, id string) error {
	return s.update(ctx, func(b *bolt.Bucket) error {
		if b.Get([]byte("durable-batch/group/"+id)) != nil {
			return &sdk.AGMessageError{Code: sdk.CodePersistenceUnknown, Message: "unresolved durable queue prevents partial group cleanup", GroupID: id}
		}
		var keys [][]byte
		err := b.ForEach(func(k, v []byte) error {
			remove := string(k) == "group/"+id || string(k) == "received/"+id || string(k) == "applied/"+id || bytes.HasPrefix(k, []byte("inbox/"+id+"/")) || bytes.HasPrefix(k, []byte("streamsend/"+id+"/"))
			if bytes.HasPrefix(k, []byte("outbound/")) {
				var e sdk.OutboundEnvelope
				if err := json.Unmarshal(v, &e); err != nil {
					return err
				}
				remove = e.GroupID == id
			}
			if remove {
				keys = append(keys, bytes.Clone(k))
			}
			return nil
		})
		if err != nil {
			return err
		}
		for _, k := range keys {
			if err = b.Delete(k); err != nil {
				return err
			}
		}
		var groups []sdk.VisibleGroup
		if _, err = read(b, "visible", &groups); err != nil {
			return err
		}
		filtered := groups[:0]
		for _, g := range groups {
			if g.GroupID != id {
				filtered = append(filtered, g)
			}
		}
		return put(b, "visible", filtered)
	})
}

var _ sdk.MessageStateStore = (*State)(nil)
var _ sdk.AtomicInstanceIDStore = (*State)(nil)
var _ sdk.AtomicStreamOutboxStore = (*State)(nil)
var _ sdk.AtomicStreamBatchOutboxStore = (*State)(nil)
var _ sdk.DirectoryStateStore = (*State)(nil)
