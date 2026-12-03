package mobile

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestOnlyCanonicalRuntimeMobileNames(t *testing.T) {
	data, e := os.ReadFile("api.json")
	if e != nil {
		t.Fatal(e)
	}
	var registry struct {
		Methods []struct {
			Name, Mode, Request string
			Options, Data       bool
		}
	}
	if e = json.Unmarshal(data, &registry); e != nil {
		t.Fatal(e)
	}
	runtimeCount := 0
	for _, m := range registry.Methods {
		if strings.HasPrefix(m.Name, "cloudAgent.") || m.Name == "agent.listRuntimes" || m.Name == "agent.subscribeRuntimes" || m.Name == "agent.getHostCapabilities" {
			t.Fatal("obsolete mobile entry", m.Name)
		}
		if strings.HasPrefix(m.Name, "runtime.") {
			runtimeCount++
		}
	}
	if runtimeCount != 8 || len(registry.Methods) != 96 {
		t.Fatal("unexpected canonical surface", runtimeCount, len(registry.Methods))
	}
}

func TestRemovedRuntimeNamesFailBeforeDispatch(t *testing.T) {
	c := testClient(t)
	calls := 0
	c.run = func(_ context.Context, _ string, _ parameters, _ []byte, _ *Operation) (any, error) {
		calls++
		return nil, nil
	}
	for _, name := range []string{"runtime.updateAgentInstance", "model.getAgentInstanceModelConfig", "model.setChannelGroupModel", "runtime.listAgentInstances", "agent.listRuntimes", "agent.subscribeRuntimes", "agent.getHostCapabilities", "cloudAgent.listAgentInstances", "cloudAgent.updateAgentInstance", "cloudAgent.approveFotaUpdate", "cloudAgent.generateSceneUrl", "cloudAgent.describeCreditPackageAgents", "cloudAgent.describeCreditUsageInfo"} {
		op := c.Start(name, `{}`, 0, events(make(chan string, 1)))
		if op.StartError() == nil || op.StartError().Code != "UNSUPPORTED" {
			t.Fatal(name, op.StartError())
		}
	}
	if calls != 0 {
		t.Fatal("removed method reached dispatch", calls)
	}
}

func TestSubscriptionNamesDoNotKeepObserveAliases(t *testing.T) {
	c := testClient(t)
	for _, name := range []string{"runtime.observeRuntimes", "conversation.observeMessages", "conversation.getConversationSummary", "conversation.onGroupSyncState"} {
		op := c.Start(name, `{}`, 0, events(make(chan string, 1)))
		if op.StartError() == nil || op.StartError().Code != "UNSUPPORTED" {
			t.Fatal("obsolete subscription alias", name, op.StartError())
		}
	}
}
