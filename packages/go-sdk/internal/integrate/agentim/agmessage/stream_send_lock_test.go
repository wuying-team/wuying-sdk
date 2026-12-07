package agmessage

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func trackedStreamLocks(l *streamSendLocks) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.locks)
}

func TestStreamLocksDoNotAccumulateHistoricalIDs(t *testing.T) {
	l := newStreamSendLocks(nil)
	for i := 0; i < 10000; i++ {
		entry, err := l.acquire(context.Background(), nil, "group", fmt.Sprint(i))
		if err != nil {
			t.Fatal(i, err)
		}
		l.release(entry)
	}
	if n := trackedStreamLocks(l); n != 0 {
		t.Fatalf("idle locks retained: %d", n)
	}
}

func TestStreamLocksSerializeWaitersAndReclaimSafely(t *testing.T) {
	l := newStreamSendLocks(nil)
	var inside atomic.Int32
	var wg sync.WaitGroup
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 100; j++ {
				e, err := l.acquire(ctx, nil, "group", "same-stream")
				if err != nil {
					t.Error(err)
					return
				}
				if inside.Add(1) != 1 {
					t.Error("same stream entered concurrently")
				}
				inside.Add(-1)
				l.release(e)
			}
		}()
	}
	wg.Wait()
	if n := trackedStreamLocks(l); n != 0 {
		t.Fatalf("waiters leaked %d locks", n)
	}
}

func TestStreamLockWaitCancelsWithoutRemovingHolder(t *testing.T) {
	l := newStreamSendLocks(nil)
	holder, err := l.acquire(context.Background(), nil, "group", "stream")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan *AGMessageError, 1)
	go func() { _, err := l.acquire(ctx, nil, "group", "stream"); done <- err }()
	if !waitFor(t, time.Second, func() bool { l.mu.Lock(); defer l.mu.Unlock(); return holder.refs == 2 }) {
		t.Fatal("waiter did not register")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancel cause: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("wait did not cancel")
	}
	l.mu.Lock()
	refs, same := holder.refs, l.locks[holder.key] == holder
	l.mu.Unlock()
	if refs != 1 || !same {
		t.Fatal("cancel removed the active holder")
	}
	other, err := l.acquire(context.Background(), nil, "other-group", "stream")
	if err != nil {
		t.Fatal(err)
	}
	l.release(other)
	l.release(holder)
	if n := trackedStreamLocks(l); n != 0 {
		t.Fatalf("locks leaked: %d", n)
	}
}

func TestStreamLockCancelReleaseRaceDoesNotSplitLock(t *testing.T) {
	l := newStreamSendLocks(nil)
	for i := 0; i < 200; i++ {
		holder, err := l.acquire(context.Background(), nil, "group", "stream")
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() {
			defer close(done)
			e, err := l.acquire(ctx, nil, "group", "stream")
			if err == nil {
				l.release(e)
			}
		}()
		cancel()
		l.release(holder)
		<-done
		if n := trackedStreamLocks(l); n != 0 {
			t.Fatalf("cancel/release race leaked %d locks", n)
		}
	}
}

func TestStreamPublishTenThousandShortStreams(t *testing.T) {
	peer := newFakePeer(t)
	c := connectStreamClient(t, peer, newMemStore())
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for i := 0; i < 10000; i++ {
		id := fmt.Sprintf("short-%d", i)
		for _, phase := range []string{StreamPhaseStart, StreamPhaseEnd} {
			receipt, err := c.PublishStreamTransient(ctx, "agv_many", "", id+"-"+phase, StreamSend{ID: id, Phase: phase}, streamData(map[string]any{"i": i, "phase": phase}))
			if err != nil || receipt.State != PublishStateAccepted {
				t.Fatalf("stream=%d phase=%s receipt=%+v err=%v", i, phase, receipt, err)
			}
		}
		if n := trackedStreamLocks(c.streams); n != 0 {
			t.Fatalf("stream %d retained %d idle locks", i, n)
		}
	}
	if n := peer.frameCount(framePublish); n != 20000 {
		t.Fatalf("publishes=%d", n)
	}
}

func TestStreamPublishWaitingCancellationAndOtherGroupProgress(t *testing.T) {
	peer := newFakePeer(t)
	st := newMemStore()
	c := connectStreamClient(t, peer, st)
	first := make(chan *frame, 1)
	peer.onFrame(framePublish, func(_ *fakeConn, f *frame) bool {
		id, _ := f.text("clientMessageId")
		if id == "held-start" {
			first <- f
			return true
		}
		return false
	})
	started := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), "agv_wait", "", "held-start", StreamSend{ID: "same", Phase: StreamPhaseStart}, streamData(map[string]any{"n": 1}))
		started <- err
	}()
	var frame *frame
	select {
	case frame = <-first:
	case <-time.After(time.Second):
		t.Fatal("start not sent")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	_, err := c.PublishStreamTransient(ctx, "agv_wait", "", "cancelled-delta", StreamSend{ID: "same", Phase: StreamPhaseDelta}, streamData(map[string]any{"n": 2}))
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("wait ignored deadline: %v", err)
	}
	if _, found, _ := st.LoadOutbound(context.Background(), "cancelled-delta"); found {
		t.Fatal("cancelled waiter froze outbound/sequence")
	}
	// An unrelated group can publish while the original stream is held.
	if _, err := c.PublishStreamTransient(context.Background(), "agv_other", "", "other-start", StreamSend{ID: "same", Phase: StreamPhaseStart}, streamData(map[string]any{"n": 1})); err != nil {
		t.Fatal(err)
	}
	fid, _ := frame.text("frameId")
	peer.lastConn().send(publishResultFrame(fid, "agv_wait", "agc_wait", "held-start", "server-start", DeliveryClassTransient, nil, false, "accepted", parseStreamMetaValue(frame.field("stream"))))
	if err := <-started; err != nil {
		t.Fatal(err)
	}
	for _, packet := range []struct{ id, phase string }{{"good-delta", StreamPhaseDelta}, {"good-end", StreamPhaseEnd}} {
		if _, err := c.PublishStreamTransient(context.Background(), "agv_wait", "", packet.id, StreamSend{ID: "same", Phase: packet.phase}, streamData(map[string]any{"n": packet.id})); err != nil {
			t.Fatal(err)
		}
	}
	packets := publishFramesFor(peer, "good-end")
	if len(packets) != 1 || parseStreamMetaValue(packets[0].field("stream")).Seq != 3 {
		t.Fatal("cancelled waiter consumed a sequence")
	}
	if n := trackedStreamLocks(c.streams); n != 0 {
		t.Fatalf("locks leaked: %d", n)
	}
}

func TestStreamPublishConnectionCloseWakesQueuedWaiters(t *testing.T) {
	peer := newFakePeer(t)
	st := newMemStore()
	c := connectStreamClient(t, peer, st)
	sent := make(chan struct{}, 1)
	peer.onFrame(framePublish, func(_ *fakeConn, f *frame) bool { sent <- struct{}{}; return true })
	first := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), "agv_close", "", "held", StreamSend{ID: "stream", Phase: StreamPhaseStart}, streamData(map[string]any{"n": 1}))
		first <- err
	}()
	select {
	case <-sent:
	case <-time.After(time.Second):
		t.Fatal("start not sent")
	}
	queued := make(chan error, 1)
	go func() {
		_, err := c.PublishStreamTransient(context.Background(), "agv_close", "", "queued", StreamSend{ID: "stream", Phase: StreamPhaseDelta}, streamData(map[string]any{"n": 2}))
		queued <- err
	}()
	if !waitFor(t, time.Second, func() bool {
		c.streams.mu.Lock()
		defer c.streams.mu.Unlock()
		for _, e := range c.streams.locks {
			return e.refs == 2
		}
		return false
	}) {
		t.Fatal("waiter not registered")
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	for _, done := range []chan error{first, queued} {
		select {
		case err := <-done:
			if err == nil {
				t.Fatal("closed publish succeeded")
			}
		case <-time.After(time.Second):
			t.Fatal("Close left waiter blocked")
		}
	}
	if _, found, _ := st.LoadOutbound(context.Background(), "queued"); found {
		t.Fatal("closed waiter froze a new packet")
	}
	if n := trackedStreamLocks(c.streams); n != 0 {
		t.Fatalf("locks leaked: %d", n)
	}
}

// Actual in-flight backpressure must not turn a never-sent stream into a
// permanently broken one after the historical lock quota is removed.
func TestStreamPublishOutstandingCapacityKeepsFrozenPacketRetryable(t *testing.T) {
	for _, generated := range []bool{false, true} {
		t.Run(fmt.Sprint("generatedID=", generated), func(t *testing.T) { testStreamPublishOutstandingCapacity(t, generated) })
	}
}

func testStreamPublishOutstandingCapacity(t *testing.T, generated bool) {
	peer := newFakePeer(t)
	st := newMemStore()
	cfg := streamConfig(peer, st)
	cfg.AcceptTimeout = 30 * time.Second
	c := newTestClient(t, peer, st, &cfg)
	connectTestClient(t, c)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	held := make(chan *frame, MaxOutstandingPerConn)
	peer.onFrame(framePublish, func(_ *fakeConn, f *frame) bool {
		id, _ := f.text("clientMessageId")
		if strings.HasPrefix(id, "capacity-held-") {
			held <- f
			return true
		}
		return false
	})
	completed := make(chan error, MaxOutstandingPerConn)
	for i := 0; i < MaxOutstandingPerConn; i++ {
		id := fmt.Sprintf("capacity-held-%d", i)
		go func() {
			_, err := c.PublishStreamTransient(ctx, "agv_capacity", "", id, StreamSend{ID: id, Phase: StreamPhaseStart}, streamData(map[string]any{"n": id}))
			completed <- err
		}()
	}
	frames := make([]*frame, 0, MaxOutstandingPerConn)
	for len(frames) < MaxOutstandingPerConn {
		select {
		case f := <-held:
			frames = append(frames, f)
		case <-ctx.Done():
			t.Fatal("did not fill network pending budget")
		}
	}
	data := streamData(map[string]any{"n": "overflow"})
	requestedID := "overflow-start"
	if generated {
		requestedID = ""
	}
	_, err := c.PublishStreamTransient(ctx, "agv_capacity", "", requestedID, StreamSend{ID: "overflow", Phase: StreamPhaseStart}, data)
	if !isCode(err, CodeOverloaded) {
		t.Fatalf("capacity returned %v, want retryable OVERLOADED", err)
	}
	var capacityErr *AGMessageError
	if !errors.As(err, &capacityErr) || capacityErr.ClientMessageID == "" || capacityErr.Retry == nil {
		t.Fatalf("capacity error lost generated identity/retry: %+v", err)
	}
	overflowID := capacityErr.ClientMessageID
	if requestedID != "" && overflowID != requestedID {
		t.Fatal("explicit identity changed")
	}
	if capacityErr.Retry.ClientMessageID != overflowID {
		t.Fatal("retry identity differs from error")
	}

	if n := len(publishFramesFor(peer, overflowID)); n != 0 {
		t.Fatalf("rejected packet reached wire %d times", n)
	}
	before, ok, err := st.LoadOutbound(ctx, overflowID)
	if err != nil || !ok || before.Stream == nil {
		t.Fatalf("missing frozen packet: %v", err)
	}
	frozen := *before.Stream
	state, ok, err := st.LoadStreamSendState(ctx, "agv_capacity", "overflow")
	if err != nil || !ok || state.Broken || state.Ended || state.NextSeq != 2 || len(state.Unresolved) != 1 || state.Unresolved[1] != overflowID {
		t.Fatalf("local capacity broke stream or lost retry identity: %+v %v", state, err)
	}
	for _, f := range frames {
		fid, _ := f.text("frameId")
		id, _ := f.text("clientMessageId")
		peer.lastConn().send(publishResultFrame(fid, "agv_capacity", "agc_capacity", id, "server-"+id, DeliveryClassTransient, nil, false, "accepted", parseStreamMetaValue(f.field("stream"))))
	}
	for range frames {
		select {
		case err := <-completed:
			if err != nil {
				t.Fatal(err)
			}
		case <-ctx.Done():
			t.Fatal("held sends did not settle")
		}
	}
	receipt, err := c.RetryPublish(ctx, capacityErr.Retry)
	if err != nil || receipt.State != PublishStateAccepted {
		t.Fatalf("original ID retry failed: %+v %v", receipt, err)
	}
	sent := publishFramesFor(peer, overflowID)
	if len(sent) != 1 || *parseStreamMetaValue(sent[0].field("stream")) != frozen {
		t.Fatal("retry changed frozen metadata or duplicated packet")
	}
	if _, err := c.PublishStreamTransient(ctx, "agv_capacity", "", "overflow-end", StreamSend{ID: "overflow", Phase: StreamPhaseEnd}, data); err != nil {
		t.Fatal(err)
	}
	state, _, err = st.LoadStreamSendState(ctx, "agv_capacity", "overflow")
	if err != nil || !state.Ended || state.Broken || state.NextSeq != 3 || len(state.Unresolved) != 0 {
		t.Fatalf("retried stream did not finish: %+v %v", state, err)
	}
}
