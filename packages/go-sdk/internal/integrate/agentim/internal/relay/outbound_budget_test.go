package relay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

// ACK 后仍有大量业务等待，后续同连接发送必须继续；取消后预算完全归还。
func TestAdmissionACKDoesNotWaitForBusinessResponse(t *testing.T) {
	p := newFakePeer(t)
	p.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("requestId")
		now := p.serverNow()
		fc.sendBytes(ackFrame(id, "g", now, now+60000, false))
		return true
	})
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var wg sync.WaitGroup
	for i := 0; i < 160; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := c.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: fmt.Sprintf("held-%d", i), TargetUserID: "slow", Data: json.RawMessage(`{"x":1}`)}, Timeout: 30 * time.Second})
			if !isRelayErrorCode(err, CodeCancelled) {
				t.Errorf("request: %v", err)
			}
		}(i)
		if !waitFor(t, time.Second, func() bool { s := c.OutboundSnapshot(); return s.ReplyWaiters == i+1 && s.PendingSyncAdmission == 0 }) {
			t.Fatalf("ACK did not free admission at %d: %+v", i, c.OutboundSnapshot())
		}
	}
	if c.OutboundSnapshot().ReplyWaiters != 160 {
		t.Fatal("业务等待被提前删除")
	}
	cancel()
	wg.Wait()
	s := c.OutboundSnapshot()
	if s.ReplyWaiters != 0 || s.RetainedReplyBytes != 0 || s.PendingSyncAdmission != 0 {
		t.Fatal(s)
	}
}
func isRelayErrorCode(err error, code ErrorCode) bool {
	var e *RelayError
	return errors.As(err, &e) && e.Code == code
}

// 不回 ACK 仍限制64；重复 ACK 不会多归还，收到 ACK 后只增加一个可用位置。
func TestUnacknowledgedWindowRemainsBounded(t *testing.T) {
	p := newFakePeer(t)
	p.onFrame(frameRequest, func(*fakeConn, *frame) bool { return true })
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	defer func() { cancel(); wg.Wait() }()
	launch := func(id string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = c.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: id, TargetUserID: "peer", Data: json.RawMessage(`1`)}, Timeout: 30 * time.Second})
		}()
	}
	for i := 0; i < 64; i++ {
		launch(fmt.Sprintf("pending-%d", i))
	}
	if !waitFor(t, time.Second, func() bool { return c.OutboundSnapshot().PendingSyncAdmission == 64 && p.count(frameRequest) == 64 }) {
		t.Fatal(c.OutboundSnapshot())
	}
	_, err := c.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: "blocked", TargetUserID: "peer", Data: json.RawMessage(`1`)}})
	assertRelayCode(t, err, CodeBusy)
	now := p.serverNow()
	p.lastConn().sendBytes(ackFrame("pending-0", "g", now, now+60000, false))
	p.lastConn().sendBytes(ackFrame("pending-0", "g", now, now+60000, false))
	if !waitFor(t, time.Second, func() bool { return c.OutboundSnapshot().PendingSyncAdmission == 63 }) {
		t.Fatal(c.OutboundSnapshot())
	}
	launch("after-ack")
	if !waitFor(t, time.Second, func() bool { return p.count(frameRequest) == 65 }) {
		t.Fatal("ACK没有释放位置")
	}
	if c.OutboundSnapshot().ReplyWaiters != 65 {
		t.Fatal("回包关联不独立")
	}
}

func TestReplyBudgetsAreTargetScopedAndGenerationSafe(t *testing.T) {
	c := &Client{}
	old, next := &activeConn{}, &activeConn{}
	held := make([]*outbound, 0, MaxReplyWaitersPerTarget)
	for i := 0; i < MaxReplyWaitersPerTarget; i++ {
		o := &outbound{mode: ModeSync, envelope: RetryEnvelope{TargetUserID: "slow", Data: json.RawMessage(`1`)}}
		if err := c.reserveOutboundLocked(old, o); err != nil {
			t.Fatal(err)
		}
		c.releaseAdmissionLocked(o)
		held = append(held, o)
	}
	blocked := &outbound{mode: ModeSync, envelope: RetryEnvelope{TargetUserID: "slow"}}
	if e := c.reserveOutboundLocked(next, blocked); e == nil || e.Code != CodeBusy {
		t.Fatal(e)
	}
	healthy := &outbound{mode: ModeSync, envelope: RetryEnvelope{TargetUserID: "healthy"}}
	if e := c.reserveOutboundLocked(next, healthy); e != nil {
		t.Fatal(e)
	}
	for _, o := range held {
		c.releaseAdmissionLocked(o)
		c.releaseReplyBudgetLocked(o)
		c.releaseReplyBudgetLocked(o)
	}
	if next.admissionSync != 1 || old.admissionSync != 0 || c.budgets.count != 1 {
		t.Fatal("旧代归还影响新代")
	}
	c.releaseAdmissionLocked(healthy)
	c.releaseReplyBudgetLocked(healthy)
	if c.budgets.bytes != 0 || len(c.budgets.targets) != 0 {
		t.Fatal(c.budgets)
	}
	// 大正文先撞字节预算，不会把原有已预留项驱逐。
	for i := 0; i < 3; i++ {
		o := &outbound{mode: ModeSync, envelope: RetryEnvelope{TargetUserID: "big", Data: make([]byte, 8<<20)}}
		if e := c.reserveOutboundLocked(next, o); e != nil {
			t.Fatal(e)
		}
		c.releaseAdmissionLocked(o)
	}
	o := &outbound{mode: ModeSync, envelope: RetryEnvelope{TargetUserID: "big", Data: make([]byte, 8<<20)}}
	if e := c.reserveOutboundLocked(next, o); e == nil || e.Code != CodeBusy {
		t.Fatal("字节预算未拦截")
	}
	if c.budgets.count != 3 {
		t.Fatal("失败部分占用预算")
	}
}

// 回包早于 ACK、随后重复 ACK 都不能重复归还；正常结果和原期限仍保留。
func TestResponseBeforeACKReleasesAdmissionExactlyOnce(t *testing.T) {
	p := newFakePeer(t)
	p.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("requestId")
		fc.sendBytes(completionResponse(id, "d-"+id, "g", "peer", json.RawMessage(`1`), false))
		now := p.serverNow()
		fc.sendBytes(ackFrame(id, "g", now, now+60000, false))
		return true
	})
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	for i := 0; i < 100; i++ {
		r, e := c.Request(context.Background(), RequestOptions{SendOptions: SendOptions{RequestID: fmt.Sprintf("early-%d", i), TargetUserID: "peer", Data: json.RawMessage(`1`)}})
		if e != nil || string(r.Data) != "1" {
			t.Fatal(r, e)
		}
	}
	s := c.OutboundSnapshot()
	if s.PendingSyncAdmission != 0 || s.ReplyWaiters != 0 || s.RetainedReplyBytes != 0 {
		t.Fatal(s)
	}
}

func TestSlowLateObserverDoesNotBlockReader(t *testing.T) {
	p := newFakePeer(t)
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	entered, release := make(chan struct{}), make(chan struct{})
	defer close(release)
	c.OnLateResponse(func(*Response) { close(entered); <-release })
	c.mu.Lock()
	c.rememberSentLocked("late")
	c.mu.Unlock()
	p.lastConn().sendBytes(completionResponse("late", "late-d", "g", "peer", json.RawMessage(`1`), false))
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("late observer not invoked")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, err := c.Send(ctx, SendOptions{RequestID: "while-observer-blocked", TargetUserID: "peer", Data: json.RawMessage(`1`)}); err != nil {
		t.Fatal("reader blocked", err)
	}
	// 大量观察通知有界且可计数；不把回调溢出变成业务结果丢弃。
	for i := 0; i < observerQueueCount+20; i++ {
		c.emitLateResponse(&Response{Data: json.RawMessage(`1`)})
	}
	if c.OutboundSnapshot().ObserverDropped == 0 {
		t.Fatal("未限制晚通知队列")
	}
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestWriterAccountsInProgressAndSkipsCancelledQueue(t *testing.T) {
	conn := &timingConn{entered: make(chan string, 2), release: make(chan error, 2)}
	w := newFrameWriter(conn, 0)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer w.close(nil)
	done, _ := w.enqueue([]byte("first"), false, true)
	go w.run(ctx)
	<-conn.entered
	cancelled, stop := context.WithCancel(ctx)
	second, _ := w.enqueueRequest(cancelled, []byte("cancelled"), nil)
	stop()
	w.mu.Lock()
	count := w.frames
	w.mu.Unlock()
	if count != 2 {
		t.Fatalf("正在写的帧未计入: %d", count)
	}
	conn.release <- nil
	if e := <-done; e != nil {
		t.Fatal(e)
	}
	if e := <-second; e == nil {
		t.Fatal("已取消帧被写出")
	}
	select {
	case s := <-conn.entered:
		t.Fatal("不应写出", s)
	default:
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.frames != 0 || w.bytes != 0 {
		t.Fatal(w.frames, w.bytes)
	}
}

// 同一真实 WebSocket 连接以200/s发起请求；ACK及时，业务响应延迟500ms。
// 原实现约64条业务等待后拒绝，新实现只对未ACK窗口计数。
func TestTwoHundredPerSecondWithDelayedBusinessReply(t *testing.T) {
	p := newFakePeer(t)
	var replies sync.WaitGroup
	p.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("requestId")
		now := p.serverNow()
		fc.sendBytes(ackFrame(id, "g", now, now+60000, false))
		replies.Add(1)
		time.AfterFunc(500*time.Millisecond, func() {
			defer replies.Done()
			fc.sendBytes(completionResponse(id, "delivery-"+id, "g", "peer", json.RawMessage(`1`), false))
		})
		return true
	})
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	defer replies.Wait()
	var calls sync.WaitGroup
	results := make(chan error, 1000)
	start := time.Now()
	peak := 0
	for i := 0; i < 1000; i++ {
		if delay := time.Until(start.Add(time.Duration(i) * 5 * time.Millisecond)); delay > 0 {
			time.Sleep(delay)
		}
		calls.Add(1)
		go func(i int) {
			defer calls.Done()
			_, e := c.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: fmt.Sprintf("paced-%d", i), TargetUserID: "peer", Data: json.RawMessage(`1`)}, Timeout: 5 * time.Second})
			results <- e
		}(i)
		if v := c.OutboundSnapshot().ReplyWaiters; v > peak {
			peak = v
		}
	}
	calls.Wait()
	close(results)
	for e := range results {
		if e != nil {
			t.Fatal(e)
		}
	}
	if peak <= 64 {
		t.Fatalf("未覆盖旧限制，peak=%d", peak)
	}
	s := c.OutboundSnapshot()
	if s.ReplyWaiters != 0 || s.PendingSyncAdmission != 0 || s.RetainedReplyBytes != 0 {
		t.Fatal(s)
	}
	t.Logf("1000 requests at 200/s, business reply delay=500ms, peak waiters=%d, errors=0", peak)
}

func TestOldConnectionFeedbackCannotReleaseNewAdmission(t *testing.T) {
	p := newFakePeer(t)
	p.onFrame(frameRequest, func(*fakeConn, *frame) bool { return true })
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, e := c.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: "generation", TargetUserID: "peer", Data: json.RawMessage(`1`)}})
		done <- e
	}()
	if !waitFor(t, time.Second, func() bool { return c.OutboundSnapshot().PendingSyncAdmission == 1 }) {
		t.Fatal(c.OutboundSnapshot())
	}
	old := &activeConn{}
	now := p.serverNow()
	ack, e := decodeFrame(ackFrame("generation", "g", now, now+60000, false), DirectionInbound)
	if e != nil {
		t.Fatal(e)
	}
	c.handleAck(old, ack)
	response, e := decodeFrame(completionResponse("generation", "d", "g", "peer", json.RawMessage(`1`), false), DirectionInbound)
	if e != nil {
		t.Fatal(e)
	}
	c.handleResponse(old, response)
	if c.settleByRequestID(old, "generation", nil, newRelayError(CodeInternalError, "old error")) {
		t.Fatal("旧连接错误结算新请求")
	}
	s := c.OutboundSnapshot()
	if s.PendingSyncAdmission != 1 || s.ReplyWaiters != 1 {
		t.Fatal(s)
	}
	cancel()
	<-done
}

func TestSettledResponseWinsConcurrentEnqueueFailure(t *testing.T) {
	p := newFakePeer(t)
	c := newTestClient(t, p, "human-A", testClientOptions{})
	connectClient(t, c)
	c.mu.Lock()
	w := c.conn.writer
	c.mu.Unlock()
	w.mu.Lock()
	w.closed = true
	unlocked := false
	defer func() {
		if !unlocked {
			w.mu.Unlock()
		}
	}()
	result := make(chan error, 1)
	go func() {
		r, e := c.Request(context.Background(), RequestOptions{SendOptions: SendOptions{RequestID: "settlement-race", TargetUserID: "peer", Data: json.RawMessage(`1`)}})
		if e == nil && (r == nil || string(r.Data) != "1") {
			e = fmt.Errorf("wrong settled result")
		}
		result <- e
	}()
	if !waitFor(t, time.Second, func() bool { return c.OutboundSnapshot().ReplyWaiters == 1 }) {
		t.Fatal("未注册请求")
	}
	// 模拟同一原始请求的已知结果在 writer 拒绝新排队前到达。
	p.lastConn().sendBytes(completionResponse("settlement-race", "d-race", "g", "peer", json.RawMessage(`1`), false))
	if !waitFor(t, time.Second, func() bool { return c.OutboundSnapshot().ReplyWaiters == 0 }) {
		t.Fatal("未结算结果")
	}
	w.mu.Unlock()
	unlocked = true
	select {
	case e := <-result:
		if e != nil {
			t.Fatal("后到的入队错误覆盖已完成结果", e)
		}
	case <-time.After(time.Second):
		t.Fatal("调用未返回")
	}
}
