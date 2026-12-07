package relay

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestHandlerCapabilityNegotiatesAndReconnects(t *testing.T) {
	peer := newFakePeer(t)
	c := newTestClient(t, peer, "human", testClientOptions{})
	c.cfg.AdvertiseHandlerCapabilities = true
	connectClient(t, c)
	first := peer.framesOfType(frameHello)[0].f
	if value, ok, err := first.optBoolean("acceptSyncRequests"); err != nil || !ok || value {
		t.Fatal("missing handler advertised as capable")
	}
	unsub, err := c.OnRequest(func(context.Context, RelayRequest) (json.RawMessage, error) { return json.RawMessage(`{}`), nil })
	if err != nil {
		t.Fatal(err)
	}
	if !waitFor(t, 3*time.Second, func() bool { return peer.connCount() >= 2 && c.State() == StateConnected }) {
		t.Fatal("handler did not refresh session")
	}
	frames := peer.framesOfType(frameHello)
	if value, _, _ := frames[len(frames)-1].f.optBoolean("acceptSyncRequests"); !value {
		t.Fatal("new handler missing capability")
	}
	unsub()
	unsub()
	if !waitFor(t, 3*time.Second, func() bool { return peer.connCount() >= 3 && c.State() == StateConnected }) {
		t.Fatal("unregister did not refresh session")
	}
	frames = peer.framesOfType(frameHello)
	if value, _, _ := frames[len(frames)-1].f.optBoolean("acceptSyncRequests"); value {
		t.Fatal("removed handler still advertised")
	}
}

func TestHandlerCapabilityRequiresServerEcho(t *testing.T) {
	peer := newFakePeer(t)
	peer.onFrame(frameHello, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		fc.sendBytes(welcomeFrame(id, "s", "human", peer.epoch))
		return true
	})
	c := newTestClient(t, peer, "human", testClientOptions{})
	c.cfg.AdvertiseHandlerCapabilities = true
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	err := c.Connect(ctx)
	assertRelayCode(t, err, CodeUnsupportedVersion)
}

func TestPresenceReturnsExactAuthorizedDeviceSet(t *testing.T) {
	peer := newFakePeer(t)
	peer.onFrame(framePresenceGet, func(fc *fakeConn, f *frame) bool {
		id, _ := f.text("frameId")
		b := newFrameBuilder(framePresenceState)
		b.str("frameId", id)
		b.integer("checkedAtMs", 123)
		b.rawField("states", []byte(`[{"userId":"device","state":"online"}]`))
		b.null("data")
		raw, _ := b.finish()
		fc.sendBytes(raw)
		return true
	})
	c := newTestClient(t, peer, "human", testClientOptions{})
	connectClient(t, c)
	result, err := c.GetPresence(context.Background(), []string{"device"})
	if err != nil || len(result.States) != 1 || result.States[0].State != "online" {
		t.Fatal(result, err)
	}
	if _, err = c.GetPresence(context.Background(), []string{"other"}); err == nil {
		t.Fatal("accepted wrong device reply")
	}
	if _, err = c.GetPresence(context.Background(), []string{"device", "device"}); err == nil {
		t.Fatal("accepted duplicate devices")
	}
}
