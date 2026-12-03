package agmessage

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// A transport lock is not a one-hour quota: all packet state lives in the
// AtomicStreamOutboxStore, including when an idle lock is reclaimed.
func TestStreamPublisherContinuesAfterIdleLockCapacity(t *testing.T) {
	p := newFakePeer(t)
	c := connectStreamClient(t, p, newMemStore())
	publish := func(stream, id, phase string) {
		t.Helper()
		if _, err := c.PublishStreamTransient(context.Background(), "agv_capacity", "", id,
			StreamSend{ID: stream, Phase: phase}, streamData(map[string]any{"n": id})); err != nil {
			t.Fatalf("publish %s: %v", id, err)
		}
	}
	publish("original", "original-start", StreamPhaseStart)
	for i := 0; i < 128; i++ {
		stream := fmt.Sprintf("stream-%d", i)
		publish(stream, stream+"-start", StreamPhaseStart)
		publish(stream, stream+"-end", StreamPhaseEnd)
	}
	publish("original", "original-delta", StreamPhaseDelta)
	publish("original", "original-end", StreamPhaseEnd)
	for i, id := range []string{"original-start", "original-delta", "original-end"} {
		frames := publishFramesFor(p, id)
		if len(frames) != 1 {
			t.Fatalf("%s frames=%d", id, len(frames))
		}
		meta := parseStreamMetaValue(frames[0].field("stream"))
		if meta == nil || meta.Seq != uint64(i+1) {
			t.Fatalf("%s sequence=%+v", id, meta)
		}
	}
	// Lock reclamation must not reopen a durable ended stream or fabricate a new seq.
	if _, err := c.PublishStreamTransient(context.Background(), "agv_capacity", "", "after-end",
		StreamSend{ID: "original", Phase: StreamPhaseDelta}, streamData(map[string]any{"n": 1})); !isCode(err, CodeConflict) {
		t.Fatalf("ended stream returned %v, want CONFLICT", err)
	}
}

func TestStreamSendLocksDoNotLimitCallerOwnedActiveStreams(t *testing.T) {
	locks := newStreamSendLocks(realClock{})
	var held []*streamSendLock
	defer func() {
		for _, e := range held {
			locks.release(e)
		}
	}()
	for i := 0; i < 128; i++ {
		e, err := locks.acquire(context.Background(), nil, "agv_capacity", fmt.Sprintf("held-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, e)
	}
	for _, e := range held {
		locks.release(e)
	}
	held = nil
	if n := trackedStreamLocks(locks); n != 0 {
		t.Fatalf("released calls retained %d locks", n)
	}
}

func TestStreamSendLocksPinQueuedSendersDuringCacheChurn(t *testing.T) {
	locks := newStreamSendLocks(realClock{})
	owner, err := locks.acquire(context.Background(), nil, "agv_capacity", "shared")
	if err != nil {
		t.Fatal(err)
	}
	ownerHeld := true
	finish := make(chan struct{})
	done := make(chan *AGMessageError, 1)
	entered := make(chan struct{})
	defer func() {
		if ownerHeld {
			locks.release(owner)
		}
		close(finish)
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("queued sender did not finish")
		}
	}()
	go func() {
		e, err := locks.acquire(context.Background(), nil, "agv_capacity", "shared")
		if err != nil {
			done <- err
			return
		}
		close(entered)
		<-finish
		locks.release(e)
		done <- nil
	}()
	if !waitFor(t, time.Second, func() bool {
		locks.mu.Lock()
		defer locks.mu.Unlock()
		return locks.locks["agv_capacity\x00shared"].refs == 2
	}) {
		t.Fatal("sender was not queued")
	}
	for i := 0; i < 192; i++ {
		e, err := locks.acquire(context.Background(), nil, "agv_capacity", fmt.Sprintf("churn-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		locks.release(e)
	}
	locks.mu.Lock()
	preserved := locks.locks["agv_capacity\x00shared"] == owner && owner.refs == 2
	size := len(locks.locks)
	locks.mu.Unlock()
	if !preserved || size != 1 {
		t.Fatalf("queued lock replaced or cache unbounded: preserved=%v size=%d", preserved, size)
	}
	select {
	case <-entered:
		t.Fatal("same-stream sender entered before owner released")
	default:
	}
	locks.release(owner)
	ownerHeld = false
	select {
	case <-entered:
	case err := <-done:
		t.Fatalf("queued sender failed: %v", err)
	case <-time.After(time.Second):
		t.Fatal("queued sender did not acquire original lock")
	}
}
