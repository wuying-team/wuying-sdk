package agmessage

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// 挂起首个回执，确保后续消息还没封批。
func holdFirstDurableReply(peer *batchPeer) (<-chan struct{}, func()) {
	started, release := make(chan struct{}), make(chan struct{})
	original := peer.peer.hooks[frameCall]
	var first, unblock sync.Once
	peer.peer.onFrame(frameCall, func(conn *fakeConn, message *frame) bool {
		if op, _ := message.text("operation"); op == durableBatchOperation {
			first.Do(func() { close(started); <-release })
		}
		return original(conn, message)
	})
	return started, func() { unblock.Do(func() { close(release) }) }
}

// 仅挂起入队提交后的返回，不持有存储锁，允许并发关闭。
type durableCommitGate struct {
	*batchMemoryStore
	committed chan struct{}
	release   chan struct{}
	once      sync.Once
}

func newDurableCommitGate() *durableCommitGate {
	return &durableCommitGate{batchMemoryStore: newBatchMemoryStore(), committed: make(chan struct{}), release: make(chan struct{})}
}

func (store *durableCommitGate) UpdateDurableBatch(ctx context.Context, fn func(DurableBatchTx) error) error {
	var added bool
	err := store.batchMemoryStore.UpdateDurableBatch(ctx, func(tx DurableBatchTx) error {
		if err := fn(tx); err != nil {
			return err
		}
		added = len(tx.(*batchMemoryTx).added) > 0
		return nil
	})
	if err == nil && added {
		store.once.Do(func() { close(store.committed); <-store.release })
	}
	return err
}

func TestDurableBatchLegacyRetryDoesNotRejectNeighboringSingles(t *testing.T) {
	peer := newBatchPeer(t)
	_, unblock := holdFirstDurableReply(peer)
	defer unblock()
	gate := newDurableCommitGate()
	client := newConfiguredBatchClient(t, peer, gate, func(cfg *Config) { cfg.AcceptTimeout = 5 * time.Second })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	group, other := durableBatchGroupID('a'), durableBatchGroupID('b')
	items := makeDurableItems("independent", 3)
	single := func(target string, index int) <-chan error {
		result := make(chan error, 1)
		go func() {
			_, err := client.PublishDurable(ctx, target, "", items[index].ClientMessageID, items[index].Data)
			result <- err
		}()
		return result
	}
	first := single(group, 0)
	select {
	case <-gate.committed:
	case <-ctx.Done():
		close(gate.release)
		t.Fatal(ctx.Err())
	}
	// 阻塞入队协程，固定同一自动合批窗口的三个独立调用。
	next := single(group, 1)
	batchEventually(t, func() bool { return len(client.batchSender.intake) == 1 })
	retry := single(group, 0)
	batchEventually(t, func() bool { return len(client.batchSender.intake) == 2 })
	unrelated := single(other, 2)
	batchEventually(t, func() bool { return len(client.batchSender.intake) == 3 })
	close(gate.release)
	batchEventually(t, func() bool { _, ok, _ := gate.LoadOutbound(ctx, items[2].ClientMessageID); return ok })
	unblock()
	for _, result := range []<-chan error{first, next, retry, unrelated} {
		if err := <-result; err != nil {
			t.Fatalf("自动聚合不应校验独立调用的先后顺序：%v", err)
		}
	}
}

func TestDurableBatchSharedCancellation(t *testing.T) {
	for _, scenario := range []struct {
		name                        string
		retrySingle, cancelOriginal bool
	}{
		{"批量重提取消", false, false},
		{"单条重提取消", true, false},
		{"原调用取消但单条仍在等", true, true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			peer := newBatchPeer(t)
			started, unblock := holdFirstDurableReply(peer)
			defer unblock()
			client := newConfiguredBatchClient(t, peer, newBatchMemoryStore(), func(cfg *Config) { cfg.AcceptTimeout = 4 * time.Second })
			group := durableBatchGroupID('a')
			ctx, stop := context.WithTimeout(context.Background(), 4*time.Second)
			defer stop()
			original, cancelOriginal := context.WithCancel(ctx)
			defer cancelOriginal()
			retry, cancelRetry := context.WithCancel(ctx)
			defer cancelRetry()
			items := makeDurableItems("shared", 33)
			last := items[32]
			first, second := make(chan error, 1), make(chan error, 1)
			go func() {
				result, err := client.PublishDurableBatch(original, group, "", items)
				if len(result.Items) != len(items) {
					first <- errors.New("原批次结果缺项")
					return
				}
				if err != nil {
					err = result.Items[32].Err
				}
				first <- err
			}()
			select {
			case <-started:
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			go func() {
				if scenario.retrySingle {
					_, err := client.PublishDurable(retry, group, "", last.ClientMessageID, last.Data)
					second <- err
					return
				}
				_, err := client.PublishDurableBatch(retry, group, "", items[32:])
				second <- err
			}()
			batchEventually(t, func() bool {
				sender := client.batchSender
				sender.waiterMu.Lock()
				defer sender.waiterMu.Unlock()
				return len(sender.waiters[last.ClientMessageID]) == 2
			})
			remaining, cancelled := first, second
			if scenario.cancelOriginal {
				cancelOriginal()
				remaining, cancelled = second, first
			} else {
				cancelRetry()
			}
			if err := <-cancelled; !isCode(err, CodePersistenceUnknown) {
				t.Fatalf("取消不能撤销共享记录：%v", err)
			}
			unblock()
			if err := <-remaining; err != nil {
				t.Fatalf("保留的调用未收到确认：%v", err)
			}
			requests := peer.snapshot()
			if len(requests) != 2 || len(requests[1].Items) != 1 || requests[1].Items[0].ClientMessageID != last.ClientMessageID {
				t.Fatal("共享项未按原顺序发送一次")
			}
		})
	}
}

func TestDurableBatchCloseAfterCommitKeepsRetryIDs(t *testing.T) {
	gate := newDurableCommitGate()
	peer := newBatchPeer(t)
	peer.hold = true
	client := newConfiguredBatchClient(t, peer, gate, nil)
	items := makeDurableItems("closing", 2)
	for index := range items {
		items[index].ClientMessageID = ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	done := make(chan BatchPublishResult, 1)
	go func() {
		result, _ := client.PublishDurableBatch(ctx, durableBatchGroupID('b'), "", items)
		done <- result
	}()
	select {
	case <-gate.committed:
	case <-ctx.Done():
		close(gate.release)
		t.Fatal(ctx.Err())
	}
	closed := make(chan struct{})
	go func() { _ = client.Close(); close(closed) }()
	var result BatchPublishResult
	select {
	case result = <-done:
	case <-ctx.Done():
		close(gate.release)
		t.Fatal(ctx.Err())
	}
	close(gate.release)
	<-closed
	if len(result.Items) != len(items) || len(gate.order) != len(items) {
		t.Fatal("提交后关闭丢失了消息 ID")
	}
	for index, item := range result.Items {
		var failure *AGMessageError
		if item.ClientMessageID != gate.order[index] || !errors.As(item.Err, &failure) || failure.Code != CodePersistenceUnknown || failure.Retry == nil || failure.Retry.ClientMessageID != item.ClientMessageID {
			t.Fatalf("第 %d 项缺少原始重试身份：%+v", index, item)
		}
	}
}

func TestDurableBatchConflictPreservesOriginalWaiter(t *testing.T) {
	peer := newBatchPeer(t)
	started, release := holdFirstDurableReply(peer)
	defer release()
	peer.reject = true
	client := newConfiguredBatchClient(t, peer, newBatchMemoryStore(), nil)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	items := makeDurableItems("same", 1)
	result := make(chan error, 1)
	go func() { _, err := client.PublishDurableBatch(ctx, durableBatchGroupID('a'), "", items); result <- err }()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if _, err := client.PublishDurableBatch(ctx, durableBatchGroupID('b'), "", items); !isCode(err, CodeMessageConflict) {
		t.Fatalf("跨群同 ID 应拒绝：%v", err)
	}
	release()
	select {
	case err := <-result:
		if !isCode(err, CodePersistenceUnknown) {
			t.Fatalf("原群未收到暂停结果：%v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("跨群冲突覆盖了原等待者")
	}
}
