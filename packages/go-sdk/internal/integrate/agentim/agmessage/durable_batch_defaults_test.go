package agmessage

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestDurableBatchMachineDefaultsAndExplicitDisable(t *testing.T) {
	p := newBatchPeer(t)
	for _, tc := range []struct {
		name                   string
		role                   IdentityRole
		off, controlOnly, want bool
	}{
		{"machine-default", RoleMachine, false, false, true},
		{"machine-explicit-off", RoleMachine, true, false, false},
		{"human-default", RoleHuman, false, false, false},
		{"legacy-default", "", false, false, false},
		{"control-only", RoleMachine, false, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := testConfig(p.peer, newBatchMemoryStore())
			cfg.Role = tc.role
			cfg.DurableBatch = nil
			if tc.off {
				cfg.DurableBatch = &DurableBatchConfig{Enabled: false}
			}
			if tc.controlOnly {
				cfg.DisableGroupMessage = true
				cfg.DisableControlRelay = false
			}
			c, err := New(cfg, &staticProvider{cred: Credential{Token: "machine-token"}})
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			if (c.batchSender != nil) != tc.want {
				t.Fatal("wrong default mode", c.cfg.DurableBatch)
			}
			if tc.want && (c.batchSender.cfg.MaxItems != 32 || c.batchSender.cfg.MaxBytes != 192*1024 || c.batchSender.cfg.MaxDelay != 2*time.Millisecond) {
				t.Fatal("wrong default limits")
			}
			if !tc.off && cfg.DurableBatch != nil {
				t.Fatal("caller config was modified")
			}
		})
	}
	// 复制显式配置，调用者随后改指针不能把已构造的Client切换为另一模式。
	cfg := testConfig(p.peer, newBatchMemoryStore())
	cfg.Role = RoleMachine
	override := &DurableBatchConfig{Enabled: false}
	cfg.DurableBatch = override
	c, err := New(cfg, &staticProvider{cred: Credential{Token: "machine-token"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	override.Enabled = true
	if c.cfg.DurableBatch.Enabled || c.batchSender != nil {
		t.Fatal("external mutation changed mode")
	}
}

func TestDurableBatchDefaultRequiresAtomicStoreAndNoFallback(t *testing.T) {
	p := newBatchPeer(t)
	cfg := testConfig(p.peer, newMemStore())
	cfg.Role = RoleMachine
	cfg.DurableBatch = nil
	if _, err := New(cfg, &staticProvider{cred: Credential{Token: "machine-token"}}); err == nil || !strings.Contains(err.Error(), "AtomicDurableBatchStore") {
		t.Fatal("missing atomic capability silently downgraded", err)
	}
	cfg.DurableBatch = &DurableBatchConfig{Enabled: false}
	c, err := New(cfg, &staticProvider{cred: Credential{Token: "machine-token"}})
	if err != nil {
		t.Fatal("explicit off rejected legacy Store", err)
	}
	defer c.Close()
}

func TestDurableBatchDefaultNegotiationAndPublish(t *testing.T) {
	p := newBatchPeer(t)
	cfg := testConfig(p.peer, newBatchMemoryStore())
	cfg.Role = RoleMachine
	cfg.ReceiveMode = ReceivePublishOnly
	cfg.DurableBatch = nil
	c, err := New(cfg, &staticProvider{cred: Credential{Token: "token-for-machine"}})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err = c.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	r, err := c.PublishDurable(ctx, "agv_"+strings.Repeat("a", 64), "", "default-batch", json.RawMessage(`{"type":"x"}`))
	if err != nil || r.State != PublishStateAccepted {
		t.Fatal(r, err)
	}
	if len(p.snapshot()) != 1 || len(p.peer.framesOfType(framePublish)) != 0 {
		t.Fatal("default sent old single frame")
	}
	// 同一机器Client的transient仍使用原publish帧，不能进入durable队列。
	_, err = c.PublishTransient(ctx, "agv_"+strings.Repeat("a", 64), "", "default-transient", json.RawMessage(`{"type":"x"}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.snapshot()) != 1 || len(p.peer.framesOfType(framePublish)) != 1 {
		t.Fatal("transient entered durable batch")
	}
}
