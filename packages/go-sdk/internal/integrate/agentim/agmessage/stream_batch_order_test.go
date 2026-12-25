package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

// 在分配序号前暂停指定的包，让并发调用稳定地进入同一发送队列。
type pausedStreamStore struct {
	*memStore
	entered chan string
	resume  chan struct{}
}

func (store *pausedStreamStore) BeginStreamBatch(ctx context.Context, group string, envs []OutboundEnvelope, sends []StreamSend, issued int64) ([]OutboundEnvelope, error) {
	id := envs[0].ClientMessageID
	if id == "hold-d-001" || id == "front-d-001" {
		store.entered <- id
		select {
		case <-store.resume:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return store.memStore.BeginStreamBatch(ctx, group, envs, sends, issued)
}

func (store *pausedStreamStore) waitBegin(t *testing.T, want string) {
	t.Helper()
	select {
	case id := <-store.entered:
		if id != want {
			t.Fatalf("进入存储的消息为 %s，期望 %s", id, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("等待 %s 分配序号超时", want)
	}
}

func TestPublishStreamBatchCallIsolation(t *testing.T) {
	group, stream := durableBatchGroupID('c'), "call-isolation"
	start := makeStreamItems("hold", 1, false)
	type submitBatch func(context.Context, []StreamPublishItem, int) <-chan BatchPublishResult

	setup := func(t *testing.T) (context.Context, *pausedStreamStore, submitBatch) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		t.Cleanup(cancel)
		store := &pausedStreamStore{newMemStore(), make(chan string, 2), make(chan struct{}, 2)}
		client := connectStreamBatchClient(t, newFakePeer(t), store, func(conn *fakeConn, _ string, frameID string, request json.RawMessage) {
			acceptStreamBatchReply(t, conn, frameID, request)
		})
		if _, err := client.PublishStreamBatch(ctx, group, "", stream, start[:1]); err != nil {
			t.Fatal(err)
		}
		submit := func(callCtx context.Context, items []StreamPublishItem, pending int) <-chan BatchPublishResult {
			t.Helper()
			done := make(chan BatchPublishResult, 1)
			go func() {
				result, _ := client.PublishStreamBatch(callCtx, group, "", stream, items)
				done <- result
			}()
			if pending > 0 && !waitFor(t, 2*time.Second, func() bool {
				client.streamBatch.mu.Lock()
				defer client.streamBatch.mu.Unlock()
				lane := client.streamBatch.lanes[group+"\x00"+stream]
				return lane != nil && len(lane.pending) == pending
			}) {
				t.Fatalf("未观察到 %d 个待发包", pending)
			}
			return done
		}
		inFlight := submit(ctx, start[1:], 0)
		t.Cleanup(func() {
			close(store.resume)
			if result := <-inFlight; result.ConfirmedPrefix != 1 {
				t.Errorf("在途包未确认 %+v", result)
			}
		})
		store.waitBegin(t, "hold-d-001")
		return ctx, store, submit
	}

	t.Run("conflict_before_split_batch", func(t *testing.T) {
		ctx, store, submit := setup(t)
		// 前一个调用复用 start 的 ID 发送 delta，不能连带截掉后一个调用的前 31 项。
		conflict := makeStreamItems("invalid", 1, false)[1:]
		conflict[0].ClientMessageID = start[0].ClientMessageID
		invalid := submit(ctx, conflict, 1)
		items := makeStreamItems("valid", 33, false)[1:]
		valid := submit(ctx, items, 1+len(items))
		store.resume <- struct{}{}
		if result := <-invalid; len(result.Items) != 1 || !isCode(result.Items[0].Err, CodeMessageConflict) {
			t.Fatalf("预期 ID 冲突，得到 %+v", result)
		}
		if result := <-valid; result.ConfirmedPrefix != 33 {
			t.Fatalf("独立批次只确认了 %d/33", result.ConfirmedPrefix)
		}
		for index, item := range items {
			env, ok, err := store.LoadOutbound(ctx, item.ClientMessageID)
			if err != nil || !ok || env.Stream == nil || env.Stream.Seq != uint64(index+3) {
				t.Fatalf("前两个包已确认，%s 应占序号 %d，实际为 %+v，错误=%v", item.ClientMessageID, index+3, env.Stream, err)
			}
		}
	})
	t.Run("cancel_before_allocation", func(t *testing.T) {
		ctx, store, submit := setup(t)
		front := submit(ctx, makeStreamItems("front", 1, false)[1:], 1)
		queuedCtx, stop := context.WithCancel(ctx)
		defer stop()
		tail := makeStreamItems("tail", 1, false)[1:]
		queued := submit(queuedCtx, tail, 2)
		store.resume <- struct{}{}
		store.waitBegin(t, "front-d-001")
		stop()
		result := <-queued
		store.resume <- struct{}{}
		if len(result.Items) != 1 || !errors.Is(result.Items[0].Err, context.Canceled) {
			t.Fatalf("取消结果异常 %+v", result)
		}
		if first := <-front; first.ConfirmedPrefix != 1 {
			t.Fatalf("取消影响了前一个调用 %+v", first)
		}
		if _, ok, err := store.LoadOutbound(ctx, tail[0].ClientMessageID); err != nil || ok {
			t.Fatalf("取消后仍分配了待发包或读取失败，存在=%v 错误=%v", ok, err)
		}
	})
	t.Run("cancel_accepted_replay", func(t *testing.T) {
		ctx, store, submit := setup(t)
		replayCtx, stop := context.WithCancel(ctx)
		defer stop()
		replay := submit(replayCtx, start[:1], 1)
		stop()
		result := <-replay
		store.resume <- struct{}{}
		if len(result.Items) != 1 || result.Items[0].Receipt.State == PublishStateNotAccepted {
			t.Fatalf("已确认的消息被误判为未受理 %+v", result)
		}
		if result.ConfirmedPrefix != 1 {
			streamRetryHandle(t, result.Items[0], CodePersistenceUnknown)
		}
		if env, ok, err := store.LoadOutbound(ctx, start[0].ClientMessageID); err != nil || !ok || !env.Accepted {
			t.Fatalf("取消重放后状态回退，存在=%v 受理=%v 错误=%v", ok, env.Accepted, err)
		}
	})
}

func streamRetryHandle(t *testing.T, item PublishItemResult, code ErrorCode) *PublishRetry {
	t.Helper()
	var detail *AGMessageError
	if !errors.As(item.Err, &detail) || detail.Code != code || detail.Retry == nil || detail.Retry.ClientMessageID != item.ClientMessageID {
		t.Fatalf("缺少与原消息对应的 %s 重试句柄 %+v", code, item)
	}
	return detail.Retry
}

func TestPublishStreamBatchRejectsMismatchedReceipt(t *testing.T) {
	for _, field := range []string{"groupId", "conversationId", "streamId", "phase", "seq", "clientMessageId", "serverMessageId"} {
		t.Run(field, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			group, stream := durableBatchGroupID('b'), "mismatched-receipt"
			store := newMemStore()
			items := makeStreamItems("part", 1, true)
			var calls atomic.Int32
			client := connectStreamBatchClient(t, newFakePeer(t), store, func(conn *fakeConn, op, frameID string, request json.RawMessage) {
				if calls.Add(1) > 1 {
					acceptStreamBatchReply(t, conn, frameID, request)
					return
				}
				// 仅破坏一处，末尾 end 仍然匹配，避免提前关闭导致中间包无法重试。
				receipts := []map[string]string{
					{"clientMessageId": "part-start", "serverMessageId": "sm-1", "seq": "1", "phase": "start"},
					{"clientMessageId": "part-d-001", "serverMessageId": "sm-2", "seq": "2", "phase": "delta"},
					{"clientMessageId": "part-end", "serverMessageId": "sm-3", "seq": "3", "phase": "end"},
				}
				reply := map[string]any{"groupId": group, "conversationId": ConversationIDPrefix + group[len(GroupIDPrefix):], "streamId": stream, "state": "accepted", "items": receipts}
				switch field {
				case "groupId", "conversationId", "streamId":
					reply[field] = "wrong-route"
				case "clientMessageId":
					receipts[1][field] = "another-message"
				case "phase":
					receipts[1][field] = "start"
				case "seq":
					receipts[1][field] = "99"
				case "serverMessageId":
					receipts[1][field] = ""
				}
				conn.send(callResultFrame(frameID, op, jsonData(reply)))
			})
			result, err := client.PublishStreamBatch(ctx, group, "", stream, items)
			if err == nil || result.ConfirmedPrefix != 0 || len(result.Items) != len(items) {
				t.Fatalf("异常回执被部分确认，已确认=%d 项数=%d 错误=%v", result.ConfirmedPrefix, len(result.Items), err)
			}
			state, ok, err := store.LoadStreamSendState(ctx, group, stream)
			if err != nil || !ok || state.Ended || state.Broken || len(state.Unresolved) != len(items) {
				t.Fatalf("异常回执改变了流的结算状态 %+v %v", state, err)
			}
			// 后续包即使已持有重试句柄，也必须等未决的前缀先恢复。
			last := streamRetryHandle(t, result.Items[2], CodePersistenceUnknown)
			if _, err := client.RetryPublish(ctx, last); err == nil || calls.Load() != 1 {
				t.Fatalf("end 越过未决的前缀，错误=%v 请求数=%d", err, calls.Load())
			}
			for _, item := range result.Items {
				handle := streamRetryHandle(t, item, CodePersistenceUnknown)
				if receipt, err := client.RetryPublish(ctx, handle); err != nil || receipt.ClientMessageID != item.ClientMessageID || receipt.State != PublishStateAccepted {
					t.Fatalf("重试 %s 未确认 %+v %v", item.ClientMessageID, receipt, err)
				}
			}
			state, ok, err = store.LoadStreamSendState(ctx, group, stream)
			if err != nil || !ok || !state.Ended || len(state.Unresolved) != 0 || state.NextSeq != 4 {
				t.Fatalf("原包重试后流未正常结束 %+v %v", state, err)
			}
		})
	}
}

func TestPublishStreamBatchMustRetryOverloadedPacketFirst(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	group, stream := durableBatchGroupID('a'), "retry-first"
	store := newMemStore()
	var calls atomic.Int32
	client := connectStreamBatchClient(t, newFakePeer(t), store, func(conn *fakeConn, _ string, frameID string, request json.RawMessage) {
		if calls.Add(1) == 2 {
			conn.send(errorFrame(frameID, string(CodeOverloaded), "busy", true, ""))
			return
		}
		acceptStreamBatchReply(t, conn, frameID, request)
	})
	items := makeStreamItems("order", 2, false)
	publish := func(index int) (BatchPublishResult, error) {
		return client.PublishStreamBatch(ctx, group, "", stream, items[index:index+1])
	}
	if _, err := publish(0); err != nil {
		t.Fatal(err)
	}
	overloaded, err := publish(1)
	if err == nil || overloaded.ConfirmedPrefix != 0 || len(overloaded.Items) != 1 {
		t.Fatalf("过载结果异常 %+v %v", overloaded, err)
	}
	retry := streamRetryHandle(t, overloaded.Items[0], CodeOverloaded)
	if result, err := publish(2); err == nil || result.ConfirmedPrefix != 0 || calls.Load() != 2 {
		t.Fatalf("新包越过未决序号 2，结果=%+v 错误=%v 请求数=%d", result, err, calls.Load())
	}
	// 混用旧单条入口也不能绕过前一批的未决序号。
	if _, err := client.PublishStreamTransient(ctx, group, "", items[2].ClientMessageID, StreamSend{ID: stream, Phase: items[2].Phase}, items[2].Data); err == nil || calls.Load() != 2 {
		t.Fatalf("单条续发越过未决序号 2，错误=%v 请求数=%d", err, calls.Load())
	}
	state, ok, err := store.LoadStreamSendState(ctx, group, stream)
	if err != nil || !ok || state.NextSeq != 3 || state.Unresolved[2] != retry.ClientMessageID {
		t.Fatalf("未决包被覆盖或提前分配新序号 %+v %v", state, err)
	}
	if receipt, err := client.RetryPublish(ctx, retry); err != nil || receipt.State != PublishStateAccepted {
		t.Fatalf("原包重试失败 %+v %v", receipt, err)
	}
	if result, err := publish(2); err != nil || result.ConfirmedPrefix != 1 {
		t.Fatalf("重试后新包未确认 %+v %v", result, err)
	}
	state, ok, err = store.LoadStreamSendState(ctx, group, stream)
	if err != nil || !ok || state.NextSeq != 4 || len(state.Unresolved) != 0 {
		t.Fatalf("重试后序号不连续 %+v %v", state, err)
	}
}
