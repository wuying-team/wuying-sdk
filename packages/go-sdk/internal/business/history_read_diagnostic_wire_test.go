package business

import (
	"bytes"
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"nhooyr.io/websocket"
	"sync/atomic"
	"testing"
	"time"
)

type diagnosticWireCredential struct{}

func (diagnosticWireCredential) GetCredential(context.Context) (sdk.Credential, error) {
	return sdk.Credential{Token: "token-for-diagnostic-user"}, nil
}

type diagnosticWireHistory struct {
	*historyFixture
	peer        *sdk.Client
	resolveWire bool
}

func (h *diagnosticWireHistory) ResolveVirtualGroupV1(ctx context.Context, cid, hint string) (*sdk.VirtualGroup, error) {
	if h.resolveWire {
		return h.peer.ResolveVirtualGroupV1(ctx, cid, hint)
	}
	return h.historyFixture.ResolveVirtualGroupV1(ctx, cid, hint)
}

func (h *diagnosticWireHistory) ReadHistoryPage(ctx context.Context, g string, a uint64, n int) (sdk.ReadHistoryPage, error) {
	return h.peer.ReadHistoryPage(ctx, g, a, n)
}

// The real frame decoder, pending-call dispatcher and historyScan retry path produce
// the typed cause. The business fixture supplies only the existing read binding.
func TestHistoryDiagnosticControlledWebSocketPreservesOriginalRetryAndCause(t *testing.T) {
	for _, phase := range []string{"resolve", "history_get"} {
		t.Run(phase, func(t *testing.T) {
			s, _, h := historyService(t)
			h.group.GroupID = "agv_diagnostic"
			var reads atomic.Int32
			var lookups atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				conn, e := websocket.Accept(w, r, nil)
				if e != nil {
					return
				}
				defer conn.CloseNow()
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				for {
					_, b, e := conn.Read(ctx)
					if e != nil {
						return
					}
					var f map[string]any
					if json.Unmarshal(b, &f) != nil {
						return
					}
					var out map[string]any
					switch f["t"] {
					case "hello":
						out = map[string]any{"t": "welcome", "v": 1, "sessionId": "diagnostic-session", "userId": "diagnostic-user", "platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(), "capability": sdk.CapabilityVirtualGroup, "runForm": sdk.RunFormAgentGateway}
						for _, key := range []string{"groupSyncMode", "streamMode", "identityKind", "receiveGroupMessages"} {
							if v, ok := f[key]; ok {
								out[key] = v
							}
						}
					case "call":
						if f["operation"] == sdk.OpResolveVirtualGroupV1 {
							lookups.Add(1)
							req, ok := f["request"].(map[string]any)
							if !ok || req["conversationId"] != "root" || len(req) != 1 {
								t.Error("original CID changed")
							}
							out = map[string]any{"t": "error", "frameId": f["frameId"], "code": "INTERNAL", "message": "PRIVATE_RAW_WIRE_BODY", "retryable": true}
							break
						}
						out = map[string]any{"t": "call_result", "frameId": f["frameId"], "operation": f["operation"], "result": map[string]any{"groups": []any{}, "nextCursor": "", "more": false, "changes": []any{}, "resetRequired": false, "serverTimeMs": time.Now().UnixMilli()}}
					case "history_get":
						reads.Add(1)
						out = map[string]any{"t": "error", "frameId": f["frameId"], "code": "PERSISTENCE_UNKNOWN", "message": "PRIVATE_RAW_WIRE_BODY", "retryable": true}
					case "ping":
						out = map[string]any{"t": "pong", "tsMs": f["tsMs"]}
					default:
						continue
					}
					raw, _ := json.Marshal(out)
					if conn.Write(ctx, websocket.MessageText, raw) != nil {
						return
					}
				}
			}))
			defer server.Close()
			cfg := sdk.DefaultConfig()
			cfg.InitialSync = &sdk.InitialSyncConfig{WaitForAllGroups: true}
			cfg.GatewayAddr = server.URL
			cfg.Store = s.db.State("diagnostic-wire")
			cfg.RunForm = sdk.RunFormAgentGateway
			cfg.DisableControlRelay = true
			cfg.AllowInsecureLoopback = true
			cfg.AcceptTimeout = time.Second
			cfg.SyncTimeout = time.Second
			cfg.ReconcileInterval = -1
			cfg.Heartbeat = time.Minute
			peer, e := sdk.New(cfg, diagnosticWireCredential{})
			if e != nil {
				t.Fatal(e)
			}
			defer peer.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			if e = peer.Connect(ctx); e != nil {
				t.Fatal(e)
			}
			var log bytes.Buffer
			s.logger = slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
			s.historyTransport = &diagnosticWireHistory{historyFixture: h, peer: peer, resolveWire: phase == "resolve"}
			_, e = s.ListConversationHistory(ctx, m.ConversationHistoryQuery{ConversationReadQuery: m.ConversationReadQuery{ConversationID: "root"}})
			expectBusinessCode(t, e, "SYNC_NOT_READY")
			var record map[string]any
			if phase == "resolve" {
				if json.Unmarshal(log.Bytes(), &record) != nil || record["resolveStep"] != "lookup" || record["transportCode"] != "INTERNAL" || record["hasBinding"] != false || record["lookupCalls"] != float64(1) || lookups.Load() != 1 || reads.Load() != 0 {
					t.Fatalf("owner resolver pipeline mismatch: %s", log.Bytes())
				}
			} else if json.Unmarshal(log.Bytes(), &record) != nil || record["phase"] != "history_get" || record["transportCode"] != "PERSISTENCE_UNKNOWN" || record["pageIndex"] != float64(0) || reads.Load() != 4 {
				t.Fatalf("real wire diagnostic/retry mismatch: reads=%d log=%s", reads.Load(), log.Bytes())
			}
			if bytes.Contains(log.Bytes(), []byte("PRIVATE_RAW")) {
				t.Fatal("wire error text leaked")
			}
		})
	}
}
