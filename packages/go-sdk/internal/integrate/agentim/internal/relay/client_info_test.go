package relay

import (
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
	"testing"
)

func TestRelayClientAutomaticallyDeclaresConnectionInfo(t *testing.T) {
	peer := newFakePeer(t)
	c := newTestClient(t, peer, "human-A", testClientOptions{})
	// 仅测试在连接前固定配置；生产配置在 New 阶段复制并校验。
	c.cfg.ClientID = "gateway"
	connectClient(t, c)
	hellos := peer.framesOfType(frameHello)
	if len(hellos) != 1 {
		t.Fatal("missing hello")
	}
	var wire struct {
		ClientInstanceID string       `json:"clientInstanceId"`
		ClientInfo       sdkinfo.Info `json:"clientInfo"`
	}
	if err := json.Unmarshal(hellos[0].raw, &wire); err != nil {
		t.Fatal(err)
	}
	if wire.ClientInfo.ClientID != "gateway" || wire.ClientInfo.SDKName != "wuying-sdk-go" || wire.ClientInstanceID != c.ClientInstanceID() || c.UserID() != "human-A" {
		t.Fatal("metadata changed identity", wire)
	}
}
