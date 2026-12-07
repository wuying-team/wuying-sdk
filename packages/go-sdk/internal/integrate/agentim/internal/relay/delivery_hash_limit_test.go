package relay

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/jcs"
)

func TestDeliveryHashAcceptsTenMiB(t *testing.T) {
	for _, char := range []string{"x", "<"} {
		req := &RelayRequest{RequestID: "ten-mib-hash", Mode: ModeSync, Timeout: 30 * time.Second, Data: json.RawMessage(`"` + strings.Repeat(char, MaxDataBytes-2) + `"`)}
		hash, err := deliveryHash(req)
		if err != nil || !strings.HasPrefix(hash, "sha256:") {
			t.Fatalf("10 MiB fingerprint failed: char=%q error=%v", char, err)
		}
	}
}

func TestDeliveryHashKeepsLegacyFingerprint(t *testing.T) {
	for _, raw := range []string{`false`, `{"value":"<>&é"}`, `"quoted"`} {
		req := &RelayRequest{SenderUserID: "human", RequestID: "same-request", TargetUserID: "machine", GroupID: "rlg_test", Mode: ModeSync, Timeout: 30 * time.Second, TimeoutPolicy: TimeoutPolicyCancel, IssuedAt: 1, DedupEpoch: "epoch", Data: json.RawMessage(raw)}
		payload, err := json.Marshal([]any{req.SenderUserID, req.RequestID, req.TargetUserID, req.GroupID, string(req.Mode), int64(30000), string(req.TimeoutPolicy), req.Persist, req.AllowHistoryPull, req.IssuedAt, req.DedupEpoch, req.Data})
		if err != nil {
			t.Fatal(err)
		}
		old, err := jcs.HashString(payload)
		if err != nil {
			t.Fatal(err)
		}
		current, err := deliveryHash(req)
		if err != nil || old != current {
			t.Fatalf("legacy fingerprint changed: error=%v", err)
		}
	}
}

// 不只测试大帧解码：验证去重、排队、业务 handler 到响应的完整 SDK 入站流程。
func TestTenMiBDeliveryReachesBusinessHandler(t *testing.T) {
	peer := newFakePeer(t)
	receiver := newTestClient(t, peer, "peer-X", testClientOptions{acceptTimeout: 10 * time.Second})
	_, err := receiver.OnRequest(func(_ context.Context, req RelayRequest) (json.RawMessage, error) {
		return json.RawMessage(fmt.Sprintf(`{"bytes":%d}`, len(req.Data))), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	connectClient(t, receiver)
	sender := newTestClient(t, peer, "human-A", testClientOptions{acceptTimeout: 10 * time.Second})
	connectClient(t, sender)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	response, err := sender.Request(ctx, RequestOptions{SendOptions: SendOptions{RequestID: "ten-mib-handler", TargetUserID: "peer-X", Data: json.RawMessage(`"` + strings.Repeat("x", MaxDataBytes-2) + `"`)}, Timeout: 30 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	if string(response.Data) != fmt.Sprintf(`{"bytes":%d}`, MaxDataBytes) {
		t.Fatal("handler did not receive all 10 MiB")
	}
}
