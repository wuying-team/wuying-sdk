package relay

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestGetHistoryFollowsEmptyCursorPages(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)

	var calls atomic.Int64
	peer.onFrame(frameHistoryGet, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		groupID, _ := f.text("groupId")
		switch calls.Add(1) {
		case 1:
			if cursor, ok, _ := f.optText("cursor"); ok {
				t.Errorf("first page must not carry a cursor, got %q", cursor)
			}
			// Empty records with a non-null cursor is "continue", not "end".
			fc.sendBytes(historyPageFrame(frameID, groupID, nil, "cursor-1", "42"))
		case 2:
			cursor, _, _ := f.optText("cursor")
			if cursor != "cursor-1" {
				t.Errorf("second page cursor = %q, want cursor-1", cursor)
			}
			fc.sendBytes(historyPageFrame(frameID, groupID, []json.RawMessage{
				historyRecord("41", "outgoing", "request", "req-001", json.RawMessage(`{"action":"getStatus"}`)),
			}, "", "42"))
		default:
			t.Errorf("unexpected extra history request")
		}
		return true
	})

	page, err := client.GetHistory(context.Background(), HistoryQuery{GroupID: "rlg_test"})
	if err != nil {
		t.Fatalf("GetHistory: %v", err)
	}
	if page.Pages != 2 {
		t.Fatalf("pages = %d, want 2", page.Pages)
	}
	if len(page.Records) != 1 {
		t.Fatalf("records = %d, want 1", len(page.Records))
	}
	rec := page.Records[0]
	if rec.Seq != "41" || rec.RequestID != "req-001" || rec.Direction != DirectionOutgoing ||
		rec.RecordType != RecordTypeRequest || !rec.AllowHistoryPull || !rec.Persisted {
		t.Fatalf("record = %+v", rec)
	}
	if string(rec.Data) != `{"action":"getStatus"}` {
		t.Fatalf("record data = %s", rec.Data)
	}
	if page.NextCursor != "" || page.SnapshotMaxSeq != "42" {
		t.Fatalf("page = %+v", page)
	}
	// History never invokes a business handler and never mutates dedup.
	if got := peer.count(frameDeliveryRelese); got != 0 {
		t.Fatalf("history produced %d delivery_release frames", got)
	}
}

func TestGetRequestServerAnswer(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)
	peer.onFrame(frameRequestGet, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		requestID, _ := f.text("requestId")
		// The recorded result is a full response payload: the business data must be
		// recoverable from the state answer, not just a status.
		result := []byte(`{"requestId":"req-state-1","deliveryId":"d-1","groupId":"rlg_test",` +
			`"senderUserId":"agi-1","status":"failed","persisted":false,"data":{"status":"running"},` +
			`"error":{"code":"REMOTE_ERROR","message":"peer failed","remoteCode":"RESOURCE_NOT_READY",` +
			`"acceptance":"accepted","execution":"failed"}}`)
		fc.sendBytes(requestStateFrame(frameID, requestID, "rlg_test", "found", "accepted",
			"succeeded", "timed_out", "none", 1790086400000, result))
		return true
	})
	state, err := client.GetRequest(context.Background(), "req-state-1")
	if err != nil {
		t.Fatalf("GetRequest: %v", err)
	}
	if state.Lookup != LookupFound || state.Acceptance != AcceptanceAccepted ||
		state.Execution != ExecutionSucceeded || state.WaiterState != WaiterTimedOut ||
		state.CancelState != CancelStateNone || state.DedupExpiresAt != 1790086400000 {
		t.Fatalf("state = %+v", state)
	}
	if state.Result == nil {
		t.Fatalf("a recorded result must not be dropped: %+v", state)
	}
	if state.Result.Status != ResponseFailed {
		t.Fatalf("result status = %s, want failed", state.Result.Status)
	}
	if state.Result.Error == nil || state.Result.Error.RemoteCode != "RESOURCE_NOT_READY" {
		t.Fatalf("remote code was lost: %+v", state.Result.Error)
	}
	if string(state.Result.Data) != `{"status":"running"}` {
		t.Fatalf("business data was lost: %s", state.Result.Data)
	}
	if state.Result.DeliveryID != "d-1" || state.Result.SenderUserID != "agi-1" {
		t.Fatalf("correlation fields were lost: %+v", state.Result)
	}
}

func TestGetRequestUnknownOrExpiredIsASuccessfulAnswer(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)
	peer.onFrame(frameRequestGet, func(fc *fakeConn, f *frame) bool {
		frameID, _ := f.text("frameId")
		requestID, _ := f.text("requestId")
		fc.sendBytes(requestStateFrame(frameID, requestID, "", "unknown_or_expired", "unknown",
			"unknown", "disconnected", "unknown", 0, nil))
		return true
	})
	state, err := client.GetRequest(context.Background(), "req-missing")
	if err != nil {
		t.Fatalf("GetRequest must succeed for a lookup miss: %v", err)
	}
	if state.Lookup != LookupUnknownOrExpired || state.Result != nil {
		t.Fatalf("state = %+v", state)
	}
}

func TestGetRequestLocalPendingWaiter(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 10 * time.Second})
	connectClient(t, client)
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = client.Request(context.Background(), RequestOptions{
			SendOptions: SendOptions{RequestID: "req-live", TargetUserID: "peer-X", Data: json.RawMessage("1")},
			Timeout:     10 * time.Second,
		})
	}()
	// 服务端发出 ACK 不等于 SDK 已处理 ACK；等本地事实，避免 race/高负载下抢先查询。
	if !waitFor(t, 3*time.Second, func() bool {
		client.mu.Lock()
		defer client.mu.Unlock()
		pending := client.pendingSync["req-live"]
		return pending != nil && pending.accepted
	}) {
		t.Fatal("ack was not applied to the local pending request")
	}
	state, err := client.GetRequest(context.Background(), "req-live")
	if err != nil {
		t.Fatalf("GetRequest: %v", err)
	}
	if state.Lookup != LookupFound || state.WaiterState != WaiterWaiting || state.Acceptance != AcceptanceAccepted {
		t.Fatalf("local state = %+v", state)
	}
	// The local answer did not need a server round trip.
	if got := peer.count(frameRequestGet); got != 0 {
		t.Fatalf("server queries = %d, want 0", got)
	}
	_ = client.Close()
	<-done
}

func TestRequestFailureIsIndependentOfLateResult(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 5 * time.Second})
	connectClient(t, client)
	late := make(chan *Response, 2)
	client.OnLateResponse(func(resp *Response) { late <- resp })

	_, err := client.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-race", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     4 * time.Second,
	})
	re := assertRelayCode(t, err, CodeResponseTimeout)
	if re.RetryEnvelope == nil {
		t.Fatal("timeout error must keep the retry envelope")
	}
	// Two late results: the first is surfaced, duplicates are suppressed.
	conn := peer.lastConn()
	conn.sendBytes(completionResponse("req-race", "delivery-race", "rlg_test", "peer-X", json.RawMessage("1"), false))
	select {
	case <-late:
	case <-time.After(3 * time.Second):
		t.Fatal("late result not observed")
	}
	conn.sendBytes(completionResponse("req-race", "delivery-race", "rlg_test", "peer-X", json.RawMessage("1"), false))
	select {
	case <-late:
		t.Fatal("duplicate late result delivered twice")
	case <-time.After(200 * time.Millisecond):
	}
}

func TestClientErrorFrameForBusinessRequest(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		requestID, _ := f.text("requestId")
		fc.sendBytes(errorFrame("", requestID, "PEER_OFFLINE", "target relay session is gone"))
		return true
	})
	_, err := client.Request(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "req-offline", TargetUserID: "peer-X", Data: json.RawMessage("1")},
		Timeout:     5 * time.Second,
	})
	re := assertRelayCode(t, err, CodePeerOffline)
	if re.RequestID != "req-offline" {
		t.Fatalf("requestId = %q", re.RequestID)
	}
	if re.RetryEnvelope == nil {
		t.Fatal("business failure must keep the retry envelope")
	}
}

func TestErrorsAsAndIsWork(t *testing.T) {
	err := newRelayError(CodeBusy, "full")
	var re *RelayError
	if !errors.As(error(err), &re) {
		t.Fatal("errors.As failed")
	}
	if !errors.Is(err, &RelayError{Code: CodeBusy}) {
		t.Fatal("errors.Is by code failed")
	}
	if errors.Is(err, &RelayError{Code: CodePeerOffline}) {
		t.Fatal("errors.Is matched the wrong code")
	}
}
