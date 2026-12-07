package agmessage

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"nhooyr.io/websocket"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// This is one public Client driving both real transport implementations. The
// control fixture only acknowledges one async request; relay's own suite owns
// the full protocol state machine.
func TestUnifiedClientRelaySendSharesIdentity(t *testing.T) {
	controlInstances := make(chan string, 1)
	controlRequests := make(chan string, 1)
	controlServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/relay/v1/ws" {
			http.NotFound(w, r)
			return
		}
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer func() { _ = conn.Close(websocket.StatusNormalClosure, "done") }()
		ctx := r.Context()
		for {
			_, raw, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var frame map[string]json.RawMessage
			if json.Unmarshal(raw, &frame) != nil {
				return
			}
			var kind string
			_ = json.Unmarshal(frame["type"], &kind)
			switch kind {
			case "hello":
				var instanceID, frameID string
				_ = json.Unmarshal(frame["clientInstanceId"], &instanceID)
				_ = json.Unmarshal(frame["frameId"], &frameID)
				controlInstances <- instanceID
				welcome, _ := json.Marshal(map[string]any{
					"version": 1, "type": "welcome", "frameId": frameID,
					"sessionId": "relay-session", "userId": "user-1",
					"serverTime": time.Now().UnixMilli(), "dedupEpoch": "epoch-1",
					"limits": map[string]any{"dataBytes": 131072, "frameBytes": 262144, "maxSyncTimeoutMs": 120000},
					"data":   nil,
				})
				_ = conn.Write(ctx, websocket.MessageText, welcome)
			case "request":
				var requestID string
				_ = json.Unmarshal(frame["requestId"], &requestID)
				controlRequests <- requestID
				ack, _ := json.Marshal(map[string]any{
					"version": 1, "type": "ack", "requestId": requestID,
					"groupId": "rlg_test", "status": "accepted",
					"acceptedAt": time.Now().UnixMilli(), "dedupExpiresAt": time.Now().Add(24 * time.Hour).UnixMilli(),
					"persisted": false, "data": nil, "error": nil,
				})
				_ = conn.Write(ctx, websocket.MessageText, ack)
			case "ping":
				var frameID string
				_ = json.Unmarshal(frame["frameId"], &frameID)
				pong, _ := json.Marshal(map[string]any{"version": 1, "type": "pong", "frameId": frameID, "data": nil})
				_ = conn.Write(ctx, websocket.MessageText, pong)
			}
		}
	}))
	defer controlServer.Close()

	messagePeer := newFakePeer(t)
	cfg := testConfig(messagePeer, newMemStore())
	cfg.DisableControlRelay = false
	rc := relay.DefaultConfig()
	rc.URL = strings.Replace(controlServer.URL, "http://", "ws://", 1) + "/relay/v1/ws"
	rc.PeerKind = relay.PeerKindDesktop
	rc.AllowInsecureLoopback = true
	cfg.ControlRelay = &rc
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()
	connectClientCtx(t, client)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := client.WaitRelayReady(ctx); err != nil {
		t.Fatalf("relay ready: %v", err)
	}
	receipt, err := client.RelaySend(ctx, relay.SendOptions{
		TargetUserID: "human-2", Data: json.RawMessage(`{"action":"create"}`),
	})
	if err != nil || receipt == nil || receipt.RequestID == "" {
		t.Fatalf("relay send: receipt=%+v err=%v", receipt, err)
	}
	select {
	case got := <-controlInstances:
		if got != client.ClientInstanceID() {
			t.Fatalf("control instance=%q message instance=%q", got, client.ClientInstanceID())
		}
	default:
		t.Fatal("relay hello was not observed")
	}
	select {
	case got := <-controlRequests:
		if got != receipt.RequestID {
			t.Fatalf("requestID=%q receipt=%q", got, receipt.RequestID)
		}
	default:
		t.Fatal("relay request was not observed")
	}
}
