package business

import (
	"context"
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/config"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"net/http"
	"net/http/httptest"
	"nhooyr.io/websocket"
	"strconv"
	"testing"
	"time"
)

// Test-only bridge: excluded from the shipped Go module API. The public-facade
// regression consumes the real Service and production stream entry, not a mock view.
type ExecutionActivityStreamFixture struct {
	Service *Service
	target  *Target
	client  *sdk.Client
}

func NewExecutionActivityStreamFixture(t *testing.T) *ExecutionActivityStreamFixture {
	t.Helper()
	s, target := webService(t)
	cfg, err := config.MergeToInternal(&config.UserConfig{Streaming: &config.StreamingConfig{Enabled: true}, InitialSync: &config.InitialSyncConfig{ReadyGroupLimit: 1}})
	if err != nil {
		t.Fatal(err)
	}
	s.auth = &Authentication{cfg: cfg}
	group := map[string]any{"groupId": "agv_fixture", "conversationId": "root", "conversationIdIm": "agc_fixture", "controllerUserId": "machine", "status": "ready", "persistedSeq": 0, "joinedAfterSeq": 0, "membershipGeneration": 1, "memberRevision": 1, "createdAtMs": 1, "lastMessageAtMs": 1, "activityAtMs": 1, "joinedAtMs": 1}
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
				resp = map[string]any{"t": "welcome", "v": 1, "sessionId": "synthetic", "userId": "alice", "platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(), "capability": "virtual_group_v1", "runForm": req["runForm"], "identityKind": req["identityKind"], "receiveGroupMessages": req["receiveGroupMessages"], "groupSyncMode": req["groupSyncMode"], "streamMode": req["streamMode"]}
			case "call":
				resp["t"] = "call_result"
				resp["operation"] = req["operation"]
				var result any = map[string]any{"groups": []any{group}, "nextCursor": "", "more": false}
				switch req["operation"] {
				case sdk.OpListRecentVirtualGroups:
					result = map[string]any{"groups": []any{group}, "selectionComplete": true, "indexSource": "redis", "indexGeneration": "g1", "indexUpdatedAtMs": 1}
				case sdk.OpGetVirtualGroup, sdk.OpResolveVirtualGroupV1:
					result = group
				case sdk.OpListVirtualGroupsV1:
					result = map[string]any{"groups": []any{group}, "nextCursor": "", "more": false}
				case sdk.OpGetVirtualGroupsV1:
					result = map[string]any{"groups": []any{group}, "unavailable": []any{}}
				case sdk.OpListGroupChangesV1:
					result = map[string]any{"changes": []any{}, "nextCursor": "tail", "more": false, "resetRequired": false, "serverTimeMs": time.Now().UnixMilli()}
				default:
					t.Error("unexpected transport operation; no business call is authorized by this fixture")
					return
				}
				resp["result"] = result
			case "history_get":
				resp["t"] = "history_page"
				resp["groupId"] = req["groupId"]
				resp["snapshotMaxSeq"] = "0"
				resp["nextAfterSeq"] = "0"
				resp["more"] = false
				resp["records"] = []any{}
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
	t.Cleanup(srv.Close)
	transport := sdk.DefaultConfig()
	transport.RunForm = sdk.RunFormMindCenter
	transport.Role = sdk.RoleHuman
	transport.ReceiveMode = sdk.ReceiveFull
	transport.GatewayAddr = srv.URL
	transport.AllowInsecureLoopback = true
	transport.DisableControlRelay = true
	transport.InitialSync = &sdk.InitialSyncConfig{ReadyGroupLimit: 1}
	transport.Store = s.state
	transport.ReconcileInterval = -1
	transport.StreamMode = sdk.StreamModeReplayV1
	client, err := sdk.New(transport, receiptTestCredential{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	s.client = client
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err = client.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	s.messageVerified = true
	binding := historyGroup(target)
	binding.GroupID = "agv_fixture"
	s.historyTransport = &historyFixture{group: binding}
	if err = s.apply(ctx, target, "agv_fixture", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("1", "synthetic")}, nil); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return &ExecutionActivityStreamFixture{Service: s, target: target, client: client}
}
func (f *ExecutionActivityStreamFixture) event(frame json.RawMessage, sequence uint64) sdk.StreamEvent {
	row := Row{ID: json.Number(strconv.FormatUint(sequence, 10)), Source: "hub", DataType: "hub_frame", EntityKey: strconv.FormatUint(sequence, 10), RootConversationID: "root", GroupID: "agv_fixture", Payload: string(frame)}
	raw, _ := json.Marshal(Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: row})
	phase := "delta"
	if sequence == 1 {
		phase = "start"
	}
	return sdk.StreamEvent{Type: "packet", GroupID: "agv_fixture", SenderUserID: "machine", Data: raw, Stream: sdk.StreamMeta{ID: "stream", Seq: sequence, Phase: phase}}
}
func (f *ExecutionActivityStreamFixture) Send(frame json.RawMessage, sequence uint64) error {
	return f.Service.forwardStream(context.Background(), f.client, f.event(frame, sequence))
}
func (f *ExecutionActivityStreamFixture) StoredHubRows(t *testing.T) int {
	t.Helper()
	rows, err := f.Service.rows(context.Background(), f.target)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, r := range rows {
		if r.Row.Source == "hub" {
			n++
		}
	}
	return n
}
