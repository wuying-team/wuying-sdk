package agmessage

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"nhooyr.io/websocket"
)

func presenceTestClient(t *testing.T) (*Client, *atomic.Int64) {
	t.Helper()
	calls := &atomic.Int64{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		for {
			_, raw, err := ws.Read(r.Context())
			if err != nil {
				return
			}
			var f map[string]any
			if json.Unmarshal(raw, &f) != nil {
				return
			}
			var reply map[string]any
			switch f["type"] {
			case "hello":
				reply = map[string]any{"version": 1, "type": "welcome", "frameId": f["frameId"], "sessionId": "s", "userId": "human", "serverTime": time.Now().UnixMilli(), "dedupEpoch": "epoch", "acceptSyncRequests": f["acceptSyncRequests"], "limits": map[string]int{"dataBytes": 131072, "frameBytes": 262144, "maxSyncTimeoutMs": 120000}, "data": nil}
			case "presence_get":
				calls.Add(1)
				states := []map[string]string{}
				forbidden := false
				for _, value := range f["targetUserIds"].([]any) {
					id := value.(string)
					if id == "other" {
						forbidden = true
					}
					states = append(states, map[string]string{"userId": id, "state": "online"})
				}
				if forbidden {
					reply = map[string]any{"version": 1, "type": "error", "frameId": f["frameId"], "error": map[string]any{"code": "FORBIDDEN", "message": "not owner"}, "data": nil}
				} else {
					reply = map[string]any{"version": 1, "type": "presence_state", "frameId": f["frameId"], "checkedAtMs": 123, "states": states, "data": nil}
				}
			case "ping":
				reply = map[string]any{"version": 1, "type": "pong", "frameId": f["frameId"], "data": nil}
			default:
				continue
			}
			out, _ := json.Marshal(reply)
			if ws.Write(r.Context(), websocket.MessageText, out) != nil {
				return
			}
		}
	}))
	t.Cleanup(server.Close)
	cfg := DefaultConfig()
	cfg.Role = RoleHuman
	cfg.DisableGroupMessage = true
	cfg.Store = newMemStore()
	cfg.GatewayAddr = server.URL
	cfg.AllowInsecureLoopback = true
	client, err := New(cfg, &staticProvider{cred: Credential{Token: "human-token"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client, calls
}

func TestHumanDeviceMonitoringAtomicReplacementAndUnknown(t *testing.T) {
	c, calls := presenceTestClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	states, err := c.UpdateDevices(ctx, []string{"device"})
	if err != nil || len(states) != 1 || states[0].State != "online" {
		t.Fatal(states, err)
	}
	if _, err = c.UpdateDevices(ctx, []string{"device", "other"}); err == nil {
		t.Fatal("unauthorized list accepted")
	}
	c.devices.mu.Lock()
	targets := strings.Join(c.devices.targets, ",")
	c.devices.mu.Unlock()
	if targets != "device" {
		t.Fatal("failed update changed targets", targets)
	}
	unknown := make(chan struct{}, 4)
	stop, err := c.OnDevicePresence(func(item DevicePresence) {
		if item.State == "unknown" {
			select {
			case unknown <- struct{}{}:
			default:
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-unknown:
	case <-ctx.Done():
		t.Fatal("stale online replayed to first subscriber")
	}
	if !waitFor(t, time.Second, func() bool { return calls.Load() >= 3 }) {
		t.Fatal("no shared refresh")
	}
	c.devices.onLinkState(LinkDegraded)
	c.devices.mu.Lock()
	state := c.devices.states["device"].State
	c.devices.mu.Unlock()
	if state != "unknown" {
		t.Fatal("disconnect claimed offline/online", state)
	}
	stop()
	c.devices.mu.Lock()
	running := c.devices.cancel != nil
	c.devices.mu.Unlock()
	if running {
		t.Fatal("last unsubscribe did not stop polling")
	}
	if _, err = c.UpdateDevices(ctx, nil); err != nil {
		t.Fatal(err)
	}
	_ = c.Close()
	if _, err = c.GetDevicePresence(ctx, "device"); err == nil {
		t.Fatal("closed client accepted presence")
	}
}

func TestMachineCannotMonitorHumanDevices(t *testing.T) {
	peer := newFakePeer(t)
	cfg := testConfig(peer, newMemStore())
	cfg.Role = RoleMachine
	c := newTestClient(t, peer, cfg.Store, &cfg)
	if _, err := c.GetDevicePresence(context.Background(), "device"); err == nil {
		t.Fatal("machine presence accepted")
	}
}
