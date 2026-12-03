package business

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"nhooyr.io/websocket"
)

// Existing history is intentionally absent from the recent-group preload. Only
// the business read/write path may activate it; no manual sync is called here.
func TestColdConversationBusinessPathsActivateHistory(t *testing.T) {
	for _, mode := range []string{"read"} {
		t.Run(mode, func(t *testing.T) {
			s, target := fixture(t)
			cfg, err := config.MergeToInternal(&config.UserConfig{InitialSync: &config.InitialSyncConfig{ReadyGroupLimit: 1}})
			if err != nil {
				t.Fatal(err)
			}
			s.auth = &Authentication{cfg: cfg}
			s.directory[target.RuntimeID] = target
			s.directoryAt = time.Now()
			var reads atomic.Int32
			group := map[string]any{"groupId": "agv_cold", "conversationId": "root", "conversationIdIm": "agc_cold", "controllerUserId": "machine", "status": "ready", "persistedSeq": 1, "joinedAfterSeq": 0, "membershipGeneration": 1, "memberRevision": 1, "createdAtMs": 1, "lastMessageAtMs": 1, "activityAtMs": 1, "joinedAtMs": 1}
			warm := map[string]any{}
			for k, v := range group {
				warm[k] = v
			}
			warm["groupId"] = "agv_warm"
			warm["conversationId"] = "warm"
			warm["conversationIdIm"] = "agc_warm"
			warm["persistedSeq"] = 0
			env := Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("1", "Existing cold history")}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				ws, e := websocket.Accept(w, r, nil)
				if e != nil {
					return
				}
				defer ws.Close(websocket.StatusNormalClosure, "done")
				for {
					_, raw, e := ws.Read(r.Context())
					if e != nil {
						return
					}
					var req map[string]any
					if json.Unmarshal(raw, &req) != nil {
						return
					}

					resp := map[string]any{"frameId": req["frameId"]}
					switch req["t"] {
					case "hello":
						resp = map[string]any{"t": "welcome", "v": 1, "sessionId": "local", "userId": "alice", "platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(), "capability": "virtual_group_v1", "runForm": "agent_gateway", "identityKind": req["identityKind"], "receiveGroupMessages": req["receiveGroupMessages"], "groupSyncMode": req["groupSyncMode"]}
					case "call":
						resp["t"] = "call_result"
						resp["operation"] = req["operation"]
						result := map[string]any{"groups": []any{warm, group}, "nextCursor": "", "more": false}
						if req["operation"] == sdk.OpListRecentVirtualGroups {
							result = map[string]any{"groups": []any{warm}, "selectionComplete": true, "indexSource": "redis", "indexGeneration": "g1", "indexUpdatedAtMs": 1}
						}
						if req["operation"] == sdk.OpResolveVirtualGroupV1 {
							result = group
						}
						if req["operation"] == sdk.OpGetVirtualGroup {
							result = group
							if request, ok := req["request"].(map[string]any); ok && request["groupId"] == "agv_warm" {
								result = warm
							}
						}
						if req["operation"] == sdk.OpListVirtualGroupsV1 || req["operation"] == sdk.OpGetVirtualGroupsV1 {
							result = map[string]any{"groups": []any{group}, "nextCursor": "", "more": false}
						}
						if req["operation"] == sdk.OpGetVirtualGroupsV1 {
							result["unavailable"] = []any{}
						}
						if req["operation"] == sdk.OpListGroupChangesV1 {
							result = map[string]any{"changes": []any{}, "nextCursor": "tail", "more": false, "resetRequired": false, "serverTimeMs": time.Now().UnixMilli()}
						}
						resp["result"] = result
					case "history_get":
						resp["t"] = "history_page"
						resp["groupId"] = req["groupId"]
						resp["snapshotMaxSeq"] = "1"
						resp["nextAfterSeq"] = "1"
						resp["more"] = false
						resp["records"] = []any{}
						if req["groupId"] == "agv_cold" {
							reads.Add(1)
							resp["records"] = []any{map[string]any{"seq": "1", "messageId": "old", "clientMessageId": "old", "senderUserId": "machine", "data": env}}
						} else {
							resp["snapshotMaxSeq"] = "0"
							resp["nextAfterSeq"] = "0"
						}
					case "ping":
						resp = map[string]any{"t": "pong", "tsMs": req["tsMs"]}
					default:
						continue
					}
					raw, _ = json.Marshal(resp)
					if ws.Write(r.Context(), websocket.MessageText, raw) != nil {
						return
					}
				}
			}))
			defer srv.Close()
			transport := sdk.DefaultConfig()
			transport.RunForm = sdk.RunFormAgentGateway
			transport.Role = sdk.RoleHuman
			transport.ReceiveMode = sdk.ReceiveFull
			transport.GatewayAddr = srv.URL
			transport.AllowInsecureLoopback = true
			transport.DisableControlRelay = true
			transport.InitialSync = &sdk.InitialSyncConfig{ReadyGroupLimit: 1}
			transport.Store = s.state
			transport.ReconcileInterval = -1
			client, e := sdk.New(transport, receiptTestCredential{})
			if e != nil {
				t.Fatal(e)
			}
			defer client.Close()
			client.OnError(func(err error) { t.Errorf("unexpected transport error: %v", err) })
			s.client = client
			_, e = client.OnDurableMessage(s.receive)
			if e != nil {
				t.Fatal(e)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if e = client.Connect(ctx); e != nil {
				t.Fatal(e)
			}
			s.messageVerified = true
			if reads.Load() != 0 {
				t.Fatal("cold history was preloaded")
			}
			view, e := s.ConversationView(ctx, "runtime", "root")
			if e != nil || len(view.Conversations) != 1 || view.Conversations[0].Name != "Existing cold history" {
				t.Fatalf("view=%+v err=%v", view, e)
			}
			first := reads.Load()
			if first == 0 {
				t.Fatal("cold history not activated")
			}
			if _, e = s.ConversationView(ctx, "runtime", "root"); e != nil {
				t.Fatal(e)
			}
			if reads.Load() != first {
				t.Fatal("warm read repeated history")
			}
			// A cached, authorized scope remains readable after the live target disappears.
			if e = s.state.save(ctx, "runtime/runtime", cachedTarget{RuntimeID: "runtime", Machine: "machine", Tenant: "tenant", Installation: "install"}); e != nil {
				t.Fatal(e)
			}
			s.mu.Lock()
			delete(s.targets, "runtime")
			s.mu.Unlock()
			cached, e := s.ConversationView(ctx, "runtime", "root")
			if e != nil || len(cached.Conversations) != 1 {
				t.Fatalf("cache=%+v err=%v", cached, e)
			}
			if reads.Load() != first {
				t.Fatal("cached read initiated network sync")
			}
		})
	}
}
