package relay

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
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

func TestQueuedRequestLocalExit(t *testing.T) {
	for _, test := range []struct {
		name         string
		retry, acked bool
		code         ErrorCode
		policy       TimeoutPolicy
		cancelReason string
	}{
		{name: "fresh_cancel", code: CodeCancelled},
		{name: "fresh_timeout", code: CodeResponseTimeout, policy: TimeoutPolicyCancel},
		{name: "retry_cancel", retry: true, code: CodeCancelled, cancelReason: "caller"},
		{name: "retry_acked", retry: true, acked: true, code: CodeCancelled, cancelReason: "caller"},
		{name: "retry_timeout", retry: true, code: CodeResponseTimeout, policy: TimeoutPolicyCancel, cancelReason: "timeout"},
		{name: "retry_continue", retry: true, code: CodeResponseTimeout, policy: TimeoutPolicyContinue},
		{name: "retry_accept_timeout", retry: true, code: CodeAcceptTimeout},
	} {
		for _, source := range []string{"wait", "writer"} {
			t.Run(test.name+"/"+source, func(t *testing.T) {
				writer := newFrameWriter(&onceTestConn{}, 0)
				defer writer.close(nil)
				client := &Client{
					cfg:   Config{Clock: realClock{}, IDs: uuidSource{}, AcceptTimeout: time.Minute},
					state: StateConnected, conn: &activeConn{writer: writer},
					supCtx: context.Background(), recentSent: make(map[string]struct{}),
				}
				request := &outbound{
					requestID: "queued", mode: ModeSync, enqueued: true, isRetry: test.retry,
					accepted: test.acked, done: make(chan struct{}),
					envelope: RetryEnvelope{RequestID: "queued", TimeoutPolicy: test.policy},
				}
				if test.code == CodeAcceptTimeout {
					request.mode = ModeAsync
				}
				failure := queuedWaitFailure(t, client, request, source, test.code)
				wantAcceptance, wantExecution := AcceptanceNotAccepted, ExecutionNotStarted
				if test.retry {
					wantAcceptance, wantExecution = AcceptanceUnknown, ExecutionUnknown
				}
				if test.acked {
					wantAcceptance = AcceptanceAccepted
				}
				if failure.Acceptance != wantAcceptance || failure.Execution != wantExecution {
					t.Fatalf("受理和执行状态应为 %s/%s，实际为 %v", wantAcceptance, wantExecution, failure)
				}
				// 即使另一路取消通知迟到，也不能重复发送取消帧。
				client.finishLocalWait(request, newRelayError(CodeCancelled, "late cancel"))
				assertCancelIntent(t, writer, request.requestID, test.cancelReason)
			})
		}
	}
}

func queuedWaitFailure(t *testing.T, client *Client, request *outbound, source string, code ErrorCode) *RelayError {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if code == CodeCancelled {
		cancel()
	} else {
		request.rootDeadline = time.Now().Add(-time.Second)
		request.businessDeadline = request.rootDeadline
		request.hasBusinessDeadline = request.mode == ModeSync
	}
	result := make(chan error, 1)
	if source == "writer" {
		// 让写前拦截结果单独就绪，避免依赖 select 对取消和超时分支的随机选择。
		writeErr := client.beginRequestWrite(ctx, request)
		assertRelayCode(t, writeErr, code)
		result <- writeErr
		ctx = context.Background()
		request.hasBusinessDeadline = false
		request.rootDeadline = time.Time{}
	}
	_, err := client.waitOutbound(ctx, request, result)
	return assertRelayCode(t, err, code)
}

func assertCancelIntent(t *testing.T, writer *frameWriter, requestID, reason string) {
	t.Helper()
	if reason == "" {
		if len(writer.high) != 0 {
			t.Fatal("不应发送取消意图")
		}
		return
	}
	if len(writer.high) != 1 {
		t.Fatalf("期望一个取消帧，实际 %d 个", len(writer.high))
	}
	var frame struct{ Type, RequestID, Reason string }
	if err := json.Unmarshal(writer.high[0].data, &frame); err != nil {
		t.Fatal(err)
	}
	if frame.Type != frameCancel || frame.RequestID != requestID || frame.Reason != reason {
		t.Fatalf("取消帧内容错误 %v", frame)
	}
}

func TestRunOutboundPreservesRetryOnGenerationChange(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	current := &activeConn{ctx: ctx}
	client := &Client{state: StateConnected, conn: current}
	envelope := RetryEnvelope{RequestID: "generation", TargetUserID: "peer", Mode: ModeAsync, Data: json.RawMessage(`1`)}
	// 旧连接在准备后被替换，或当前连接在登记前被取消。两条路径都必须允许上层识别切代。
	for name, prepared := range map[string]*activeConn{"replaced": {}, "cancelled": current} {
		t.Run(name, func(t *testing.T) {
			request := &outbound{preparedGen: prepared, mode: envelope.Mode, requestID: envelope.RequestID, envelope: envelope}
			_, err := client.runOutbound(context.Background(), request)
			if err == nil || !errors.Is(err, errPreparedGenChanged) || err.Code != CodeConnectionLost {
				t.Fatalf("切代错误丢失原始原因或错误码 %v", err)
			}
			if request.enqueued || err.Acceptance != AcceptanceNotAccepted || err.Execution != ExecutionNotStarted {
				t.Fatalf("切代时请求尚未入队，入队=%v，受理=%q，执行=%q", request.enqueued, err.Acceptance, err.Execution)
			}
			if err.RequestID != envelope.RequestID || !reflect.DeepEqual(err.RetryEnvelope, &envelope) {
				t.Fatalf("切代后未保留请求标识和原始信封 %v", err)
			}
		})
	}
}

func TestWaitOutboundWriterClosedUsesClientState(t *testing.T) {
	for _, test := range []struct {
		closed bool
		want   ErrorCode
	}{{false, CodeConnectionLost}, {true, CodeClientClosed}} {
		t.Run(string(test.want), func(t *testing.T) {
			// 保持生命周期通道未就绪，确定性覆盖写队列先返回关闭错误的分支。
			client := &Client{
				cfg:        Config{Clock: realClock{}, AcceptTimeout: time.Minute},
				supCtx:     context.Background(),
				closed:     test.closed,
				recentSent: make(map[string]struct{}),
			}
			request := &outbound{requestID: "queued", mode: ModeAsync, enqueued: true, done: make(chan struct{})}
			result := make(chan error, 1)
			result <- errWriterClosed
			_, err := client.waitOutbound(context.Background(), request, result)
			assertRelayCode(t, err, test.want)
		})
	}
}

func TestWriterSkipsUnobservedRejectedFrame(t *testing.T) {
	conn := &onceTestConn{}
	writer := newFrameWriter(conn, 0)
	defer writer.close(nil)
	rejected := &outboundFrame{data: []byte("skip"), beforeWrite: func() error { return context.Canceled }}
	if done, err := writer.enqueueFrame(rejected, false, false); err != nil || done != nil {
		t.Fatalf("无回执帧入队异常 %v", err)
	}
	next, err := writer.enqueue([]byte("next"), false, true)
	if err != nil {
		t.Fatal(err)
	}
	go writer.run(context.Background())
	select {
	case err := <-next:
		if err != nil || conn.written.Load() != 1 {
			t.Fatalf("应仅写出后续帧，实际写出 %d 帧，错误 %v", conn.written.Load(), err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("无回执帧被拒绝后阻塞了后续写入")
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
	second, _ := w.enqueueRequest([]byte("cancelled"), nil, cancelled.Err)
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
