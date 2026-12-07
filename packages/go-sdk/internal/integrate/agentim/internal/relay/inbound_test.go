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

func TestHandlerPanicBecomesRemoteErrorAndReaderSurvives(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		if string(req.Data) == `"panic"` {
			panic("boom")
		}
		return json.RawMessage(`"ok"`), nil
	}); err != nil {
		t.Fatalf("OnRequest: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	_, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-panic", TargetUserID: "peer-X", Data: json.RawMessage(`"panic"`)},
		Timeout:     5 * time.Second,
	})
	re := assertRelayCode(t, err, CodeRemoteError)
	if re.Execution != ExecutionFailed {
		t.Fatalf("execution = %q, want failed", re.Execution)
	}
	// The reader must stay alive: the next request is served normally.
	resp, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-after-panic", TargetUserID: "peer-X", Data: json.RawMessage(`"fine"`)},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("request after panic: %v", err)
	}
	if string(resp.Data) != `"ok"` {
		t.Fatalf("data after panic = %s", resp.Data)
	}
}

func TestHandlerRelayErrorPreservesRemoteFacts(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		return nil, &RelayError{
			Code:       CodeRemoteError,
			Message:    "resource is not ready",
			RemoteCode: "RESOURCE_NOT_READY",
			Data:       json.RawMessage(`{"resourceId":"desktop-001"}`),
		}
	}); err != nil {
		t.Fatalf("OnRequest: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)
	_, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-failure-data", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	})
	re := assertRelayCode(t, err, CodeRemoteError)
	if re.RemoteCode != "RESOURCE_NOT_READY" {
		t.Fatalf("remoteCode = %q", re.RemoteCode)
	}
	if string(re.Data) != `{"resourceId":"desktop-001"}` {
		t.Fatalf("failure data = %s, want it preserved", re.Data)
	}
	if re.Acceptance != AcceptanceAccepted || re.Execution != ExecutionFailed {
		t.Fatalf("facts = acceptance=%q execution=%q", re.Acceptance, re.Execution)
	}
	if re.RequestID != "req-failure-data" {
		t.Fatalf("requestId = %q", re.RequestID)
	}
}

func TestMissingSyncHandlerReturnsRemoteHandlerNotFound(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	connectClient(t, receiver) // no OnRequest registered
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)
	_, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-nohandler", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	})
	assertRelayCode(t, err, CodeRemoteHandlerNotFound)
}

func TestBoundedHandlerPool(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{handlerConcurrency: 1})
	var (
		mu          sync.Mutex
		concurrent  int
		maxSeen     int
		total       int
		handlerDone = make(chan struct{}, 16)
	)
	if _, err := receiver.OnMessage(func(ctx context.Context, msg RelayMessage) error {
		mu.Lock()
		concurrent++
		if concurrent > maxSeen {
			maxSeen = concurrent
		}
		total++
		mu.Unlock()
		time.Sleep(25 * time.Millisecond)
		mu.Lock()
		concurrent--
		mu.Unlock()
		handlerDone <- struct{}{}
		return nil
	}); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	const n = 5
	for i := 0; i < n; i++ {
		if _, err := sender.Send(context.Background(), SendOptions{
			TargetUserID: "peer-X",
			Data:         json.RawMessage(`{"i":1}`),
		}); err != nil {
			t.Fatalf("Send %d: %v", i, err)
		}
	}
	for i := 0; i < n; i++ {
		select {
		case <-handlerDone:
		case <-time.After(5 * time.Second):
			t.Fatalf("only %d/%d deliveries were handled", i, n)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if maxSeen > 1 {
		t.Fatalf("handler concurrency reached %d, limit is 1", maxSeen)
	}
	if total != n {
		t.Fatalf("handled %d deliveries, want %d", total, n)
	}
}

// deliveryFrameFromRaw builds a delivery with explicit data bytes so tests can
// forge conflicting duplicates.
func deliveryFrameFromRaw(req *frame, deliveryID, groupID, sender, target string, acceptedAt, deadlineAt int64, data json.RawMessage) []byte {
	b := newFrameBuilder(frameDelivery)
	requestID, _ := req.text("requestId")
	mode, _ := req.text("mode")
	b.str("requestId", requestID)
	b.str("senderUserId", sender)
	b.str("targetUserId", target)
	b.str("groupId", groupID)
	b.str("deliveryId", deliveryID)
	b.integer("acceptedAt", acceptedAt)
	if mode == string(ModeSync) {
		b.integer("deadlineAt", deadlineAt)
	}
	b.str("mode", mode)
	if mode == string(ModeSync) {
		if ms, ok, _ := req.optInteger("timeoutMs"); ok {
			b.integer("timeoutMs", ms)
		}
		if p, ok, _ := req.optText("timeoutPolicy"); ok {
			b.str("timeoutPolicy", p)
		}
	}
	issuedAt, _ := req.integer("issuedAt")
	b.integer("issuedAt", issuedAt)
	epoch, _ := req.text("dedupEpoch")
	b.str("dedupEpoch", epoch)
	if len(data) == 0 {
		data = json.RawMessage("null")
	}
	b.rawField("data", data)
	raw, _ := b.finish()
	return raw
}

func TestDuplicateDeliveryIsNotReExecuted(t *testing.T) {
	peer := newFakePeer(t)
	var handlerCalls atomic.Int64
	var (
		duplicateMu    sync.Mutex
		duplicateBytes []byte
	)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		handlerCalls.Add(1)
		return json.RawMessage(`"once"`), nil
	}); err != nil {
		t.Fatalf("OnRequest: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		requestID, _ := f.text("requestId")
		target, _ := f.text("targetUserId")
		acceptedAt := peer.serverNow()
		fc.sendBytes(ackFrame(requestID, "rlg_test", acceptedAt, acceptedAt+1000, false))
		targetConn := peer.connFor(target)
		if targetConn == nil {
			return true
		}
		peer.trackRequest(fc, f, "delivery-dup")
		delivery := deliveryFrameFrom(f, "delivery-dup", "rlg_test", fc.userID, target, acceptedAt, acceptedAt+5000)
		duplicateMu.Lock()
		duplicateBytes = delivery
		duplicateMu.Unlock()
		targetConn.sendBytes(delivery)
		return true
	})
	resp, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-dup", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("Request: %v", err)
	}
	if string(resp.Data) != `"once"` {
		t.Fatalf("data = %s", resp.Data)
	}
	// Retransmit the exact same delivery after the first one completed.
	duplicateMu.Lock()
	duplicate := duplicateBytes
	duplicateMu.Unlock()
	if len(duplicate) == 0 {
		t.Fatal("no delivery recorded")
	}
	peer.connFor("peer-X").sendBytes(duplicate)
	// The duplicate re-transmits the identical recorded response.
	if !waitFor(t, 3*time.Second, func() bool { return peer.count(frameResponse) >= 2 }) {
		t.Fatalf("response frames = %d, want the identical response to be re-sent", peer.count(frameResponse))
	}
	frames := peer.framesOfType(frameResponse)
	if string(frames[0].raw) != string(frames[1].raw) {
		t.Fatal("the retransmitted response was not identical")
	}
	if got := handlerCalls.Load(); got != 1 {
		t.Fatalf("handler was invoked %d times, want exactly 1", got)
	}
}

func TestConflictingDuplicateDeliveryIsRejected(t *testing.T) {
	peer := newFakePeer(t)
	var handlerCalls atomic.Int64
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
		handlerCalls.Add(1)
		return json.RawMessage(`"done"`), nil
	}); err != nil {
		t.Fatalf("OnRequest: %v", err)
	}
	errCh := make(chan error, 4)
	receiver.OnError(func(err error) { errCh <- err })
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		requestID, _ := f.text("requestId")
		target, _ := f.text("targetUserId")
		acceptedAt := peer.serverNow()
		fc.sendBytes(ackFrame(requestID, "rlg_test", acceptedAt, acceptedAt+1000, false))
		targetConn := peer.connFor(target)
		if targetConn == nil {
			return true
		}
		peer.trackRequest(fc, f, "delivery-conflict")
		targetConn.sendBytes(deliveryFrameFrom(f, "delivery-conflict", "rlg_test", fc.userID, target, acceptedAt, acceptedAt+5000))
		targetConn.sendBytes(deliveryFrameFromRaw(f, "delivery-conflict", "rlg_test", fc.userID, target, acceptedAt, acceptedAt+5000, json.RawMessage(`"different"`)))
		return true
	})
	if _, err := sender.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-conflict", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	}); err != nil {
		t.Fatalf("Request: %v", err)
	}
	select {
	case err := <-errCh:
		re := assertRelayCode(t, err, CodeProtocolError)
		_ = re
	case <-time.After(3 * time.Second):
		t.Fatal("conflicting duplicate delivery was not reported")
	}
	if got := handlerCalls.Load(); got != 1 {
		t.Fatalf("handler was invoked %d times, want exactly 1", got)
	}
}

func TestAsyncFailureStaysLocal(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnMessage(func(ctx context.Context, msg RelayMessage) error {
		return errors.New("local async failure")
	}); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	localErr := make(chan error, 1)
	receiver.OnError(func(err error) { localErr <- err })
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	receipt, err := sender.Send(context.Background(), SendOptions{
		TargetUserID: "peer-X",
		Data:         json.RawMessage(`{"event":"x"}`),
		Persist:      true,
	})
	if err != nil {
		t.Fatalf("Send: %v", err)
	}
	// A local receiver failure never changes the sender's accepted status.
	if receipt.Acceptance != AcceptanceAccepted {
		t.Fatalf("acceptance = %s, want accepted", receipt.Acceptance)
	}
	select {
	case <-localErr:
	case <-time.After(3 * time.Second):
		t.Fatal("local async failure was not reported")
	}
	time.Sleep(100 * time.Millisecond)
	if got := peer.count(frameResponse); got != 0 {
		t.Fatalf("receiver sent %d business responses for a failed async delivery, want 0", got)
	}
}

func TestReleaseIsSentAfterHandlerFailure(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnMessage(func(ctx context.Context, msg RelayMessage) error {
		return errors.New("fail")
	}); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)
	if _, err := sender.Send(context.Background(), SendOptions{
		TargetUserID: "peer-X",
		Data:         json.RawMessage("1"),
	}); err != nil {
		t.Fatalf("Send: %v", err)
	}
	// delivery_release returns the credit even though the handler failed.
	if !waitFor(t, 3*time.Second, func() bool { return peer.count(frameDeliveryRelese) >= 1 }) {
		t.Fatal("no delivery_release was sent after the handler failure")
	}
}

func TestCancelIntentDuringHandlerStopsIt(t *testing.T) {
	peer := newFakePeer(t)
	started := make(chan struct{})
	cancelled := make(chan struct{})
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{})
	if _, err := receiver.OnMessage(func(ctx context.Context, msg RelayMessage) error {
		close(started)
		select {
		case <-ctx.Done():
			close(cancelled)
			// The handler explicitly ends as cancelled; only that may be
			// reported as cancel_result=cancelled.
			return newRelayError(CodeCancelled, "handler observed the cancel signal")
		case <-time.After(10 * time.Second):
			return nil
		}
	}); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	if _, err := sender.Send(context.Background(), SendOptions{
		TargetUserID: "peer-X",
		Data:         json.RawMessage("1"),
	}); err != nil {
		t.Fatalf("Send: %v", err)
	}
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("handler never started")
	}
	deliveries := peer.sentFramesOfType(frameDelivery)
	if len(deliveries) == 0 {
		t.Fatal("no delivery recorded")
	}
	deliveryID, _ := deliveries[0].f.text("deliveryId")
	requestID, _ := deliveries[0].f.text("requestId")
	peer.connFor("peer-X").sendBytes(cancelToTargetFrame("cancel-1", requestID, deliveryID, "caller"))
	select {
	case <-cancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("handler context was not cancelled")
	}
	if !waitFor(t, 3*time.Second, func() bool { return peer.count(frameCancelResult) >= 1 }) {
		t.Fatal("no cancel_result was reported")
	}
	state, _ := peer.framesOfType(frameCancelResult)[0].f.text("cancelState")
	if state != "cancelled" {
		t.Fatalf("cancel_result state = %s, want cancelled", state)
	}
	// The credit is returned even though the handler ended in cancellation.
	if !waitFor(t, 3*time.Second, func() bool { return peer.count(frameDeliveryRelese) >= 1 }) {
		t.Fatal("no delivery_release after the cancelled handler")
	}
}

func TestCancelBeforeHandlerStartIsNotStarted(t *testing.T) {
	peer := newFakePeer(t)
	var messageCalls atomic.Int64
	block := make(chan struct{})
	started := make(chan struct{}, 1)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{handlerConcurrency: 1})
	if _, err := receiver.OnMessage(func(ctx context.Context, msg RelayMessage) error {
		messageCalls.Add(1)
		select {
		case started <- struct{}{}:
		default:
		}
		<-block
		return nil
	}); err != nil {
		t.Fatalf("OnMessage: %v", err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)

	if _, err := sender.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")}); err != nil {
		t.Fatalf("Send 1: %v", err)
	}
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("first handler never started")
	}
	if _, err := sender.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("2")}); err != nil {
		t.Fatalf("Send 2: %v", err)
	}
	if !waitFor(t, 3*time.Second, func() bool { return peer.sent(frameDelivery) == 2 }) {
		t.Fatal("second delivery missing")
	}
	// Cancel the queued delivery before its handler can start.
	second := peer.sentFramesOfType(frameDelivery)[1].f
	deliveryID, _ := second.text("deliveryId")
	requestID, _ := second.text("requestId")
	peer.connFor("peer-X").sendBytes(cancelToTargetFrame("cancel-2", requestID, deliveryID, "caller"))
	// Give the reader time to record the cancel intent while the delivery is
	// still queued behind the single worker.
	time.Sleep(200 * time.Millisecond)
	close(block)
	if !waitFor(t, 3*time.Second, func() bool { return peer.count(frameCancelResult) >= 1 }) {
		t.Fatal("no cancel_result for the queued delivery")
	}
	state, _ := peer.framesOfType(frameCancelResult)[0].f.text("cancelState")
	if state != "cancelled" {
		t.Fatalf("cancel_result = %s, want cancelled", state)
	}
	if got := messageCalls.Load(); got != 1 {
		t.Fatalf("handler ran %d times, want only the first delivery", got)
	}
}

func TestGettersAndSettersValidation(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	_ = client

	t.Run("offline", func(t *testing.T) {
		offline := newTestClient(t, newFakePeer(t), "human-A", testClientOptions{})
		_, err := offline.Send(context.Background(), SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")})
		assertRelayCode(t, err, CodeLocalOffline)
		_, err = offline.Request(context.Background(), RequestOptions{SendOptions: SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")}})
		assertRelayCode(t, err, CodeLocalOffline)
		_, err = offline.Cancel(context.Background(), "req-1")
		assertRelayCode(t, err, CodeLocalOffline)
		_, err = offline.GetHistory(context.Background(), HistoryQuery{GroupID: "rlg_x"})
		assertRelayCode(t, err, CodeLocalOffline)
	})

	t.Run("requestID", func(t *testing.T) {
		connectClient(t, client)
		_, err := client.Send(context.Background(), SendOptions{
			RequestID: "bad/../id", TargetUserID: "peer-X", Data: json.RawMessage("1"),
		})
		assertRelayCode(t, err, CodeInvalidArgument)
	})

	t.Run("timeouts", func(t *testing.T) {
		_, err := client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")},
			Timeout:     -1,
		})
		assertRelayCode(t, err, CodeInvalidArgument)
		_, err = client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")},
			Timeout:     500 * time.Millisecond,
		})
		assertRelayCode(t, err, CodeInvalidArgument)
		_, err = client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")},
			Timeout:     121 * time.Second,
		})
		assertRelayCode(t, err, CodeInvalidArgument)
		_, err = client.Request(context.Background(), RequestOptions{
			SendOptions:   SendOptions{TargetUserID: "peer-X", Data: json.RawMessage("1")},
			TimeoutPolicy: TimeoutPolicy("nonsense"),
		})
		assertRelayCode(t, err, CodeInvalidArgument)
	})

	t.Run("history", func(t *testing.T) {
		_, err := client.GetHistory(context.Background(), HistoryQuery{GroupID: "rlg_x", Limit: 101})
		assertRelayCode(t, err, CodeInvalidArgument)
		_, err = client.GetHistory(context.Background(), HistoryQuery{GroupID: ""})
		assertRelayCode(t, err, CodeInvalidArgument)
	})

	t.Run("handler-result-validation", func(t *testing.T) {
		receiver := newTestClient(t, peer, "peer-Y", testClientOptions{})
		if _, err := receiver.OnRequest(func(ctx context.Context, req RelayRequest) (json.RawMessage, error) {
			return json.RawMessage(`{not json`), nil
		}); err != nil {
			t.Fatalf("OnRequest: %v", err)
		}
		connectClient(t, receiver)
		_, err := client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{TargetUserID: "peer-Y", Data: json.RawMessage("1")},
			Timeout:     5 * time.Second,
		})
		assertRelayCode(t, err, CodeRemoteError)
	})
}
