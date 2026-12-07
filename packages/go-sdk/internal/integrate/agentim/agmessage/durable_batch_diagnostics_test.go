package agmessage

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type diagnosticDelayStore struct{ *batchMemoryStore }

func (s diagnosticDelayStore) UpdateDurableBatch(ctx context.Context, fn func(DurableBatchTx) error) error {
	// 受控本地事务延迟必须记入enqueue/settle，而不能被当成网络时间。
	time.Sleep(20 * time.Millisecond)
	return s.batchMemoryStore.UpdateDurableBatch(ctx, fn)
}

type diagnosticDialer struct{ base TransportDialer }

func (d diagnosticDialer) DialTransport(ctx context.Context, url string, h http.Header) (TransportConn, error) {
	c, err := d.base.DialTransport(ctx, url, h)
	if err != nil {
		return nil, err
	}
	return diagnosticConn{c}, nil
}

type diagnosticConn struct{ TransportConn }

func (c diagnosticConn) Write(ctx context.Context, data []byte) error {
	err := c.TransportConn.Write(ctx, data)
	if bytes.Contains(data, []byte(durableBatchOperation)) {
		time.Sleep(25 * time.Millisecond)
	}
	return err
}

func TestDurableBatchDiagnosticsSeparatesReplyFromLocalSettle(t *testing.T) {
	p := newBatchPeer(t)
	s := diagnosticDelayStore{newBatchMemoryStore()}
	events := make(chan DurableBatchDiagnostic, 8)
	cfg := testConfig(p.peer, s)
	cfg.Role, cfg.ReceiveMode = RoleMachine, ReceivePublishOnly
	cfg.Dialer = diagnosticDialer{&productionDialer{writeTimeout: time.Second}}
	cfg.DurableBatch = &DurableBatchConfig{Enabled: true, Diagnostics: func(e DurableBatchDiagnostic) { events <- e }}
	c, err := New(cfg, &staticProvider{cred: Credential{Token: "NEVER_LOG_TOKEN"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err = c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	group := "agv_" + strings.Repeat("a", 64)
	r, err := c.PublishDurable(ctx, group, "", "diag-message", json.RawMessage(`{"type":"x","private":"NEVER_LOG_CONTENT"}`))
	if err != nil || r.State != PublishStateAccepted {
		t.Fatal(r, err)
	}
	var attempt, publish DurableBatchDiagnostic
	for i := 0; i < 2; i++ {
		select {
		case e := <-events:
			if e.Stage == "attempt" {
				attempt = e
			} else {
				publish = e
			}
		case <-ctx.Done():
			t.Fatal("missing diagnostic")
		}
	}
	if attempt.BatchID == "" || attempt.FrameID == "" || attempt.GroupID != group || attempt.Attempt != 1 || attempt.Result != "accepted" || attempt.Items != 1 || len(attempt.ClientMessageIDs) != 1 || attempt.ClientMessageIDs[0] != "diag-message" {
		t.Fatal(attempt)
	}
	if attempt.SettleUs < 19000 || attempt.SettleWaitCommitUs < 19000 || attempt.SettleBodyUs < 0 || attempt.WriteUs < 24000 || !attempt.ReplyBeforeWriteDone || attempt.SocketRoundTripUs < 0 || attempt.ReplyReceivedAtMs == 0 || attempt.TotalUs < attempt.SettleUs {
		t.Fatal("timing stages mixed", attempt)
	}
	if publish.ClientMessageID != "diag-message" || publish.EnqueueUs < 19000 || publish.AcceptedWaitUs < attempt.SettleUs || publish.Result != "accepted" {
		t.Fatal(publish)
	}
	t.Logf("controlled local delay only: enqueueUs=%d writeUs=%d socketRoundTripUs=%d replyDecodeUs=%d settleUs=%d settleWaitCommitUs=%d overlap=%v", publish.EnqueueUs, attempt.WriteUs, attempt.SocketRoundTripUs, attempt.ReplyDecodeUs, attempt.SettleUs, attempt.SettleWaitCommitUs, attempt.ReplyBeforeWriteDone)
	raw, _ := json.Marshal([]DurableBatchDiagnostic{attempt, publish})
	if bytes.Contains(raw, []byte("NEVER_LOG_")) {
		t.Fatal("diagnostic leaked payload/token")
	}
	if len(p.snapshot()) != 1 {
		t.Fatal("diagnostic changed batching/retries")
	}
}

func TestDurableBatchDiagnosticSinkBoundedAndPanicSafe(t *testing.T) {
	if newBatchDiagnosticSink(nil) != nil {
		t.Fatal("disabled diagnostics allocated a sink")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	s := newBatchDiagnosticSink(func(DurableBatchDiagnostic) { close(entered); <-release })
	go func() { defer close(done); s.run(ctx) }()
	s.emit(DurableBatchDiagnostic{})
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("observer not started")
	}
	for i := 0; i < 10000; i++ {
		s.emit(DurableBatchDiagnostic{})
	}
	if s.dropped.Load() == 0 || len(s.queue) != 128 {
		t.Fatal("diagnostic queue is not bounded")
	}
	cancel()
	close(release)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("sink did not exit")
	}
	ctx2, stop := context.WithCancel(context.Background())
	defer stop()
	var called atomic.Int64
	s2 := newBatchDiagnosticSink(func(DurableBatchDiagnostic) { called.Add(1); panic("private observer panic") })
	done2 := make(chan struct{})
	go func() { defer close(done2); s2.run(ctx2) }()
	s2.emit(DurableBatchDiagnostic{})
	s2.emit(DurableBatchDiagnostic{})
	batchEventually(t, func() bool { return called.Load() == 2 })
	stop()
	<-done2
}

func TestDurableBatchSlowDiagnosticsDoesNotBlockPublishing(t *testing.T) {
	p := newBatchPeer(t)
	s := newBatchMemoryStore()
	blocked := make(chan struct{})
	cfg := testConfig(p.peer, s)
	cfg.Role, cfg.ReceiveMode = RoleMachine, ReceivePublishOnly
	cfg.DurableBatch = &DurableBatchConfig{Enabled: true, Diagnostics: func(DurableBatchDiagnostic) { <-blocked }}
	c, err := New(cfg, &staticProvider{cred: Credential{Token: "private-token"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	defer close(blocked)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err = c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"slow-log-1", "slow-log-2", "slow-log-3"} {
		if _, err = c.PublishDurable(ctx, "agv_"+strings.Repeat("a", 64), "", id, json.RawMessage(`{"type":"x"}`)); err != nil {
			t.Fatal("log callback blocked business", err)
		}
	}
	if len(p.snapshot()) != 3 {
		t.Fatal("unexpected retransmission")
	}
}
