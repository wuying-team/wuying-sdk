package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

func TestExplicitRoleDefaultsAndConfigIsolation(t *testing.T) {
	peer := newFakePeer(t)
	for _, role := range []IdentityRole{RoleHuman, RoleMachine} {
		cfg := testConfig(peer, newMemStore())
		cfg.Role = role
		cfg.RunForm = ""
		cfg.DisableControlRelay = false
		normalized, err := cfg.withDefaults()
		if err != nil {
			t.Fatal(err)
		}
		if string(normalized.ControlRelay.PeerKind) != normalized.identityKind() || !normalized.ControlRelay.AdvertiseHandlerCapabilities {
			t.Fatal("wrong control identity", normalized)
		}
		if role == RoleHuman && normalized.RunForm != RunFormWeb {
			t.Fatal("wrong human run form")
		}
		copyConfig := *normalized.ControlRelay
		copyConfig.PeerKind = relay.PeerKindDesktop
		cfg.Role = RoleHuman
		cfg.ControlRelay = &copyConfig
		if _, err = cfg.withDefaults(); err == nil {
			t.Fatal("mismatched role accepted")
		}
		if copyConfig.AdvertiseHandlerCapabilities != true {
			t.Fatal("caller config mutated")
		}
	}
	cfg := testConfig(peer, newMemStore())
	cfg.ReceiveMode = ReceivePublishOnly
	if _, err := cfg.withDefaults(); err == nil {
		t.Fatal("legacy role cannot negotiate publish-only")
	}
	cfg.Role = RoleMachine
	cfg.DisableGroupMessage = true
	if _, err := cfg.withDefaults(); err == nil {
		t.Fatal("control-only confused with publish-only")
	}
}

func TestDualRoleHumanSyncMachinePublishOnlyIndependent(t *testing.T) {
	peer := newFakePeer(t)
	coldGroup(peer, "agv_dual")
	peer.setHistory("agv_dual", coldRecords(3))
	humanStore, machineStore := newMemStore(), newMemStore()
	humanStore.instanceID = "human-install"
	machineStore.instanceID = "machine-install"
	humanCfg := testConfig(peer, humanStore)
	humanCfg.Role = RoleHuman
	humanCfg.RunForm = ""
	human, err := New(humanCfg, &staticProvider{cred: relay.Credential{Token: "token-for-human"}})
	if err != nil {
		t.Fatal(err)
	}
	defer human.Close()
	machineCfg := testConfig(peer, machineStore)
	machineCfg.Role = RoleMachine
	machineCfg.ReceiveMode = ReceivePublishOnly
	machineCfg.ReconcileInterval = 5 * time.Millisecond
	machine, err := New(machineCfg, &staticProvider{cred: relay.Credential{Token: "token-for-machine"}})
	if err != nil {
		t.Fatal(err)
	}
	defer machine.Close()
	connectClientCtx(t, human)
	historyCount, callCount := peer.frameCount(frameHistoryGet), peer.frameCount(frameCall)
	connectClientCtx(t, machine)
	if human.UserID() != "human" || machine.UserID() != "machine" || human.ClientInstanceID() == machine.ClientInstanceID() {
		t.Fatal("identities/scopes mixed")
	}
	if humanStore.inboxCount("agv_dual") != 3 {
		t.Fatal("human did not fully sync")
	}
	if _, err = machine.OnDurableMessage(func(context.Context, DurableMessage) error { return nil }); err == nil {
		t.Fatal("publish-only accepted receive handler")
	}
	if _, err = machine.OnTransientMessage(func(context.Context, TransientMessage) error { return nil }); err == nil {
		t.Fatal("publish-only accepted transient handler")
	}
	if err = machine.SyncGroup(context.Background(), "agv_dual"); err == nil {
		t.Fatal("publish-only started sync")
	}
	receipt, err := machine.PublishDurable(context.Background(), "agv_dual", "agc_dual", "machine-msg", json.RawMessage(`{"type":"test","x":1}`))
	if err != nil || !receipt.Persisted {
		t.Fatal("publish disabled", receipt, err)
	}
	seq := uint64(1)
	peer.pushDelivery(peer.lastConn(), "agv_dual", "unexpected", "unexpected", "human", DeliveryClassDurable, &seq, json.RawMessage(`{"type":"test","x":2}`))
	time.Sleep(30 * time.Millisecond)
	if peer.frameCount(frameHistoryGet) != historyCount || peer.frameCount(frameCall) != callCount {
		t.Fatal("publish-only performed automatic sync")
	}
	if machineStore.inboxCount("agv_dual") != 0 || machineStore.receivedSeq("agv_dual") != 0 {
		t.Fatal("publish-only merged inbox/receipt")
	}
	_ = human.Close()
	if machine.LinkState(LinkGroupMessage) != LinkReady {
		t.Fatal("human close changed machine mode")
	}
	if _, err = machine.PublishDurable(context.Background(), "agv_dual", "agc_dual", "machine-msg-2", json.RawMessage(`{"type":"test","x":3}`)); err != nil {
		t.Fatal(err)
	}
}

func TestExplicitRoleRequiresWelcomeConfirmation(t *testing.T) {
	for _, mode := range []string{"missing", "role", "receive"} {
		t.Run(mode, func(t *testing.T) {
			peer := newFakePeer(t)
			peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
				fields := map[string]any{}
				_ = json.Unmarshal(welcomeFrame("s", "user-1"), &fields)
				if mode != "missing" {
					fields["identityKind"] = "desktop"
					fields["receiveGroupMessages"] = true
				}
				if mode == "role" {
					fields["identityKind"] = "human"
				}
				raw, _ := json.Marshal(fields)
				fc.send(raw)
				return true
			})
			cfg := testConfig(peer, newMemStore())
			cfg.Role = RoleMachine
			cfg.ReceiveMode = ReceivePublishOnly
			client := newTestClient(t, peer, cfg.Store, &cfg)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			err := client.Connect(ctx)
			var ae *AGMessageError
			if !errors.As(err, &ae) {
				t.Fatal("missing handshake error", err)
			}
			want := CodeUnsupportedVersion
			if mode == "role" {
				want = CodeUnauthorized
			}
			if ae.Code != want {
				t.Fatal("wrong refusal", ae)
			}
			if peer.frameCount(frameCall) != 0 || peer.frameCount(frameHistoryGet) != 0 {
				t.Fatal("unconfirmed mode touched sync")
			}
		})
	}
}

func TestStandaloneMachineDefaultsToFullSync(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	coldGroup(peer, "agv_standalone")
	peer.setHistory("agv_standalone", coldRecords(3))
	cfg := testConfig(peer, store)
	cfg.Role = RoleMachine
	cfg.RunForm = ""
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	if store.inboxCount("agv_standalone") != 3 || c.cfg.ReceiveMode != ReceiveFull {
		t.Fatal("standalone lost default full receive")
	}
	hello := peer.framesOfType(frameHello)[0].f
	if value, _ := hello.boolean("receiveGroupMessages"); !value {
		t.Fatal("standalone advertised publish-only")
	}
}

func TestPublishOnlyRecoversUnknownWithoutInboxMerge(t *testing.T) {
	peer, store := newFakePeer(t), newMemStore()
	cfg := testConfig(peer, store)
	cfg.Role = RoleMachine
	cfg.ReceiveMode = ReceivePublishOnly
	cfg.AcceptTimeout = 30 * time.Millisecond
	c := newTestClient(t, peer, store, &cfg)
	connectClientCtx(t, c)
	peer.mu.Lock()
	peer.suppressPubRes = true
	peer.mu.Unlock()
	_, err := c.PublishDurable(context.Background(), "agv_retry", "agc_retry", "stable-id", json.RawMessage(`{"type":"retry"}`))
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodePersistenceUnknown || ae.Retry == nil {
		t.Fatal("missing recovery handle", err)
	}
	peer.mu.Lock()
	peer.suppressPubRes = false
	peer.mu.Unlock()
	result, err := c.RetryPublish(context.Background(), ae.Retry)
	if err != nil || !result.Persisted || result.ClientMessageID != "stable-id" {
		t.Fatal(result, err)
	}
	if peer.frameCount(framePublish) != 1 {
		t.Fatal("known result was re-executed")
	}
	if store.inboxCount("agv_retry") != 0 || store.receivedSeq("agv_retry") != 0 {
		t.Fatal("retry result triggered inbox sync")
	}
}
