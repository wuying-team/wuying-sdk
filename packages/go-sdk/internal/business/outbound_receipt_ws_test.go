package business

import (
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"net/http"
	"net/http/httptest"
	"nhooyr.io/websocket"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type receiptTestCredential struct{}

func (receiptTestCredential) GetCredential(context.Context) (sdk.Credential, error) {
	return sdk.Credential{Token: "local-test-token"}, nil
}

// 真实回环WebSocket+内置bbolt，覆盖实际发布/查询补全路由，不仅测试直接调用Store。
func TestPublishReceiptCanonicalRouteWithBuiltinStore(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.Close(websocket.StatusNormalClosure, "test complete")
		for {
			_, b, err := ws.Read(r.Context())
			if err != nil {
				return
			}
			var req map[string]any
			if json.Unmarshal(b, &req) != nil {
				return
			}
			var resp map[string]any
			switch req["t"] {
			case "hello":
				resp = map[string]any{"t": "welcome", "v": 1, "sessionId": "local-session", "userId": "local-user", "platformId": 5, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(), "capability": "virtual_group_v1", "runForm": "agent_gateway", "identityKind": req["identityKind"], "receiveGroupMessages": req["receiveGroupMessages"]}
			case "publish", "publish_state_get":
				resp = map[string]any{"t": "publish_result", "frameId": req["frameId"], "groupId": "agv_receipt", "conversationId": "agc_receipt", "clientMessageId": req["clientMessageId"], "serverMessageId": "local-message", "deliveryClass": "durable", "seq": nil, "persisted": false, "state": "accepted"}
			case "ping":
				resp = map[string]any{"t": "pong", "tsMs": req["tsMs"]}
			default:
				return
			}
			raw, _ := json.Marshal(resp)
			if ws.Write(r.Context(), websocket.MessageText, raw) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	path := filepath.Join(t.TempDir(), "client.db")
	for attempt := 0; attempt < 2; attempt++ {
		db, err := OpenDatabase(path)
		if err != nil {
			t.Fatal(err)
		}
		store := db.State("same-owner")
		cfg := sdk.DefaultConfig()
		cfg.URL = "ws" + strings.TrimPrefix(srv.URL, "http") + sdk.WSPath
		cfg.AllowInsecureLoopback = true
		cfg.DisableControlRelay = true
		cfg.Role = sdk.RoleMachine
		// 本用例验证旧单发回执/重启事实，显式关闭合批；默认模式另有专门测试。
		cfg.DurableBatch = &sdk.DurableBatchConfig{Enabled: false}
		cfg.ReceiveMode = sdk.ReceivePublishOnly
		cfg.Store = store
		c, err := sdk.New(cfg, receiptTestCredential{})
		if err != nil {
			db.Close()
			t.Fatal(err)
		}
		errors := make(chan error, 32)
		c.OnError(func(e error) {
			select {
			case errors <- e:
			default:
			}
		})
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if err = c.Connect(ctx); err != nil {
			cancel()
			c.Close()
			db.Close()
			t.Fatal(err)
		}
		// 第二轮重启后以同一消息ID、仍省略conversationId重试。
		receipt, err := c.PublishDurable(ctx, "agv_receipt", "", "same-message", json.RawMessage(`{"type":"opaque"}`))
		if err != nil || receipt.State != sdk.PublishStateAccepted {
			t.Errorf("publish attempt %d: %+v %v", attempt, receipt, err)
		}
		state, err := c.GetPublishState(ctx, "same-message")
		if err != nil || state != sdk.PublishStateAccepted {
			t.Errorf("query: %v %v", state, err)
		}
		env, ok, err := store.LoadOutbound(ctx, "same-message")
		if err != nil || !ok || !env.Accepted || env.ConversationID != "agc_receipt" {
			t.Errorf("local receipt: %+v %v", env, err)
		}
		select {
		case e := <-errors:
			t.Errorf("unexpected SDK error: %v", e)
		default:
		}
		cancel()
		c.Close()
		db.Close()
	}
}
