package business

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/config"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"nhooyr.io/websocket"
	"sync/atomic"
	"testing"
	"time"
)

func TestColdConversationOwnerLookupAndActivationBoundaries(t *testing.T) {
	for _, mode := range []string{"positive", "unauthorized", "foreign-controller", "zero-generation", "foreign-batch", "changed-generation", "activation-incomplete", "changed-after-sync"} {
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
			var lookups, pages, batches atomic.Int32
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
						if req["operation"] == sdk.OpResolveVirtualGroupV1 {
							lookups.Add(1)
							request := req["request"].(map[string]any)
							if request["conversationId"] != "root" || request["controllerUserId"] != "machine" || len(request) != 2 || req["proof"] != nil {
								t.Error("wrong original owner locator")
							}
							if mode == "unauthorized" {
								resp = map[string]any{"t": "error", "frameId": req["frameId"], "code": "UNAUTHORIZED", "retryable": false, "message": "PRIVATE_BODY"}
							} else {
								clone := map[string]any{}
								for k, v := range group {
									clone[k] = v
								}
								if mode == "foreign-controller" {
									clone["controllerUserId"] = "foreign"
								}
								if mode == "zero-generation" {
									clone["membershipGeneration"] = 0
								}
								result = clone
							}
						}
						if req["operation"] == sdk.OpListVirtualGroupsV1 {
							n := pages.Add(1)
							result = map[string]any{"groups": []any{}, "nextCursor": fmt.Sprintf("opaque-%d", n), "more": true}
						}
						if req["operation"] == sdk.OpGetVirtualGroupsV1 {
							batches.Add(1)
							if mode == "changed-generation" {
								clone := map[string]any{}
								for k, v := range group {
									clone[k] = v
								}
								clone["membershipGeneration"] = 2
								result = map[string]any{"groups": []any{clone}, "unavailable": []any{}}
							}
							if mode == "foreign-batch" {
								clone := map[string]any{}
								for k, v := range group {
									clone[k] = v
								}
								clone["conversationId"] = "foreign"
								result = map[string]any{"groups": []any{clone}, "unavailable": []any{}}
							}
							if mode == "changed-after-sync" && reads.Load() > 0 {
								clone := map[string]any{}
								for k, v := range group {
									clone[k] = v
								}
								clone["membershipGeneration"] = 2
								result = map[string]any{"groups": []any{clone}, "unavailable": []any{}}
							}
						}
						if resp["t"] != "error" {
							resp["result"] = result
						}
					case "history_get":
						resp["t"] = "history_page"
						resp["groupId"] = req["groupId"]
						resp["snapshotMaxSeq"] = "1"
						resp["nextAfterSeq"] = "1"
						resp["more"] = false
						resp["records"] = []any{}
						if req["groupId"] == "agv_cold" {
							reads.Add(1)
							if mode == "activation-incomplete" {
								continue
							}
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
			var log bytes.Buffer
			s.logger = slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug}))
			callCtx := ctx
			stop := func() {}
			if mode == "activation-incomplete" {
				callCtx, stop = context.WithTimeout(ctx, 250*time.Millisecond)
			}
			defer stop()
			view, err := s.ConversationView(callCtx, "runtime", "root")
			if mode == "positive" {
				if err != nil || len(view.Conversations) != 1 || view.Conversations[0].Name != "Existing cold history" {
					t.Fatalf("cold owner view failed: %v", err)
				}
				if lookups.Load() != 1 || pages.Load() != 0 || reads.Load() != 1 {
					t.Fatalf("owner=%d memberPages=%d history=%d", lookups.Load(), pages.Load(), reads.Load())
				}
				state, ok := client.GetGroupSyncState("agv_cold")
				if !ok || state.State != "ready" || state.ReceivedSeq < state.TargetSeq || state.AppliedSeq < state.TargetSeq {
					t.Fatalf("lookup pretended completed activation: %+v", state)
				}
				if _, err = s.ConversationView(callCtx, "runtime", "root"); err != nil || lookups.Load() != 1 || reads.Load() != 1 {
					t.Fatal("warm read repeated locator or history")
				}
				// Disabled control relay means lookup/sync alone cannot manufacture control readiness.
				if view.Projection.Phase == "ready" {
					t.Fatal("control readiness invented without control relay")
				}
			} else {
				if err == nil {
					t.Fatal("invalid/incomplete original activation accepted")
				}
				if lookups.Load() != 1 || pages.Load() != 0 {
					t.Fatalf("owner=%d fallbackPages=%d", lookups.Load(), pages.Load())
				}
				if mode != "activation-incomplete" && mode != "changed-after-sync" && reads.Load() != 0 {
					t.Fatal("foreign locator activated history")
				}

				var diagnostic map[string]any
				if json.Unmarshal(log.Bytes(), &diagnostic) != nil || diagnostic["msg"] != conversationSyncDiagnosticEvent || diagnostic["lookupCalls"] != float64(1) || diagnostic["lookupOperation"] != "resolve_virtual_group_v1" {
					t.Fatalf("closed scoped sync diagnostic missing: %s", log.Bytes())
				}
				phase := "verify"
				step := "none"
				code := "FORBIDDEN"
				switch mode {
				case "unauthorized":
					phase = "resolve"
					step = "lookup"
				case "foreign-controller":
					phase = "resolve"
					step = "binding"
				case "zero-generation":
					phase = "resolve"
					step = "lookup"
					code = "SYNC_NOT_READY"
				case "activation-incomplete":
					phase = "sync_group"
					code = "TIMEOUT"
				}
				if diagnostic["phase"] != phase || diagnostic["resolveStep"] != step {
					t.Fatalf("wrong sync substage: %s", log.Bytes())
				}
				expectBusinessCode(t, err, code)

				if bytes.Contains(log.Bytes(), []byte("PRIVATE_BODY")) {
					t.Fatal("raw transport cause leaked")
				}
			}
		})
	}
}
