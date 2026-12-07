package relay

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

// A completed handler must return execution credit before its response ACK.
// The separate inbound delivery capacity continues to bound unacknowledged work.
func TestResponseAckWaitDoesNotHoldHandlerCredit(t *testing.T) {
	peer := newFakePeer(t)
	peer.suppressResponseAck = true
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{handlerConcurrency: 1})
	_, err := receiver.OnRequest(func(context.Context, RelayRequest) (json.RawMessage, error) { return json.RawMessage(`"ok"`), nil })
	if err != nil {
		t.Fatal(err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{})
	connectClient(t, sender)
	for _, id := range []string{"credit-first", "credit-next"} {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		r, err := sender.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: id, TargetUserID: "peer-X", Data: json.RawMessage(`"probe"`)}, Timeout: 5 * time.Second})
		cancel()
		if err != nil {
			t.Fatalf("%s stalled behind a completed handler's response ACK: %v", id, err)
		}
		if string(r.Data) != `"ok"` {
			t.Fatal("wrong response")
		}
	}
}
