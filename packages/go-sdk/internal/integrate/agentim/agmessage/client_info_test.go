package agmessage

import (
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
	"github.com/aliyun/wuying-sdk-go/internal/sdkinfo"
	"testing"
)

func TestMessageClientAutomaticallyDeclaresConnectionInfo(t *testing.T) {
	peer := newFakePeer(t)
	cfg := testConfig(peer, newMemStore())
	cfg.ClientID = "gateway"
	c := newTestClient(t, peer, cfg.Store, &cfg)
	connectClientCtx(t, c)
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
	if wire.ClientInfo.ClientID != "gateway" || wire.ClientInfo.SDKName != "wuying-sdk-go" || wire.ClientInstanceID != c.ClientInstanceID() {
		t.Fatal("metadata or installation ID changed", wire)
	}
	if c.UserID() == "" {
		t.Fatal("authenticated identity missing")
	}
	cfg.ClientID = "bad source"
	if _, err := cfg.withDefaults(); err == nil {
		t.Fatal("invalid client source accepted")
	}
}

// 配置在构造时复制，只有一路提供的标识可继承，两路冲突明确拒绝。
func TestConnectionClientIDInheritanceAndIsolation(t *testing.T) {
	peer := newFakePeer(t)
	cfg := testConfig(peer, newMemStore())
	cfg.DisableControlRelay = false
	rc := relay.DefaultConfig()
	rc.URL = "ws://127.0.0.1/relay/v1/ws"
	rc.AllowInsecureLoopback = true
	rc.PeerKind = relay.PeerKindDesktop
	rc.ClientID = "gateway"
	cfg.ControlRelay = &rc
	normalized, err := cfg.withDefaults()
	if err != nil || normalized.ClientID != "gateway" || normalized.ControlRelay.ClientID != "gateway" {
		t.Fatal("source not inherited", normalized.ClientID, err)
	}
	if cfg.ClientID != "" || cfg.ControlRelay != &rc || rc.ClientID != "gateway" {
		t.Fatal("caller config mutated")
	}
	cfg.ClientID = "another-product"
	if _, err := cfg.withDefaults(); err == nil {
		t.Fatal("inconsistent declarations accepted")
	}
}
