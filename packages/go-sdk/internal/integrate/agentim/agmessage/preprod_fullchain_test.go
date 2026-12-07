package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestEnterprisePreprodWebRelayCreateAndPublishOptIn is an explicitly gated,
// one-group/one-message integration probe. It uses a controlled AG handler,
// not the product AG's business conversation implementation.
func TestEnterprisePreprodWebRelayCreateAndPublishOptIn(t *testing.T) {
	if os.Getenv("AGMSG_FULLCHAIN_EXECUTE") != "1" {
		t.Skip("explicit preprod full-chain gate required")
	}
	url := os.Getenv("AGMSG_PREPROD_URL")
	loopback := url == "ws://127.0.0.1:11012/agmsg/v1/ws" && os.Getenv("AGMSG_PREPROD_PORT_FORWARD") == "1"
	public := url == "wss://jvs-im-ws-enterprise-test0.wuyinggw.com/agmsg/v1/ws" && os.Getenv("AGMSG_FULLCHAIN_PUBLIC") == "1"
	if os.Getenv("AGMSG_PREPROD_OTS_INSTANCE") != "acagentimtest0" || !(loopback || public) {
		t.Fatal("full-chain probe must use the approved preprod instance and an explicit endpoint")
	}
	conversationID := os.Getenv("AGMSG_FULLCHAIN_CONVERSATION_ID")
	if !strings.HasPrefix(conversationID, "agmsg-e2e-preprod-fullchain-") || len(conversationID) < 36 {
		t.Fatal("a unique agmsg-e2e-preprod-fullchain-* conversation ID is required")
	}
	messageCount := 1
	if raw := os.Getenv("AGMSG_FULLCHAIN_MESSAGE_COUNT"); raw != "" {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil || parsed < 1 || parsed > 50 {
			t.Fatal("full-chain message count must be 1..50")
		}
		messageCount = parsed
	}
	budget, err := strconv.Atoi(os.Getenv("AGMSG_FULLCHAIN_MAX_NEW_ROWS"))
	if err != nil || budget != 10+messageCount {
		t.Fatalf("full-chain row budget must equal pair projections plus messages: %d", 10+messageCount)
	}
	credentials, err := readPreprodTestCredentials(os.Getenv("AGMSG_PREPROD_CREDENTIAL_FILE"))
	if err != nil {
		t.Fatal(err)
	}
	token := credentials["IM_V2_AGENT_GATEWAY_BOT_TOKEN"]
	wantAG := credentials["IM_V2_AGENT_GATEWAY_BOT_USER_ID"]
	wantHuman := credentials["IM_V2_HUMAN_USER_ID"]
	if token == "" || wantAG == "" || wantHuman == "" {
		t.Fatal("AG and human test identities are required")
	}
	cfg := DefaultConfig()
	cfg.URL = url
	cfg.RunForm = RunFormAgentGateway
	cfg.Store = newMemStore()
	cfg.AcceptTimeout = 20 * time.Second
	cfg.AllowInsecureLoopback = loopback
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = client.Close() }()

	type requestBody struct {
		Type            string `json:"type"`
		ConversationID  string `json:"conversationId"`
		GroupID         string `json:"groupId"`
		ClientMessageID string `json:"clientMessageId"`
		SentAtMs        int64  `json:"sentAtMs"`
		Index           int    `json:"index"`
		Payload         string `json:"payload"`
	}
	var mu sync.Mutex
	groupID := ""
	seen := make(map[string]struct{})
	done := make(chan struct{}, 1)
	_, err = client.OnRelayRequest(func(ctx context.Context, req RelayInboundRequest) (json.RawMessage, error) {
		if req.SenderUserID != wantHuman {
			return nil, errors.New("full-chain probe received an unexpected human identity")
		}
		var body requestBody
		if err := json.Unmarshal(req.Data, &body); err != nil {
			return nil, errors.New("full-chain probe request is not JSON")
		}
		switch body.Type {
		case "agmsg_fullchain_create":
			if body.ConversationID != conversationID {
				return nil, errors.New("full-chain probe conversation ID mismatch")
			}
			group, createErr := client.CreateVirtualGroup(ctx, CreateVirtualGroupRequest{ConversationID: conversationID})
			if createErr != nil {
				return nil, createErr
			}
			if group.Status != GroupStatusReady {
				return nil, fmt.Errorf("full-chain probe group is %s", group.Status)
			}
			mu.Lock()
			groupID = group.GroupID
			mu.Unlock()
			return json.Marshal(map[string]any{"type": "agmsg_fullchain_created", "groupId": group.GroupID, "conversationId": conversationID})
		case "agmsg_fullchain_publish":
			mu.Lock()
			createdGroupID := groupID
			mu.Unlock()
			if createdGroupID == "" || body.GroupID != createdGroupID ||
				!strings.HasPrefix(body.ClientMessageID, "agmsg-fullchain-") || body.SentAtMs <= 0 {
				return nil, errors.New("full-chain probe publish scope mismatch")
			}
			if public && (body.Index < 1 || body.Index > messageCount || len(body.Payload) != 1024) {
				return nil, errors.New("public full-chain message index or payload size mismatch")
			}
			data, marshalErr := json.Marshal(map[string]any{
				"type": "agmsg_fullchain_probe", "runId": body.ClientMessageID,
				"sentAtMs": body.SentAtMs, "index": body.Index, "payload": body.Payload,
			})
			if marshalErr != nil {
				return nil, marshalErr
			}
			receipt, publishErr := client.PublishDurable(ctx, createdGroupID, "", body.ClientMessageID, data)
			if publishErr != nil {
				return nil, publishErr
			}
			if receipt.State != PublishStateAccepted || receipt.Persisted || receipt.Seq != nil {
				return nil, errors.New("full-chain probe durable publish is not Kafka-accepted")
			}
			mu.Lock()
			seen[body.ClientMessageID] = struct{}{}
			complete := len(seen) == messageCount
			mu.Unlock()
			if complete {
				select {
				case done <- struct{}{}:
				default:
				}
			}
			return json.Marshal(map[string]any{"type": "agmsg_fullchain_published", "groupId": createdGroupID,
				"clientMessageId": body.ClientMessageID, "state": "accepted", "persisted": false, "seq": nil})
		default:
			return nil, errors.New("full-chain probe accepts only its two test actions")
		}
	})
	if err != nil {
		t.Fatalf("register controlled AG handler: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	defer cancel()
	if err := client.Connect(ctx); err != nil {
		t.Fatalf("connect AG group link: %v", err)
	}
	if client.UserID() != wantAG {
		t.Fatal("verified AG identity does not match the test token")
	}
	if err := client.WaitRelayReady(ctx); err != nil {
		t.Fatalf("AG relay link is not ready: %v", err)
	}
	t.Logf("FULLCHAIN_AG_HANDLER_READY public=%v count=%d", public, messageCount)
	select {
	case <-done:
		t.Logf("FULLCHAIN_AG_PUBLISH_ACCEPTED count=%d", messageCount)
		// Keep the connection alive long enough for the relay response and the
		// Web-side delivery to complete before the test's deferred Close.
		select {
		case <-time.After(20 * time.Second):
		case <-ctx.Done():
		}
	case <-ctx.Done():
		t.Fatal("controlled AG did not receive both full-chain relay actions")
	}
}
