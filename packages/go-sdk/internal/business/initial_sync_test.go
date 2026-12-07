package business

import (
	"github.com/aliyun/wuying-sdk-go/config"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"testing"
)

// 验证真正业务连接使用根入口策略，而不只是内部传输单元测试能够配置。
func TestRootInitialSyncReachesMessageTransport(t *testing.T) {
	input := &config.InitialSyncConfig{ReadyGroupLimit: 3, WaitForAllGroups: true}
	cfg, err := config.MergeToInternal(&config.UserConfig{InitialSync: input})
	if err != nil {
		t.Fatal(err)
	}
	input.ReadyGroupLimit = 8
	s := NewService(NewAuthentication(nil, cfg), testDB(t), config.DiscardLogger)
	t.Cleanup(func() { _ = s.Close() })
	state := s.db.State("fixture-account")
	transport := s.messageConfig("https://gateway.test", state)
	if transport.InitialSync == nil || *transport.InitialSync != (sdk.InitialSyncConfig{ReadyGroupLimit: 3, WaitForAllGroups: true}) {
		t.Fatalf("strategy not forwarded: %+v", transport.InitialSync)
	}
	if transport.Store != state || transport.Role != sdk.RoleHuman || transport.ControlRelay.URL != "wss://gateway.test/relay/v1/ws" {
		t.Fatal("identity, store or relay wiring changed")
	}
	if transport.ControlRelay.Diagnostics == nil {
		t.Fatal("root relay diagnostics not wired")
	}
}
