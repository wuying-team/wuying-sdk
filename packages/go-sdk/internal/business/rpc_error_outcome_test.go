package business

import (
	"context"
	"encoding/json"
	"errors"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"nhooyr.io/websocket"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type rpcOutcomePeer struct {
	writes   atomic.Int32
	queries  atomic.Int32
	success  atomic.Bool
	mu       sync.Mutex
	original string
	response map[string]any
	timeout  float64
	policy   string
}

// Actual control relay socket and Service.rpc; only peer replies are synthetic.
func rpcOutcomeTransport(t *testing.T, s *Service, rpcCode int, reason string) (*Service, *rpcOutcomePeer) {
	t.Helper()
	p := &rpcOutcomePeer{}
	srv := httptest.NewServer(http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		ws, e := websocket.Accept(out, r, nil)
		if e != nil {
			return
		}
		defer ws.Close(websocket.StatusNormalClosure, "done")
		send := func(v any) bool {
			raw, e := json.Marshal(v)
			return e == nil && ws.Write(r.Context(), websocket.MessageText, raw) == nil
		}
		for {
			_, raw, e := ws.Read(r.Context())
			if e != nil {
				return
			}
			var req map[string]any
			if json.Unmarshal(raw, &req) != nil {
				return
			}
			now := time.Now().UnixMilli()
			switch req["type"] {
			case "hello":
				welcome := map[string]any{"version": 1, "type": "welcome", "frameId": req["frameId"], "sessionId": "rpc-test-session", "userId": "alice", "serverTime": now, "dedupEpoch": "epoch", "acceptSyncRequests": req["acceptSyncRequests"], "limits": map[string]any{"dataBytes": 10485760, "frameBytes": 21233664, "maxSyncTimeoutMs": 120000}, "data": nil}
				if req["requestFenceMode"] == "session_seq_v1" {
					welcome["requestFenceMode"] = "session_seq_v1"
				}
				if req["deliveryDedupMode"] == "server_once_v1" {
					welcome["deliveryDedupMode"] = "server_once_v1"
				}
				if !send(welcome) {
					return
				}
			case "ping":
				if !send(map[string]any{"version": 1, "type": "pong", "frameId": req["frameId"], "data": nil}) {
					return
				}
			case "request":
				p.writes.Add(1)
				id := text(req["requestId"])
				p.mu.Lock()
				p.original = id
				p.timeout, _ = req["timeoutMs"].(float64)
				p.policy = text(req["timeoutPolicy"])
				p.mu.Unlock()
				if !send(map[string]any{"version": 1, "type": "ack", "requestId": id, "groupId": "relay-group", "status": "accepted", "acceptedAt": now, "dedupExpiresAt": now + 60000, "persisted": false, "data": nil, "error": nil}) {
					return
				}
				failure := map[string]any{"code": rpcCode, "message": "timeout INTERNAL_ERROR private diagnostic"}
				if reason != "" {
					failure["data"] = map[string]any{"code": reason}
				}
				response := map[string]any{"version": 1, "type": "response", "requestId": id, "deliveryId": "delivery-" + id, "groupId": "relay-group", "senderUserId": "machine", "status": "completed", "persisted": false, "acceptedAt": now, "data": map[string]any{"jsonrpc": "2.0", "id": id, "result": nil, "error": failure}, "error": nil}
				p.mu.Lock()
				p.response = response
				p.mu.Unlock()
				if !send(response) {
					return
				}
			case "request_get":
				p.queries.Add(1)
				p.mu.Lock()
				original := p.original
				result := map[string]any{}
				for k, v := range p.response {
					if k != "version" && k != "type" {
						result[k] = v
					}
				}
				p.mu.Unlock()
				if req["requestId"] != original {
					t.Error("query changed original request ID")
					return
				}
				if p.success.Load() {
					result["data"] = map[string]any{"jsonrpc": "2.0", "id": original, "result": map[string]any{}}
				}
				if !send(map[string]any{"version": 1, "type": "request_state", "frameId": req["frameId"], "requestId": original, "groupId": "relay-group", "data": map[string]any{"lookup": "found", "acceptance": "accepted", "execution": "succeeded", "waiterState": "completed", "cancelState": "none", "dedupExpiresAt": now + 60000, "result": result}, "error": nil}) {
					return
				}
			case "response_ack":
			default:
				t.Errorf("unexpected control frame type %v", req["type"])
				return
			}
		}
	}))
	t.Cleanup(srv.Close)
	cfg := sdk.DefaultConfig()
	cfg.GatewayAddr = srv.URL
	cfg.DisableGroupMessage = true
	cfg.AllowInsecureLoopback = true
	cfg.Role = sdk.RoleHuman
	cfg.Store = s.state
	cfg.ControlRelay = &sdk.RelayConfig{URL: "ws" + strings.TrimPrefix(srv.URL, "http") + "/relay/v1/ws", PeerKind: sdk.RelayPeerHuman, AllowInsecureLoopback: true}
	client, e := sdk.New(cfg, receiptTestCredential{})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = client.Close() })
	wire := &Service{client: client, logger: s.logger}
	s.request = wire.rpc
	s.lookupRequest = client.RelayGetRequest
	return wire, p
}
func TestBusinessRelayUsesEffectiveContextBudget(t *testing.T) {
	for _, tc := range []struct {
		name     string
		parent   time.Duration
		min, max float64
	}{
		{"ordinary-cap", 90 * time.Second, 28000, 30000},
		{"short-parent", 5 * time.Second, 3000, 5000},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, target := webService(t)
			wire, peer := rpcOutcomeTransport(t, s, -32603, "timeout")
			parent, stop := context.WithTimeout(context.Background(), tc.parent)
			defer stop()
			ctx, cancel, err := s.Context(parent)
			if err != nil {
				t.Fatal(err)
			}
			defer cancel()
			_, _ = wire.rpc(ctx, target, "gateway.newSession", map[string]any{}, "original-budget")
			peer.mu.Lock()
			timeout, policy, original := peer.timeout, peer.policy, peer.original
			peer.mu.Unlock()
			if timeout < tc.min || timeout > tc.max {
				t.Fatalf("wire timeout %v outside effective budget [%v,%v]", timeout, tc.min, tc.max)
			}
			if policy != "continue" || original != "original-budget" || peer.writes.Load() != 1 {
				t.Fatalf("changed request/cancellation/retry semantics: %s %s %d", policy, original, peer.writes.Load())
			}
			cancel()
			_, _ = wire.rpc(ctx, target, "gateway.newSession", map[string]any{}, "cancelled-budget")
			if peer.writes.Load() != 1 {
				t.Fatal("cancelled call dispatched another write")
			}
		})
	}
}
func TestRPCInternalErrorDoesNotFinalizeOriginalMutation(t *testing.T) {
	for _, tc := range []struct {
		name         string
		rpcCode      int
		reason, code string
	}{{"internal-timeout", -32603, "timeout", "TIMEOUT"}, {"internal", -32603, "internal_error", "OUTCOME_UNKNOWN"}, {"internal-no-detail", -32603, "", "OUTCOME_UNKNOWN"}, {"server-timeout", -32005, "", "TIMEOUT"}} {
		t.Run(tc.name, func(t *testing.T) {
			s, target := webService(t)
			_, peer := rpcOutcomeTransport(t, s, tc.rpcCode, tc.reason)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			r := ref(target.RuntimeID, "root")
			params := map[string]any{"conversationId": "root", "pinned": true}
			_, e := s.Mutate(ctx, r, "gateway.updateSession", params, "original-mutation", params)
			var b *m.BusinessError
			if !errors.As(e, &b) || b.Outcome != "unknown" || b.Code != tc.code {
				t.Errorf("original result must be %s/unknown, got %v", tc.code, e)
			}
			state := s.Scope(target)
			var rec operationRecord
			exists, e := state.get(ctx, "operation/original-mutation", &rec)
			if e != nil || !exists {
				t.Fatal("missing original intent", e)
			}
			if rec.State != "pending" {
				t.Errorf("remote error prematurely finalized mutation as %s", rec.State)
			}
			receipt, e := s.CommandReceipt(ctx, m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ConversationID: r.ConversationID, ClientCommandID: "original-mutation"})
			if e != nil || receipt.State != "unknown" {
				t.Errorf("error-envelope lookup cannot finalize: %+v %v", receipt, e)
			}
			_, e = s.Mutate(ctx, r, "gateway.updateSession", params, "original-mutation", params)
			if !errors.As(e, &b) || b.Outcome != "unknown" {
				t.Errorf("same mutation must remain unknown: %v", e)
			}
			if peer.writes.Load() != 1 {
				t.Fatal("write replayed", peer.writes.Load())
			}
			// Reopening the owner over the original database still only queries the old key.
			reopened := NewService(nil, s.db, s.logger)
			defer reopened.cancel()
			reopened.state = s.state
			copy := *target
			reopened.targets[copy.RuntimeID] = &copy
			reopened.directory[copy.RuntimeID] = &copy
			reopened.directoryAt = time.Now()
			reopened.request = s.request
			reopened.lookupRequest = s.lookupRequest
			receipt, e = reopened.CommandReceipt(ctx, m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ConversationID: r.ConversationID, ClientCommandID: "original-mutation"})
			if e != nil || receipt.State != "unknown" {
				t.Errorf("reopen finalized unknown: %+v %v", receipt, e)
			}
			peer.success.Store(true)
			receipt, e = reopened.CommandReceipt(ctx, m.CommandReceiptRef{RuntimeRef: r.RuntimeRef, ConversationID: r.ConversationID, ClientCommandID: "original-mutation"})
			if e != nil || receipt.State != "succeeded" {
				t.Errorf("authoritative original response must recover: %+v %v", receipt, e)
			}
			if peer.writes.Load() != 1 {
				t.Fatal("reopen replayed write")
			}
		})
	}
}

func TestRPCOtherErrorsRetainExplicitMappingWithoutMessageHeuristics(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		rpcCode               int
		reason, code, outcome string
	}{
		{"conflict", -32000, "conflict", "CONFLICT", "confirmed"},
		{"invalid-param", -32602, "invalid_param", "INVALID_ARGUMENT", "confirmed"},
		{"internal-with-conflict-detail", -32603, "conflict", "OUTCOME_UNKNOWN", "unknown"},
		{"unregistered-text-not-timeout", -32000, "other", "BUSINESS_REJECTED", "confirmed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, target := webService(t)
			wire, peer := rpcOutcomeTransport(t, s, tc.rpcCode, tc.reason)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, e := wire.rpc(ctx, target, "gateway.updateSession", map[string]any{"conversationId": "root"}, "original-single-call")
			var b *m.BusinessError
			if !errors.As(e, &b) || b.Code != tc.code || b.Outcome != tc.outcome {
				t.Fatalf("want %s/%s got %v", tc.code, tc.outcome, e)
			}
			if peer.writes.Load() != 1 {
				t.Fatal("request replayed")
			}
		})
	}
}
