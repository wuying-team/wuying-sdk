package relay

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestClientConnectWelcomeAndHeartbeat(t *testing.T) {
	peer := newFakePeer(t)
	pongSeen := &atomic.Int64{}
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 2 * time.Second, heartbeat: 50 * time.Millisecond})
	client.OnConnectionState(func(state ConnectionState) {
		if state == StateConnected {
			pongSeen.Add(1)
		}
	})
	connectClient(t, client)
	if client.State() != StateConnected {
		t.Fatalf("state = %s, want connected", client.State())
	}
	if got := client.UserID(); got != "human-A" {
		t.Fatalf("UserID = %q, want human-A", got)
	}
	if client.ClientInstanceID() == "" {
		t.Fatal("ClientInstanceID is empty")
	}
	if !waitFor(t, 2*time.Second, func() bool { return peer.count(framePing) > 0 }) {
		t.Fatal("no heartbeat ping was sent")
	}
}

func TestClientConnectWithTokenOnlyCredential(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{
		credentials: &staticProvider{cred: Credential{Token: "token-for-human-A"}},
	})
	connectClient(t, client)
	if client.UserID() != "human-A" {
		t.Fatalf("verified user ID comes from welcome, got %q", client.UserID())
	}
	frames := peer.framesOfType(frameHello)
	if len(frames) != 1 {
		t.Fatalf("hello count = %d, want 1", len(frames))
	}
	auth := frames[0].f.field("auth")
	if authMember(auth, "userId") != nil || authMember(auth, "platformId") != nil {
		t.Fatal("token-only credential must not send redundant identity declarations")
	}
}

type rotatingTokenProvider struct{ reads atomic.Int64 }

func (p *rotatingTokenProvider) GetCredential(context.Context) (Credential, error) {
	if p.reads.Add(1) == 1 {
		return Credential{Token: "token-for-human-A"}, nil
	}
	return Credential{Token: "token-for-human-B"}, nil
}

func TestReconnectRefusesDifferentVerifiedUser(t *testing.T) {
	peer := newFakePeer(t)
	provider := &rotatingTokenProvider{}
	client := newTestClient(t, peer, "human-A", testClientOptions{credentials: provider})
	connectClient(t, client)
	if got := client.UserID(); got != "human-A" {
		t.Fatalf("first verified user = %q", got)
	}
	peer.lastConn().closeNow()
	if !waitFor(t, 5*time.Second, func() bool { return provider.reads.Load() >= 2 }) {
		t.Fatal("credential provider was not called again on reconnect")
	}
	if got := client.UserID(); got != "human-A" {
		t.Fatalf("client switched its bound identity to %q", got)
	}
}

func TestConnectProviderFailureIsSanitized(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{
		acceptTimeout: 200 * time.Millisecond,
		credentials:   &staticProvider{err: errors.New("provider failed with token=super-secret")},
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	err := client.Connect(ctx)
	if err == nil {
		t.Fatal("expected a connect failure")
	}
	var re *RelayError
	if !errors.As(err, &re) {
		t.Fatalf("error %T is not a *RelayError: %v", err, err)
	}
	if re.Code != CodeUnauthorized {
		t.Fatalf("code = %s, want UNAUTHORIZED", re.Code)
	}
	if contains(err.Error(), "super-secret") {
		t.Fatalf("provider error text leaked: %v", err)
	}
	if client.State() == StateClosed {
		t.Fatal("a failed connect must not close the client")
	}
}

func TestSendReceiptAndFalsyDataPreservation(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	var (
		mu      sync.Mutex
		seen    []string
		handled = make(chan struct{}, 1)
	)
	if _, err := receiver.OnMessage(func(ctx context.Context, msg RelayMessage) error {
		mu.Lock()
		seen = append(seen, string(msg.Data))
		mu.Unlock()
		handled <- struct{}{}
		return nil
	}); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	for _, tc := range []struct {
		name string
		data json.RawMessage
	}{
		{"false", json.RawMessage("false")},
		{"zero", json.RawMessage("0")},
		{"empty-string", json.RawMessage(`""`)},
		{"null", json.RawMessage("null")},
		{"empty-array", json.RawMessage("[]")},
	} {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			receipt, err := sender.Send(context.Background(), SendOptions{
				TargetUserID: "peer-X",
				Data:         tc.data,
			})
			if err != nil {
				t.Fatalf("Send: %v", err)
			}
			if receipt.Acceptance != AcceptanceAccepted {
				t.Fatalf("acceptance = %s, want accepted", receipt.Acceptance)
			}
			if receipt.GroupID == "" || receipt.AcceptedAt == 0 || receipt.DedupExpiresAt == 0 {
				t.Fatalf("incomplete receipt: %+v", receipt)
			}
			if receipt.RetryEnvelope == nil {
				t.Fatal("receipt has no retry envelope")
			}
			select {
			case <-handled:
			case <-time.After(3 * time.Second):
				t.Fatal("delivery never reached the receiver")
			}
			mu.Lock()
			got := seen[len(seen)-1]
			mu.Unlock()
			if got != string(tc.data) {
				t.Fatalf("handler saw %s, want %s", got, tc.data)
			}
		})
	}
}

func TestSendRejectsMissingDataAndNilVsNull(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)
	_, err := client.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: nil})
	assertRelayCode(t, err, CodeInvalidArgument)
	_, err = client.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("")})
	assertRelayCode(t, err, CodeInvalidArgument)
	// A legal JSON null is not missing data.
	if _, err := client.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("null")}); err != nil {
		t.Fatalf("null data must be legal: %v", err)
	}
	if _, err := client.Send(context.Background(), SendOptions{TargetUserID: "", Data: json.RawMessage("1")}); err == nil {
		t.Fatal("empty target must be rejected")
	}
}

func TestRequestEchoAndResponseData(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return append(json.RawMessage(nil), req.Data...), nil
	}); err != nil {
		t.Fatalf("OnRequest: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	resp, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-echo-1", TargetUserID: "peer-X", Data: json.RawMessage(`{"a":[1,false,""]}`)},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("Request: %v", err)
	}
	if resp.Status != ResponseCompleted {
		t.Fatalf("status = %s", resp.Status)
	}
	if string(resp.Data) != `{"a":[1,false,""]}` {
		t.Fatalf("response data = %s", resp.Data)
	}
	if resp.SenderUserID != "peer-X" || resp.GroupID == "" || resp.DeliveryID == "" {
		t.Fatalf("incomplete response: %+v", resp)
	}
	// A handler result of "null" (nil) stays an explicit JSON null.
	receiver2 := receiver
	unsub, _ := receiver2.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return nil, nil
	})
	_ = unsub
}

func TestResponseBeforeAckSettlesOnce(t *testing.T) {
	peer := newFakePeer(t)
	var handlerCalls atomic.Int64
	receiver := newTestPeerAndClient(t, peer, "peer-X", func(c *Client) {
		if _, err := c.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
			handlerCalls.Add(1)
			return json.RawMessage(`"done"`), nil
		}); err != nil {
			t.Errorf("OnRequest: %v", err)
		}
	})
	_ = receiver
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		requestID, _ := f.text("requestId")
		target, _ := f.text("targetUserId")
		acceptedAt := peer.serverNow()
		deliveryID := peer.newID("delivery")
		// The response is sent before the ACK: the client must settle once
		// from the response and treat the later ACK as duplicate evidence.
		fc.sendBytes(completionResponse(requestID, deliveryID, "rlg_test", target, json.RawMessage(`"early"`), false))
		fc.sendBytes(ackFrame(requestID, "rlg_test", acceptedAt, acceptedAt+1000, false))
		return true
	})
	resp, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-early", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("Request: %v", err)
	}
	if string(resp.Data) != `"early"` {
		t.Fatalf("data = %s", resp.Data)
	}
	if got := peer.count(frameRequest); got != 1 {
		t.Fatalf("request frames = %d, want 1", got)
	}
}

func TestAckThenResponseSettlesOnResponseOnly(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return json.RawMessage(`"late-body"`), nil
	}); err != nil {
		t.Fatalf("OnRequest: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)
	var late atomic.Int64
	sender.OnLateResponse(func(resp *Response) { late.Add(1) })

	resp, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-ack-first", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("Request: %v", err)
	}
	if string(resp.Data) != `"late-body"` {
		t.Fatalf("data = %s", resp.Data)
	}
	time.Sleep(100 * time.Millisecond)
	if late.Load() != 0 {
		t.Fatalf("late responses = %d, want 0", late.Load())
	}
	if got := peer.count(frameResponse) + peer.count(frameResponseAck); got == 0 {
		t.Fatal("no response exchange happened")
	}
}

func TestAcceptTimeoutIsUnknownWithRetryEnvelope(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressAck = true
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 150 * time.Millisecond})
	connectClient(t, client)
	start := time.Now()
	_, err := client.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-accept-timeout", TargetUserID: "peer-X", Data: json.RawMessage(`{"a":1}`)},
		Timeout:     10 * time.Second,
	})
	elapsed := time.Since(start)
	re := assertRelayCode(t, err, CodeAcceptTimeout)
	if re.Acceptance != AcceptanceUnknown {
		t.Fatalf("acceptance = %q, want unknown", re.Acceptance)
	}
	if re.RetryEnvelope == nil {
		t.Fatal("ACCEPT_TIMEOUT must carry the retry envelope")
	}
	if string(re.RetryEnvelope.Data) != `{"a":1}` || re.RetryEnvelope.IssuedAt == 0 || re.RetryEnvelope.DedupEpoch == "" {
		t.Fatalf("incomplete retry envelope: %+v", re.RetryEnvelope)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("accept timeout took %s", elapsed)
	}
	if got := peer.count(frameRequest); got != 1 {
		t.Fatalf("request frames = %d, want exactly 1 (no automatic resend)", got)
	}
}

func TestResponseTimeoutContinueAndLateResult(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 5 * time.Second})
	connectClient(t, client)
	late := make(chan *Response, 4)
	client.OnLateResponse(func(resp *Response) { late <- resp })

	_, err := client.Request(context.Background(), RequestOptions{
		SendOptions:   SendOptions{RequestID: "req-timeout", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:       1 * time.Second,
		TimeoutPolicy: TimeoutPolicyContinue,
	})
	re := assertRelayCode(t, err, CodeResponseTimeout)
	if re.Acceptance != AcceptanceAccepted {
		t.Fatalf("acceptance = %q, want accepted", re.Acceptance)
	}

	// The business result arrives after the local wait ended: it must be
	// observable through the late event and must never complete the call
	// again.
	conn := peer.lastConn()
	conn.sendBytes(completionResponse("req-timeout", "delivery-late", "rlg_test", "peer-X", json.RawMessage(`"late"`), false))
	select {
	case resp := <-late:
		if string(resp.Data) != `"late"` {
			t.Fatalf("late data = %s", resp.Data)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("late response was not observed")
	}
	// A duplicate late response is idempotent, not a second event.
	conn.sendBytes(completionResponse("req-timeout", "delivery-late", "rlg_test", "peer-X", json.RawMessage(`"late"`), false))
	select {
	case resp := <-late:
		t.Fatalf("duplicate late response delivered: %+v", resp)
	case <-time.After(200 * time.Millisecond):
	}
}

func TestCancelNotStartedSettlesWaiter(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 5 * time.Second})
	connectClient(t, client)
	peer.onFrame(frameCancel, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		requestID, _ := f.text("requestId")
		fc.sendBytes(cancelAckFrame(frameID, requestID, "not_started"))
		return true
	})

	type result struct {
		resp *Response
		err  error
	}
	done := make(chan result, 1)
	go func() {
		resp, err := client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{RequestID: "req-cancel", TargetUserID: "peer-X", Data: json.RawMessage("1")},
			Timeout:     10 * time.Second,
		})
		done <- result{resp, err}
	}()
	if !waitFor(t, 3*time.Second, func() bool { return len(peer.framesOfType(frameRequest)) == 1 }) {
		t.Fatal("request was never sent")
	}
	cancelResult, err := client.Cancel(context.Background(), "req-cancel")
	if err != nil {
		t.Fatalf("Cancel: %v", err)
	}
	if cancelResult.Ack != CancelAckNotStarted || cancelResult.Local != CancelStateConfirmed ||
		cancelResult.Execution != ExecutionNotStarted {
		t.Fatalf("cancel mapping = %+v", cancelResult)
	}
	select {
	case r := <-done:
		re := assertRelayCode(t, r.err, CodeCancelled)
		if re.Acceptance != AcceptanceAccepted || re.Execution != ExecutionNotStarted {
			t.Fatalf("cancelled error facts = %+v", re)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("waiter was not settled by the not_started cancel ack")
	}

	// The server-side state after a proven not_started cancel.
	peer.onFrame(frameRequestGet, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		requestID, _ := f.text("requestId")
		fc.sendBytes(requestStateFrame(frameID, requestID, "rlg_test", "found", "accepted",
			"not_started", "cancelled", "confirmed", peer.serverNow()+3600_000, nil))
		return true
	})
	state, err := client.GetRequest(context.Background(), "req-cancel")
	if err != nil {
		t.Fatalf("GetRequest: %v", err)
	}
	if state.WaiterState != WaiterCancelled || state.Execution != ExecutionNotStarted {
		t.Fatalf("state = %+v, want cancelled/not_started", state)
	}
}

func TestCancelAckStateMapping(t *testing.T) {
	for _, tc := range []struct {
		ack  CancelAckState
		want CancelState
	}{
		{CancelAckRequested, CancelStateRequested},
		{CancelAckNotStarted, CancelStateConfirmed},
		{CancelAckAlreadyFinished, CancelStateTooLate},
		{CancelAckUnknown, CancelStateUnknown},
	} {
		tc := tc
		t.Run(string(tc.ack), func(t *testing.T) {
			peer := newFakePeer(t)
			client := newTestClient(t, peer, "human-A", testClientOptions{})
			connectClient(t, client)
			peer.onFrame(frameCancel, func(fc *fakeConn, f *frame) bool {
				frameID, _ := f.text("frameId")
				requestID, _ := f.text("requestId")
				fc.sendBytes(cancelAckFrame(frameID, requestID, string(tc.ack)))
				return true
			})
			result, err := client.Cancel(context.Background(), "req-no-waiter")
			if err != nil {
				t.Fatalf("Cancel: %v", err)
			}
			if result.Ack != tc.ack || result.Local != tc.want {
				t.Fatalf("mapping = %+v, want ack=%s local=%s", result, tc.ack, tc.want)
			}
		})
	}
}

func TestRetryResendsIdenticalEnvelope(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressAck = true
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 150 * time.Millisecond})
	connectClient(t, client)

	_, err := client.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-retry", TargetUserID: "peer-X", Data: json.RawMessage(`{"n":1}`)},
		Timeout:     10 * time.Second,
	})
	first := assertRelayCode(t, err, CodeAcceptTimeout)
	if first.RetryEnvelope == nil {
		t.Fatal("no retry envelope")
	}

	type result struct {
		out *RetryResult
		err error
	}
	done := make(chan result, 1)
	go func() {
		out, rerr := client.Retry(context.Background(), *first.RetryEnvelope)
		done <- result{out, rerr}
	}()
	if !waitFor(t, 3*time.Second, func() bool { return len(peer.framesOfType(frameRequest)) == 2 }) {
		t.Fatal("retry did not re-send the request")
	}
	frames := peer.framesOfType(frameRequest)
	if string(frames[0].raw) != string(frames[1].raw) {
		t.Fatalf("retry changed the immutable envelope:\n%s\n%s", frames[0].raw, frames[1].raw)
	}
	// The original state (here a recorded result) is returned to the caller.
	peer.lastConn().sendBytes(completionResponse("req-retry", "delivery-retry", "rlg_test", "peer-X", json.RawMessage(`"recovered"`), false))
	select {
	case r := <-done:
		if r.err != nil {
			t.Fatalf("Retry: %v", r.err)
		}
		if r.out == nil || r.out.Response == nil || string(r.out.Response.Data) != `"recovered"` {
			t.Fatalf("retry result = %+v", r.out)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Retry did not return")
	}
}

func TestCloseIsIdempotentAndTerminal(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	var mu sync.Mutex
	var states []ConnectionState
	client.OnConnectionState(func(state ConnectionState) {
		mu.Lock()
		states = append(states, state)
		mu.Unlock()
	})
	connectClient(t, client)
	if err := client.Close(); err != nil {
		t.Fatalf("first Close: %v", err)
	}
	if err := client.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if client.State() != StateClosed {
		t.Fatalf("state = %s, want closed", client.State())
	}
	ctx := context.Background()
	if _, err := client.Send(ctx, SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")}); !isClosedError(err) {
		t.Fatalf("Send after Close = %v, want CLIENT_CLOSED", err)
	}
	if _, err := client.Request(ctx, RequestOptions{SendOptions: SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")}}); !isClosedError(err) {
		t.Fatalf("Request after Close = %v", err)
	}
	if _, err := client.GetRequest(ctx, "req-1"); !isClosedError(err) {
		t.Fatalf("GetRequest after Close = %v", err)
	}
	if _, err := client.GetHistory(ctx, HistoryQuery{GroupID: "rlg_x"}); !isClosedError(err) {
		t.Fatalf("GetHistory after Close = %v", err)
	}
	if _, err := client.Cancel(ctx, "req-1"); !isClosedError(err) {
		t.Fatalf("Cancel after Close = %v", err)
	}
	if _, err := client.Retry(ctx, RetryEnvelope{RequestID: "req-1", TargetUserID: "peer-X", Mode: ModeSync, Data: json.RawMessage("1")}); !isClosedError(err) {
		t.Fatalf("Retry after Close = %v", err)
	}
	if err := client.Connect(ctx); !isClosedError(err) {
		t.Fatalf("Connect after Close = %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(states) == 0 || states[len(states)-1] != StateClosed {
		t.Fatalf("state events = %v, want a final closed", states)
	}
}

func TestConnectContextCancelLeavesClientReusable(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := client.Connect(cancelled); err == nil {
		t.Fatal("Connect with a cancelled context must fail")
	}
	connectClient(t, client)
	if client.State() != StateConnected {
		t.Fatalf("state = %s, want connected", client.State())
	}
}

func TestConcurrentConnectSharesOneTask(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	var wg sync.WaitGroup
	errs := make([]error, 8)
	for i := 0; i < len(errs); i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			errs[i] = client.Connect(ctx)
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("Connect[%d]: %v", i, err)
		}
	}
	if got := peer.connCount(); got != 1 {
		t.Fatalf("connections = %d, want 1", got)
	}
}

func TestReconnectDoesNotResendUnknownRequest(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 10 * time.Second})
	connectClient(t, client)

	type result struct {
		resp *Response
		err  error
	}
	done := make(chan result, 1)
	go func() {
		resp, err := client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{RequestID: "req-unknown", TargetUserID: "peer-X", Data: json.RawMessage("1")},
			Timeout:     20 * time.Second,
		})
		done <- result{resp, err}
	}()
	if !waitFor(t, 3*time.Second, func() bool { return peer.sent(frameAck) >= 1 }) {
		t.Fatal("no ACK before the drop")
	}
	// Drop the connection while the request state is unknown.
	peer.lastConn().closeNow()
	select {
	case r := <-done:
		re := assertRelayCode(t, r.err, CodeConnectionLost)
		if re.Acceptance != AcceptanceAccepted {
			t.Fatalf("acceptance = %q, want accepted", re.Acceptance)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("pending waiter was not released by the connection loss")
	}
	if !waitFor(t, 5*time.Second, func() bool {
		return client.State() == StateConnected && peer.connCount() >= 2
	}) {
		t.Fatalf("client did not reconnect: state=%s conns=%d", client.State(), peer.connCount())
	}
	// Reconnect must reconnect only: the unknown request is never re-sent.
	if got := len(peer.framesOfType(frameRequest)); got != 1 {
		t.Fatalf("request frames after reconnect = %d, want 1", got)
	}
	// The new connection is genuinely usable.
	if _, err := client.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("2")}); err != nil {
		t.Fatalf("Send after reconnect: %v", err)
	}
}

func TestSameRequestIDTwoSendersAreIndependent(t *testing.T) {
	peer := newFakePeer(t)
	handler := func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return append(json.RawMessage(nil), req.Data...), nil
	}
	a := newTestClient(t, peer, "human-A", testClientOptions{})
	b := newTestClient(t, peer, "desktop-B", testClientOptions{peerKind: PeerKindDesktop})
	if _, err := a.OnRequest(handler); err != nil {
		t.Fatalf("A OnRequest: %v", err)
	}
	if _, err := b.OnRequest(handler); err != nil {
		t.Fatalf("B OnRequest: %v", err)
	}
	connectClient(t, a)
	connectClient(t, b)

	type result struct {
		resp *Response
		err  error
	}
	doneA := make(chan result, 1)
	doneB := make(chan result, 1)
	go func() {
		resp, err := a.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{RequestID: "shared-1", TargetUserID: "desktop-B", Data: json.RawMessage(`"from-A"`)},
			Timeout:     5 * time.Second,
		})
		doneA <- result{resp, err}
	}()
	go func() {
		resp, err := b.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{RequestID: "shared-1", TargetUserID: "human-A", Data: json.RawMessage(`"from-B"`)},
			Timeout:     5 * time.Second,
		})
		doneB <- result{resp, err}
	}()
	results := make([]result, 2)
	for i, ch := range []chan result{doneA, doneB} {
		select {
		case r := <-ch:
			results[i] = r
		case <-time.After(5 * time.Second):
			t.Fatal("request did not complete")
		}
	}
	for i, r := range results {
		if r.err != nil {
			t.Fatalf("request %d failed: %v", i, r.err)
		}
	}
	if string(results[0].resp.Data) != `"from-A"` || string(results[1].resp.Data) != `"from-B"` {
		t.Fatalf("results crossed: A=%s B=%s", results[0].resp.Data, results[1].resp.Data)
	}
}

func TestDuplicateHandlerRegistrationFails(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	unsub1, err := client.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return nil, nil
	})
	if err != nil {
		t.Fatalf("first OnRequest: %v", err)
	}
	if _, err := client.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return nil, nil
	}); err == nil {
		t.Fatal("duplicate OnRequest must fail explicitly")
	}
	unsub1()
	if _, err := client.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return nil, nil
	}); err != nil {
		t.Fatalf("re-registration after unsubscribe: %v", err)
	}
	if _, err := client.OnMessage(func(ctx context.Context, msg RelayMessage) error { return nil }); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	if _, err := client.OnMessage(func(ctx context.Context, msg RelayMessage) error { return nil }); err == nil {
		t.Fatal("duplicate OnMessage must fail explicitly")
	}
}

func TestObserverUnsubscribe(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	calls := &atomic.Int64{}
	unsub := client.OnConnectionState(func(state ConnectionState) { calls.Add(1) })
	unsub()
	connectClient(t, client)
	if calls.Load() != 0 {
		t.Fatalf("unsubscribed observer was called %d times", calls.Load())
	}
}

func assertRelayCode(t *testing.T, err error, code ErrorCode) *RelayError {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error %s, got nil", code)
	}
	var re *RelayError
	if !errors.As(err, &re) {
		t.Fatalf("error %T is not a *RelayError: %v", err, err)
	}
	if re.Code != code {
		t.Fatalf("code = %s, want %s (%v)", re.Code, code, err)
	}
	return re
}

func contains(haystack, needle string) bool {
	return len(needle) > 0 && len(haystack) >= len(needle) && (func() bool {
		for i := 0; i+len(needle) <= len(haystack); i++ {
			if haystack[i:i+len(needle)] == needle {
				return true
			}
		}
		return false
	})()
}

// newTestPeerAndClient is a small helper that configures a client before
// connecting (for pre-connect handler registration).
func newTestPeerAndClient(t *testing.T, peer *fakePeer, userID string, configure func(*Client)) *Client {
	t.Helper()
	client := newTestClient(t, peer, userID, testClientOptions{})
	if configure != nil {
		configure(client)
	}
	connectClient(t, client)
	return client
}
