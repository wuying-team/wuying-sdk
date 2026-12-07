package relay

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestBroadcastRequestReturnsFirstResponseAndEmitsEveryDistinctResponse(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "device-A", testClientOptions{})
	client.cfg.PeerKind = PeerKindDesktop
	connectClient(t, client)
	replies := make(chan *Response, 4)
	late := make(chan *Response, 1)
	client.OnBroadcastResponse(func(response *Response) { replies <- response })
	client.OnLateResponse(func(response *Response) { late <- response })
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		requestID, _ := f.text("requestId")
		targetID, _ := f.text("targetUserId")
		acceptedAt := peer.serverNow()
		// One device answers before admission ACK, the other afterwards.
		fc.sendBytes(completionResponse(requestID, "delivery-mobile", "rlg_shared", targetID, json.RawMessage(`{"device":"mobile"}`), true))
		fc.sendBytes(ackFrame(requestID, "rlg_shared", acceptedAt, acceptedAt+60_000, true))
		second := completionResponse(requestID, "delivery-web", "rlg_shared", targetID, json.RawMessage(`{"device":"web"}`), true)
		fc.sendBytes(second)
		fc.sendBytes(failedBroadcastResponse(requestID, "delivery-tablet", "rlg_shared", targetID))
		fc.sendBytes(second) // Retransmission must not execute the observer twice.
		return true
	})
	first, err := client.RequestBroadcast(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "broadcast-1", TargetUserID: "human-A", Data: json.RawMessage(`{"action":"status"}`), Persist: true, AllowHistoryPull: true},
		Timeout:     5 * time.Second,
	})
	if err != nil {
		t.Fatalf("RequestBroadcast: %v", err)
	}
	if first.RequestID != "broadcast-1" || first.GroupID != "rlg_shared" || first.DeliveryID != "delivery-mobile" || first.Status != ResponseCompleted {
		t.Fatalf("broadcast did not return the first response: %+v", first)
	}
	seen := map[string]ResponseStatus{}
	for len(seen) < 3 {
		select {
		case response := <-replies:
			if response.RequestID != first.RequestID || !response.Persisted {
				t.Fatalf("response lost parent correlation: %+v", response)
			}
			seen[response.DeliveryID] = response.Status
		case <-time.After(2 * time.Second):
			t.Fatalf("missing broadcast response, seen=%+v", seen)
		}
	}
	if seen["delivery-mobile"] != ResponseCompleted || seen["delivery-web"] != ResponseCompleted || seen["delivery-tablet"] != ResponseFailed {
		t.Fatalf("one device response was lost: %+v", seen)
	}
	select {
	case extra := <-replies:
		t.Fatalf("duplicate response emitted: %+v", extra)
	case <-time.After(50 * time.Millisecond):
	}
	select {
	case extra := <-late:
		t.Fatalf("broadcast response was misclassified as legacy late response: %+v", extra)
	default:
	}
}

func failedBroadcastResponse(requestID, deliveryID, groupID, senderUserID string) []byte {
	b := newFrameBuilder(frameResponse)
	b.str("requestId", requestID)
	b.str("deliveryId", deliveryID)
	b.str("groupId", groupID)
	b.str("senderUserId", senderUserID)
	b.str("status", "failed")
	b.boolean("persisted", true)
	b.integer("acceptedAt", time.Now().UnixMilli())
	b.rawField("data", json.RawMessage(`{"reason":"busy"}`))
	b.rawField("error", json.RawMessage(`{"code":"REMOTE_ERROR","message":"device failed","acceptance":"accepted","execution":"failed"}`))
	raw, _ := b.finish()
	return raw
}

func TestHumanCannotAccidentallyUseBroadcastRequest(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, client)
	if _, err := client.RequestBroadcast(context.Background(), RequestOptions{
		SendOptions: SendOptions{TargetUserID: "device-A", Data: json.RawMessage(`null`)},
	}); err == nil {
		t.Fatal("a human request must not silently turn into broadcast handling")
	}
	if peer.count(frameRequest) != 0 {
		t.Fatal("invalid human broadcast request reached the wire")
	}
}

func TestBroadcastAckDoesNotSettleAndRetryWaitsForFirstResponse(t *testing.T) {
	peer := newFakePeer(t)
	client := newTestClient(t, peer, "device-A", testClientOptions{acceptTimeout: 150 * time.Millisecond})
	client.cfg.PeerKind = PeerKindDesktop
	connectClient(t, client)
	requests := make(chan string, 2)
	peer.onFrame(frameRequest, func(fc *fakeConn, f *frame) bool {
		requestID, _ := f.text("requestId")
		acceptedAt := peer.serverNow()
		fc.sendBytes(ackFrame(requestID, "rlg_shared", acceptedAt, acceptedAt+60_000, false))
		requests <- requestID
		return true
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	type result struct {
		response *Response
		err      error
	}
	done := make(chan result, 1)
	go func() {
		response, err := client.RequestBroadcast(ctx, RequestOptions{
			SendOptions: SendOptions{RequestID: "broadcast-retry", TargetUserID: "human-A", Data: json.RawMessage(`null`)},
		})
		done <- result{response, err}
	}()
	select {
	case <-requests:
	case <-time.After(2 * time.Second):
		t.Fatal("broadcast request was not sent")
	}
	select {
	case got := <-done:
		t.Fatalf("ACK alone settled broadcast: %+v", got)
	case <-time.After(50 * time.Millisecond):
	}
	peer.lastConn().sendBytes(failedBroadcastResponse("broadcast-retry", "delivery-first", "rlg_shared", "human-A"))
	select {
	case got := <-done:
		if got.err != nil || got.response == nil || got.response.Status != ResponseFailed {
			t.Fatalf("failed business response must complete transport wait: %+v", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("first response did not settle broadcast")
	}
}

func TestBroadcastRetryRetainsFirstResponseContract(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressAck = true
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "device-A", testClientOptions{acceptTimeout: 150 * time.Millisecond})
	client.cfg.PeerKind = PeerKindDesktop
	connectClient(t, client)

	_, err := client.RequestBroadcast(context.Background(), RequestOptions{
		SendOptions: SendOptions{RequestID: "broadcast-retry-unknown", TargetUserID: "human-A", Data: json.RawMessage(`{"action":"ping"}`)},
		Timeout:     5 * time.Second,
	})
	first := assertRelayCode(t, err, CodeAcceptTimeout)
	if first.RetryEnvelope == nil || !first.RetryEnvelope.Broadcast {
		t.Fatalf("uncertain broadcast must carry broadcast retry mode: %+v", first)
	}

	type result struct {
		out *RetryResult
		err error
	}
	done := make(chan result, 1)
	go func() {
		out, retryErr := client.Retry(context.Background(), *first.RetryEnvelope)
		done <- result{out, retryErr}
	}()
	if !waitFor(t, 3*time.Second, func() bool { return len(peer.framesOfType(frameRequest)) == 2 }) {
		t.Fatal("broadcast retry did not reach the wire")
	}
	frames := peer.framesOfType(frameRequest)
	if string(frames[0].raw) != string(frames[1].raw) {
		t.Fatalf("broadcast retry changed immutable bytes:\n%s\n%s", frames[0].raw, frames[1].raw)
	}
	peer.lastConn().sendBytes(completionResponse("broadcast-retry-unknown", "delivery-retried", "rlg_shared", "human-A", json.RawMessage(`{"ok":true}`), false))
	select {
	case got := <-done:
		if got.err != nil || got.out == nil || got.out.Receipt != nil || got.out.Response == nil || got.out.Response.DeliveryID != "delivery-retried" {
			t.Fatalf("broadcast retry must return first response, got=%+v", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("broadcast retry did not settle on first response")
	}
}

func TestBroadcastDeadlineEndsWaitButContinuePolicyStillObservesReplies(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressDelivery = true
	client := newTestClient(t, peer, "device-A", testClientOptions{acceptTimeout: 5 * time.Second})
	client.cfg.PeerKind = PeerKindDesktop
	connectClient(t, client)
	replies := make(chan *Response, 2)
	client.OnBroadcastResponse(func(response *Response) { replies <- response })

	_, err := client.RequestBroadcast(context.Background(), RequestOptions{
		SendOptions:   SendOptions{RequestID: "broadcast-timeout", TargetUserID: "human-A", Data: json.RawMessage(`null`)},
		Timeout:       time.Second,
		TimeoutPolicy: TimeoutPolicyContinue,
	})
	re := assertRelayCode(t, err, CodeResponseTimeout)
	if re.Acceptance != AcceptanceAccepted || re.RetryEnvelope == nil || !re.RetryEnvelope.Broadcast {
		t.Fatalf("timeout lost admitted broadcast state: %+v", re)
	}
	peer.lastConn().sendBytes(completionResponse("broadcast-timeout", "delivery-after-timeout", "rlg_shared", "human-A", json.RawMessage(`{"ok":true}`), false))
	select {
	case response := <-replies:
		if response.DeliveryID != "delivery-after-timeout" {
			t.Fatalf("wrong post-timeout response: %+v", response)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("post-timeout broadcast response was not observed")
	}
}
