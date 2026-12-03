package relay

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestRequestDiagnosticsEndToEndRetryKeepsWireBytes(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{peerKind: PeerKindDesktop})
	connectClient(t, receiver)
	events := make(chan RequestDiagnostic, 64)
	c, err := New(Config{URL: peer.wsURL(), PeerKind: PeerKindHuman, AllowInsecureLoopback: true,
		Diagnostics: func(e RequestDiagnostic) { events <- e }}, &staticProvider{cred: Credential{UserID: "human-A", PlatformID: 5, Token: "NEVER_LOG_TOKEN"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	connectClient(t, c)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	r, err := c.Send(ctx, SendOptions{RequestID: "timing-retry", TargetUserID: "peer-X", Data: json.RawMessage(`{"secret":"NEVER_LOG_BODY"}`)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = c.Retry(ctx, *r.RetryEnvelope); err != nil {
		t.Fatal(err)
	}
	var all []RequestDiagnostic
	for finishes := 0; finishes < 2; {
		e := receiveTiming(t, events)
		all = append(all, e)
		if e.Stage == "write_finished" {
			finishes++
		}
	}
	if len(all) != 8 {
		t.Fatalf("unexpected stages %+v", all)
	}
	for i, e := range all {
		if e.RequestID != "timing-retry" || e.SessionID == "" || e.Attempt != uint64(i/4+1) {
			t.Fatalf("bad identity %+v", e)
		}
	}
	raw, _ := json.Marshal(all)
	if strings.Contains(string(raw), "NEVER_LOG") {
		t.Fatal("secret leaked")
	}
	frames := peer.framesOfType(frameRequest)
	if len(frames) != 2 || string(frames[0].raw) != string(frames[1].raw) {
		t.Fatal("diagnostics changed retry wire bytes")
	}
}

// 由通道驱动慢写，不依赖外网；诊断必须反映真实写入串行和等待时间。
type timingConn struct {
	TransportConn
	entered chan string
	release chan error
}

func (c *timingConn) Write(ctx context.Context, b []byte) error {
	c.entered <- string(b)
	select {
	case err := <-c.release:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}
func receiveTiming(t *testing.T, ch <-chan RequestDiagnostic) RequestDiagnostic {
	t.Helper()
	select {
	case e := <-ch:
		return e
	case <-time.After(2 * time.Second):
		t.Fatal("missing timing")
		return RequestDiagnostic{}
	}
}
func TestRequestDiagnosticsRealWriterBoundary(t *testing.T) {
	events := make(chan RequestDiagnostic, 32)
	sink := newRequestDiagnosticSink(func(e RequestDiagnostic) { events <- e })
	defer sink.close()
	c := &timingConn{entered: make(chan string, 2), release: make(chan error, 2)}
	w := newFrameWriter(c, time.Second)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer w.close(nil)
	newTrace := func(id string) *requestWriteTrace {
		return &requestWriteTrace{sink: sink, created: time.Now(), event: RequestDiagnostic{RequestID: id, SessionID: "s1", Attempt: sink.attempt.Add(1)}}
	}
	a, b := newTrace("same-request"), newTrace("same-request")
	if a.event.Attempt == b.event.Attempt {
		t.Fatal("retry attempts reused")
	}
	if _, err := w.enqueueTraced([]byte("unchanged-1"), false, true, a); err != nil {
		t.Fatal(err)
	}
	go w.run(ctx)
	if got := <-c.entered; got != "unchanged-1" {
		t.Fatal(got)
	}
	if _, err := w.enqueueTraced([]byte("unchanged-2"), false, true, b); err != nil {
		t.Fatal(err)
	}
	// 第二条仍排队，开始写的只能是第一条。
	seen := []RequestDiagnostic{receiveTiming(t, events), receiveTiming(t, events), receiveTiming(t, events)}
	if seen[1].Stage != "write_started" || seen[1].Attempt != a.event.Attempt || seen[2].Stage != "enqueued" {
		t.Fatalf("unexpected order: %+v", seen)
	}
	time.Sleep(10 * time.Millisecond)
	c.release <- nil
	if got := <-c.entered; got != "unchanged-2" {
		t.Fatal(got)
	}
	finish, start := receiveTiming(t, events), receiveTiming(t, events)
	if finish.Stage != "write_finished" || finish.Failed || start.Stage != "write_started" || start.ElapsedUs < 10000 {
		t.Fatalf("bad write boundary: %+v %+v", finish, start)
	}
	c.release <- errors.New("NEVER_LOG_SECRET")
	if e := receiveTiming(t, events); e.Stage != "write_finished" || !e.Failed {
		t.Fatalf("bad failure: %+v", e)
	}
}

func TestRequestDiagnosticsSlowAndPanickingSinkDoesNotBlock(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	s := newRequestDiagnosticSink(func(RequestDiagnostic) { close(entered); <-release; panic("ignored") })
	s.emit(RequestDiagnostic{})
	<-entered
	for i := 0; i < 1000; i++ {
		s.emit(RequestDiagnostic{})
	}
	if len(s.queue) != 128 || s.dropped.Load() != 872 {
		t.Fatalf("unbounded diagnostics: len=%d dropped=%d", len(s.queue), s.dropped.Load())
	}
	s.close() // 不等待阻塞的日志回调。
	close(release)
}

func TestRequestDiagnosticsDroppedQueueAndDisabled(t *testing.T) {
	events := make(chan RequestDiagnostic, 8)
	s := newRequestDiagnosticSink(func(e RequestDiagnostic) { events <- e })
	defer s.close()
	w := newFrameWriter(nil, time.Second)
	trace := &requestWriteTrace{sink: s, created: time.Now()}
	_, err := w.enqueueTraced([]byte("body"), false, true, trace)
	if err != nil {
		t.Fatal(err)
	}
	w.close(nil)
	if receiveTiming(t, events).Stage != "enqueued" || receiveTiming(t, events).Stage != "dropped_before_write" {
		t.Fatal("missing dropped event")
	}
	if newRequestDiagnosticSink(nil) != nil {
		t.Fatal("disabled diagnostics allocated")
	}
}
