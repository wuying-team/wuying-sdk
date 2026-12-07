package business

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"nhooyr.io/websocket"
)

func TestDurableBatchBuiltinStoreTransactionAndScope(t *testing.T) {
	db := testDB(t)
	state := db.State("machine-A")
	ctx := context.Background()
	sentinel := errors.New("rollback")
	err := state.UpdateDurableBatch(ctx, func(tx sdk.DurableBatchTx) error {
		if err := tx.PutMany([]sdk.DurableBatchEntry{{Key: "pending/g/0001", Value: []byte(`{"id":"one"}`)}}); err != nil {
			return err
		}
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatal(err)
	}
	if err := state.UpdateDurableBatch(ctx, func(tx sdk.DurableBatchTx) error {
		rows, e := tx.Scan("pending/", "", 10)
		if len(rows) != 0 {
			t.Fatal("rollback failed")
		}
		return e
	}); err != nil {
		t.Fatal(err)
	}
	env := sdk.OutboundEnvelope{ClientMessageID: "id", Data: json.RawMessage(`{"type":"x"}`)}
	raw, _ := json.Marshal(env)
	if err := state.UpdateDurableBatch(ctx, func(tx sdk.DurableBatchTx) error {
		return tx.PutMany([]sdk.DurableBatchEntry{{Key: "outbound/id", Value: raw}})
	}); err != nil {
		t.Fatal(err)
	}
	if _, ok, e := state.LoadOutbound(ctx, "id"); e != nil || !ok {
		t.Fatal("existing outbound adapter cannot read batch data", e)
	}
	if _, ok, _ := db.State("machine-B").LoadOutbound(ctx, "id"); ok {
		t.Fatal("identity scopes mixed")
	}
}

// 枚举既不创建scope也不提交写事务，且只读回调必须拒绝全部修改。
func TestDurableBatchBuiltinReadonlyViewDoesNotCommit(t *testing.T) {
	db := testDB(t)
	s := db.State("readonly-batch")
	ctx := context.Background()
	check := func(want int) {
		t.Helper()
		before := db.db.Stats().TxStats.Write
		for i := 0; i < 10; i++ {
			if err := s.ViewDurableBatch(ctx, func(tx sdk.DurableBatchTx) error {
				rows, e := tx.Scan("pending/", "", 10)
				if e != nil {
					return e
				}
				if len(rows) != want {
					t.Fatal(rows)
				}
				if tx.PutMany([]sdk.DurableBatchEntry{{Key: "pending/x", Value: []byte(`{}`)}}) == nil {
					t.Fatal("readonly write accepted")
				}
				if tx.DeleteMany([]string{"pending/x"}) == nil {
					t.Fatal("readonly delete accepted")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		}
		if db.db.Stats().TxStats.Write != before {
			t.Fatal("view issued a disk write")
		}
	}
	check(0)
	if err := s.UpdateDurableBatch(ctx, func(tx sdk.DurableBatchTx) error {
		return tx.PutMany([]sdk.DurableBatchEntry{{Key: "pending/x", Value: []byte(`{}`)}})
	}); err != nil {
		t.Fatal(err)
	}
	check(1)
}

// 关闭并重新打开真实bbolt，恢复无需调用方再次提供旧消息正文。
func TestDurableBatchBuiltinStoreRestartRecovery(t *testing.T) {
	var mu sync.Mutex
	hold := true
	var hashes, ids []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, e := websocket.Accept(w, r, nil)
		if e != nil {
			return
		}
		defer ws.CloseNow()
		for {
			_, raw, e := ws.Read(r.Context())
			if e != nil {
				return
			}
			var frame map[string]json.RawMessage
			if json.Unmarshal(raw, &frame) != nil {
				return
			}
			var typ string
			_ = json.Unmarshal(frame["t"], &typ)
			var response any
			switch typ {
			case "hello":
				response = map[string]any{"t": "welcome", "v": 1, "sessionId": "s", "userId": "machine", "platformId": 4, "clientType": "agent_gateway", "serverTimeMs": time.Now().UnixMilli(), "capability": "virtual_group_v1", "runForm": "agent_gateway", "identityKind": "desktop", "receiveGroupMessages": false, "durableBatchMode": "ordered_v1", "durableBatchOwnerUserId": "owner"}
			case "call":
				var req struct {
					Version                     int `json:"version"`
					BatchID, GroupID, BatchHash string
					Items                       []struct {
						ClientMessageID string
						Data            json.RawMessage
					}
				}
				if json.Unmarshal(frame["request"], &req) != nil {
					return
				}
				var items []map[string]string
				mu.Lock()
				hashes = append(hashes, req.BatchHash)
				for _, item := range req.Items {
					ids = append(ids, item.ClientMessageID)
					items = append(items, map[string]string{"clientMessageId": item.ClientMessageID, "serverMessageId": "sm-" + item.ClientMessageID})
				}
				skip := hold
				mu.Unlock()
				if skip {
					continue
				}
				var frameID, op string
				_ = json.Unmarshal(frame["frameId"], &frameID)
				_ = json.Unmarshal(frame["operation"], &op)
				response = map[string]any{"t": "call_result", "frameId": frameID, "operation": op, "result": map[string]any{"version": 1, "batchId": req.BatchID, "groupId": req.GroupID, "batchHash": req.BatchHash, "state": "accepted", "items": items}}
			case "ping":
				response = map[string]any{"t": "pong", "tsMs": 1}
			default:
				continue
			}
			encoded, _ := json.Marshal(response)
			if ws.Write(r.Context(), websocket.MessageText, encoded) != nil {
				return
			}
		}
	}))
	defer srv.Close()
	path := filepath.Join(t.TempDir(), "same-sdk.db")
	group := "agv_" + strings.Repeat("a", 64)
	open := func() (*Database, *sdk.Client) {
		db, e := OpenDatabase(path)
		if e != nil {
			t.Fatal(e)
		}
		cfg := sdk.DefaultConfig()
		cfg.GatewayAddr = srv.URL
		cfg.AllowInsecureLoopback = true
		cfg.DisableControlRelay = true
		cfg.Role = sdk.RoleMachine
		cfg.ReceiveMode = sdk.ReceivePublishOnly
		cfg.Store = db.State("machine-owner")
		cfg.DurableBatch = &sdk.DurableBatchConfig{Enabled: true}
		cfg.AcceptTimeout = 50 * time.Millisecond
		c, e := sdk.New(cfg, receiptTestCredential{})
		if e != nil {
			db.Close()
			t.Fatal(e)
		}
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if e = c.Connect(ctx); e != nil {
			c.Close()
			db.Close()
			t.Fatal(e)
		}
		return db, c
	}
	db, c := open()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	_, err := c.PublishDurable(ctx, group, "", "old", json.RawMessage(`{"type":"old"}`))
	cancel()
	if err == nil {
		t.Fatal("held batch confirmed")
	}
	c.Close()
	db.Close()
	mu.Lock()
	hold = false
	mu.Unlock()
	db, c = open()
	defer db.Close()
	defer c.Close()
	until := time.Now().Add(3 * time.Second)
	restored := false
	for time.Now().Before(until) {
		env, ok, e := db.State("machine-owner").LoadOutbound(context.Background(), "old")
		if e != nil {
			t.Fatal(e)
		}
		if ok && env.Accepted {
			restored = true
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !restored {
		t.Fatal("restart did not recover pending message")
	}
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, e := c.PublishDurable(ctx, group, "", "new", json.RawMessage(`{"type":"new"}`)); e != nil {
		t.Fatal(e)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(hashes) < 3 || hashes[0] != hashes[1] || ids[0] != "old" || ids[len(ids)-1] != "new" {
		t.Fatal("recovery changed batch or order", hashes, ids)
	}
}
