package agmessage

import (
	"context"
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestLocalIMDurableRoundTripOptIn is an explicitly gated, real-IM smoke test.
// It writes one virtual group and one durable msg row to the approved OTS
// instance; ordinary go test runs always skip it. The caller must provide an
// exact unique conversation ID and an explicit row budget for this invocation.
func TestLocalIMDurableRoundTripOptIn(t *testing.T) {
	if os.Getenv("AGMSG_LOCAL_E2E_EXECUTE") != "1" {
		t.Skip("real-IM OTS write test requires AGMSG_LOCAL_E2E_EXECUTE=1")
	}
	if os.Getenv("AGMSG_LOCAL_E2E_OTS_INSTANCE") != "acagentim-poc" {
		t.Fatal("AGMSG_LOCAL_E2E_OTS_INSTANCE must explicitly be acagentim-poc")
	}
	conversationID := os.Getenv("AGMSG_LOCAL_E2E_CONVERSATION_ID")
	if !strings.HasPrefix(conversationID, "codex-agmsg-") || len(conversationID) < len("codex-agmsg-")+8 {
		t.Fatal("AGMSG_LOCAL_E2E_CONVERSATION_ID must be an approved unique codex-agmsg-* ID")
	}
	runForm := os.Getenv("AGMSG_LOCAL_E2E_RUN_FORM")
	if runForm != RunFormMindCenter && runForm != RunFormAgentGateway {
		t.Fatal("AGMSG_LOCAL_E2E_RUN_FORM must be mindcenter or agent_gateway")
	}
	minimumRows := 6 // AG and human owner each get member/conversation rows, plus group and msg
	rowBudget, err := strconv.Atoi(os.Getenv("AGMSG_LOCAL_E2E_MAX_ROWS"))
	if err != nil || rowBudget < minimumRows {
		t.Fatalf("AGMSG_LOCAL_E2E_MAX_ROWS must be at least %d", minimumRows)
	}
	token := strings.TrimSpace(os.Getenv("AGMSG_LOCAL_E2E_TOKEN"))
	if token == "" {
		tokenFile := os.Getenv("AGMSG_LOCAL_E2E_TOKEN_FILE")
		if tokenFile == "" {
			t.Fatal("AGMSG_LOCAL_E2E_TOKEN or AGMSG_LOCAL_E2E_TOKEN_FILE is required")
		}
		tokenBytes, readErr := os.ReadFile(tokenFile)
		if readErr != nil {
			t.Fatalf("read token file: %v", readErr)
		}
		token = strings.TrimSpace(string(tokenBytes))
	}
	if token == "" {
		t.Fatal("token file is empty")
	}
	endpoint := os.Getenv("AGMSG_LOCAL_E2E_URL")
	if endpoint != "ws://127.0.0.1:11001/agmsg/v1/ws" {
		t.Fatal("AGMSG_LOCAL_E2E_URL must be the approved local loopback gateway")
	}

	cfg := DefaultConfig()
	cfg.URL = endpoint
	cfg.RunForm = runForm
	cfg.Store = newMemStore()
	cfg.AllowInsecureLoopback = true
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatalf("create SDK client: %v", err)
	}
	defer func() { _ = client.Close() }()
	nodeMessages := make(chan DurableMessage, 8)
	if _, err := client.OnDurableMessage(func(_ context.Context, msg DurableMessage) error {
		var data struct {
			Source string `json:"source"`
		}
		if json.Unmarshal(msg.Data, &data) == nil && data.Source == "node_sdk" {
			select {
			case nodeMessages <- msg:
			default:
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("register durable handler: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	if err := client.Connect(ctx); err != nil {
		t.Fatalf("connect SDK to local IM: %v", err)
	}
	expectedUserID := os.Getenv("AGMSG_LOCAL_E2E_EXPECT_USER_ID")
	if expectedUserID == "" || client.UserID() != expectedUserID {
		t.Fatalf("verified userID=%q, want approved test userID=%q", client.UserID(), expectedUserID)
	}
	group, err := client.CreateVirtualGroup(ctx, CreateVirtualGroupRequest{ConversationID: conversationID})
	if err != nil {
		t.Fatalf("create virtual group: %v", err)
	}
	if group.GroupID == "" || group.Status != GroupStatusReady {
		t.Fatalf("unexpected create result: groupID=%q status=%q", group.GroupID, group.Status)
	}
	payload := json.RawMessage(`{"type":"codex_local_smoke","source":"go_sdk"}`)
	receipt, err := client.PublishDurable(ctx, group.GroupID, "", "", payload)
	if err != nil {
		t.Fatalf("publish durable: %v", err)
	}
	if receipt.State != PublishStateAccepted && receipt.State != PublishStatePersisted {
		t.Fatalf("IM did not accept durable publish: state=%q", receipt.State)
	}
	for {
		state, stateErr := client.GetPublishState(ctx, receipt.ClientMessageID)
		if stateErr != nil {
			t.Fatalf("query durable state: %v", stateErr)
		}
		if state == PublishStatePersisted {
			break
		}
		if state != PublishStateAccepted {
			t.Fatalf("unexpected durable state: %q", state)
		}
		select {
		case <-ctx.Done():
			t.Fatal("timed out waiting for IM persistence")
		case <-time.After(100 * time.Millisecond):
		}
	}
	history, err := client.GetHistory(ctx, group.GroupID, 0, 10)
	if err != nil {
		t.Fatalf("read history: %v", err)
	}
	var persistedSeq uint64
	for _, msg := range history {
		if msg.ClientMessageID == receipt.ClientMessageID {
			persistedSeq = msg.Seq
			break
		}
	}
	if persistedSeq == 0 {
		t.Fatalf("persisted message missing from history: groupID=%s clientMessageID=%s", group.GroupID, receipt.ClientMessageID)
	}
	t.Logf("local IM durable round trip PASS: groupID=%s seq=%d", group.GroupID, persistedSeq)
	if os.Getenv("AGMSG_LOCAL_E2E_EXPECT_NODE") == "1" {
		select {
		case msg := <-nodeMessages:
			t.Logf("Node SDK live delivery PASS: groupID=%s seq=%d", msg.GroupID, msg.Seq)
		case <-ctx.Done():
			t.Fatal("timed out waiting for Node SDK live durable delivery")
		}
	}
}

// TestLocalIMRejectsNonAIIdentityOptIn proves that neither an agi- looking ID
// nor a human ID without user.ex.userType="AI" can create a group. It requires
// a verified test token but must write no group/member/conversation/msg row.
func TestLocalIMRejectsNonAIIdentityOptIn(t *testing.T) {
	if os.Getenv("AGMSG_LOCAL_E2E_NEGATIVE_EXECUTE") != "1" {
		t.Skip("real-IM negative identity test requires explicit opt-in")
	}
	if os.Getenv("AGMSG_LOCAL_E2E_OTS_INSTANCE") != "acagentim-poc" ||
		os.Getenv("AGMSG_LOCAL_E2E_URL") != "ws://127.0.0.1:11001/agmsg/v1/ws" {
		t.Fatal("negative test requires the exact approved local endpoint and OTS instance")
	}
	token := strings.TrimSpace(os.Getenv("AGMSG_LOCAL_E2E_TOKEN"))
	userID := os.Getenv("AGMSG_LOCAL_E2E_EXPECT_USER_ID")
	conversationID := os.Getenv("AGMSG_LOCAL_E2E_CONVERSATION_ID")
	if token == "" || userID == "" || !strings.HasPrefix(conversationID, "codex-agmsg-") {
		t.Fatal("negative test requires an approved token, exact userID and unique test conversation")
	}
	cfg := DefaultConfig()
	cfg.URL = "ws://127.0.0.1:11001/agmsg/v1/ws"
	cfg.RunForm = RunFormAgentGateway
	cfg.Store = newMemStore()
	cfg.AllowInsecureLoopback = true
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatalf("create SDK client: %v", err)
	}
	defer func() { _ = client.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := client.Connect(ctx); err != nil {
		t.Fatalf("connect: %v", err)
	}
	if client.UserID() != userID {
		t.Fatalf("verified userID=%q, want %q", client.UserID(), userID)
	}
	if _, err := client.CreateVirtualGroup(ctx, CreateVirtualGroupRequest{ConversationID: conversationID}); !isCode(err, CodeUnauthorized) {
		t.Fatalf("CreateVirtualGroup error=%v, want UNAUTHORIZED without AI marker", err)
	}
}
