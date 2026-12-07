package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestEnterprisePreprodRoundTripOptIn is deliberately limited to the named
// enterprise test instance and an explicit one-conversation write gate.
func TestEnterprisePreprodRoundTripOptIn(t *testing.T) {
	if os.Getenv("AGMSG_PREPROD_EXECUTE") != "1" {
		t.Skip("explicit preprod write gate required")
	}
	url := os.Getenv("AGMSG_PREPROD_URL")
	publicURL := "wss://jvs-im-ws-enterprise-test0.wuyinggw.com/agmsg/v1/ws"
	portForwardURL := "ws://127.0.0.1:11011/agmsg/v1/ws"
	if os.Getenv("AGMSG_PREPROD_OTS_INSTANCE") != "acagentimtest0" ||
		(url != publicURL && !(url == portForwardURL && os.Getenv("AGMSG_PREPROD_PORT_FORWARD") == "1")) {
		t.Fatal("preprod target does not match the approved instance and endpoint")
	}
	conversationID := os.Getenv("AGMSG_PREPROD_CONVERSATION_ID")
	if !(strings.HasPrefix(conversationID, "agmsg-e2e-preprod-") ||
		strings.HasPrefix(conversationID, "codex-agmsg-preprod-")) || len(conversationID) < 30 {
		t.Fatal("a unique agmsg-e2e-preprod-* conversation ID is required")
	}
	rowBudget, err := strconv.Atoi(os.Getenv("AGMSG_PREPROD_MAX_ROWS"))
	if err != nil || rowBudget < 0 || (os.Getenv("AGMSG_PREPROD_GROUP_ID") == "" && rowBudget < 6) {
		t.Fatal("AGMSG_PREPROD_MAX_ROWS is required (at least 6 when creating a group)")
	}
	if os.Getenv("AGMSG_PREPROD_RELAY_REPLY") == "1" {
		relayBudget, budgetErr := strconv.Atoi(os.Getenv("AGMSG_PREPROD_RELAY_ROW_BUDGET"))
		if budgetErr != nil || relayBudget < 6 {
			t.Fatal("relay round trip requires AGMSG_PREPROD_RELAY_ROW_BUDGET >= 6")
		}
	}
	credentials, err := readPreprodTestCredentials(os.Getenv("AGMSG_PREPROD_CREDENTIAL_FILE"))
	if err != nil {
		t.Fatal(err)
	}
	token := credentials["IM_V2_AGENT_GATEWAY_BOT_TOKEN"]
	wantUserID := credentials["IM_V2_AGENT_GATEWAY_BOT_USER_ID"]
	if token == "" || wantUserID == "" {
		t.Fatal("AG test credential pair is missing")
	}
	cfg := DefaultConfig()
	cfg.URL = url
	cfg.RunForm = RunFormAgentGateway
	cfg.Store = newMemStore()
	cfg.AcceptTimeout = 20 * time.Second
	cfg.AllowInsecureLoopback = url == portForwardURL
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()
	if os.Getenv("AGMSG_PREPROD_RELAY_REPLY") == "1" {
		_, err = client.OnRelayRequest(func(_ context.Context, req RelayInboundRequest) (json.RawMessage, error) {
			var body struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(req.Data, &body) != nil || body.Type != "agmsg_e2e_ping" {
				return nil, errors.New("unexpected preprod relay test request")
			}
			return json.RawMessage(`{"type":"agmsg_e2e_pong"}`), nil
		})
		if err != nil {
			t.Fatalf("register relay test handler: %v", err)
		}
	}
	wantOfflineSeq, err := strconv.ParseUint(os.Getenv("AGMSG_PREPROD_EXPECT_NODE_SEQ"), 10, 64)
	if err != nil && os.Getenv("AGMSG_PREPROD_EXPECT_NODE_SEQ") != "" {
		t.Fatalf("invalid expected offline seq: %v", err)
	}
	nodeDurable := make(chan DurableMessage, 8)
	// Catch-up delivers every group's history, so a same-seq match from an
	// older test group must never satisfy this test. Empty means "not armed":
	// in create mode the new group ID is only known after creation.
	activeGroup := &atomic.Value{}
	activeGroup.Store(os.Getenv("AGMSG_PREPROD_GROUP_ID"))
	_, err = client.OnDurableMessage(func(_ context.Context, msg DurableMessage) error {
		if group, _ := activeGroup.Load().(string); group == "" || msg.GroupID != group {
			return nil
		}
		var data struct {
			Source   string `json:"source"`
			SentAtMs int64  `json:"sentAtMs"`
		}
		if json.Unmarshal(msg.Data, &data) == nil && data.Source == "node_sdk" &&
			(wantOfflineSeq == 0 || msg.Seq == wantOfflineSeq) {
			select {
			case nodeDurable <- msg:
			default:
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	if err := client.Connect(ctx); err != nil {
		t.Fatalf("connect: %v", err)
	}
	if client.UserID() != wantUserID {
		t.Fatalf("authenticated user mismatch: %q", client.UserID())
	}
	if os.Getenv("AGMSG_PREPROD_RELAY_REPLY") == "1" {
		if err := client.WaitRelayReady(ctx); err != nil {
			t.Fatalf("relay control link is not ready: %v", err)
		}
		t.Log("preprod unified Client: message and relay links ready")
	}
	groupID := os.Getenv("AGMSG_PREPROD_GROUP_ID")
	if groupID != "" {
		group, getErr := client.GetVirtualGroup(ctx, groupID, "")
		if getErr != nil {
			t.Fatalf("get existing group: %v", getErr)
		}
		if group.Status != GroupStatusReady {
			t.Fatalf("existing group not ready: %q", group.Status)
		}
		t.Logf("PREPROD_LISTENING_GROUP_ID=%s", groupID)
	} else {
		group, createErr := client.CreateVirtualGroup(ctx, CreateVirtualGroupRequest{ConversationID: conversationID})
		if createErr != nil {
			t.Fatalf("create: %v", createErr)
		}
		if group.Status != GroupStatusReady {
			t.Fatalf("group not ready: %q", group.Status)
		}
		groupID = group.GroupID
		activeGroup.Store(groupID)
		receipt, publishErr := client.PublishDurable(ctx, groupID, "", "", json.RawMessage(`{"type":"preprod_smoke","source":"go_sdk"}`))
		if publishErr != nil {
			t.Fatalf("publish durable: %v", publishErr)
		}
		if receipt.State != PublishStateAccepted || receipt.Persisted || receipt.Seq != nil {
			t.Fatalf("durable not Kafka-accepted: %+v", receipt)
		}
		t.Logf("PREPROD_GROUP_ID=%s PREPROD_GO_CLIENT_MESSAGE_ID=%s", groupID, receipt.ClientMessageID)
		persistCtx, cancelPersist := context.WithTimeout(ctx, 10*time.Second)
		defer cancelPersist()
		for {
			state, stateErr := client.GetPublishState(persistCtx, receipt.ClientMessageID)
			if stateErr == nil && state == PublishStatePersisted {
				break
			}
			if persistCtx.Err() != nil {
				t.Fatalf("Kafka accepted but OTS persistence not confirmed: state=%s err=%v", state, stateErr)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	if os.Getenv("AGMSG_PREPROD_EXPECT_NODE") != "1" {
		if holdText := os.Getenv("AGMSG_PREPROD_RELAY_HOLD_MS"); holdText != "" {
			if os.Getenv("AGMSG_PREPROD_RELAY_REPLY") != "1" || groupID == "" {
				t.Fatal("relay hold requires reply handler and an existing test group")
			}
			holdMs, parseErr := strconv.Atoi(holdText)
			if parseErr != nil || holdMs < 1 || holdMs > 60000 {
				t.Fatal("AGMSG_PREPROD_RELAY_HOLD_MS must be 1..60000")
			}
			t.Logf("relay test handler ready for %dms", holdMs)
			select {
			case <-time.After(time.Duration(holdMs) * time.Millisecond):
			case <-ctx.Done():
				t.Fatal("relay hold was cancelled")
			}
		}
		return
	}
	select {
	case msg := <-nodeDurable:
		t.Logf("Node durable SDK delivery PASS: seq=%d", msg.Seq)
		if bound := os.Getenv("AGMSG_PREPROD_EXPECT_LIVE_WITHIN_MS"); bound != "" {
			maxLatencyMs, parseErr := strconv.ParseInt(bound, 10, 64)
			var data struct {
				SentAtMs int64 `json:"sentAtMs"`
			}
			if parseErr != nil || maxLatencyMs <= 0 || json.Unmarshal(msg.Data, &data) != nil || data.SentAtMs <= 0 {
				t.Fatal("live latency bound requires a positive threshold and sentAtMs in the Node payload")
			}
			latencyMs := time.Now().UnixMilli() - data.SentAtMs
			t.Logf("Node-to-Go delivery latency=%dms bound=%dms", latencyMs, maxLatencyMs)
			if latencyMs < 0 || latencyMs > maxLatencyMs {
				t.Fatalf("realtime delivery exceeded the bound: %dms > %dms", latencyMs, maxLatencyMs)
			}
		}
	case <-ctx.Done():
		t.Fatal("Node durable delivery not received")
	}
}

func readPreprodTestCredentials(path string) (map[string]string, error) {
	if path == "" {
		return nil, fmt.Errorf("explicit credential file path required")
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("credential file must be regular and owner-only (0600)")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string)
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		out[key] = strings.Trim(strings.TrimSpace(value), "\"'")
	}
	return out, nil
}
