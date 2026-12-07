package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// TestNewFailsClosedWithoutAtomicIdentity proves the client refuses a store
// that cannot get-or-create the instance id atomically instead of silently
// generating one per process start.
func TestNewFailsClosedWithoutAtomicIdentity(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cfg := testConfig(peer, &storeWithoutIdentity{MessageStateStore: store})
	c, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err == nil {
		_ = c.Close()
		t.Fatal("New accepted a store without the atomic identity capability")
	}
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodeUnauthorized {
		t.Fatalf("error = %v, want UNAUTHORIZED", err)
	}
	if peer.connCount() != 0 {
		t.Fatal("New/refusal must not dial the gateway")
	}
}

// TestIdentityAtomicGetOrCreateAndRestartStable proves the same store hands
// out one stable id across a full client restart.
func TestIdentityAtomicGetOrCreateAndRestartStable(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()

	c1, err := New(testConfig(peer, store), &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	connectClientCtx(t, c1)
	first := c1.ClientInstanceID()
	if first == "" {
		t.Fatal("instance id was not resolved")
	}
	if got := store.instanceID; got != first {
		t.Fatalf("store id %q != client id %q", got, first)
	}
	_ = c1.Close()

	c2, err := New(testConfig(peer, store), &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatalf("New restart: %v", err)
	}
	connectClientCtx(t, c2)
	if c2.ClientInstanceID() != first {
		t.Fatalf("instance id changed across restart: %q -> %q", first, c2.ClientInstanceID())
	}
	_ = c2.Close()

	hellos := peer.framesOfType(frameHello)
	if len(hellos) < 2 {
		t.Fatalf("expected 2 hello frames, got %d", len(hellos))
	}
	for i, h := range hellos[:2] {
		id, _ := h.f.text("clientInstanceId")
		if id != first {
			t.Fatalf("hello %d declared %q, want %q", i, id, first)
		}
	}
}

func TestAuthenticatedIdentityChangeCannotReuseLiveClient(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	provider := &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}}
	c, err := New(testConfig(peer, store), provider)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	connectClientCtx(t, c)
	instanceID := c.ClientInstanceID()
	provider.mu.Lock()
	provider.cred.Token = "token-for-user-2"
	provider.mu.Unlock()
	peer.lastConn().closeNow()
	if !waitFor(t, 5*time.Second, func() bool {
		peer.mu.Lock()
		defer peer.mu.Unlock()
		return len(peer.conns) >= 2 && peer.conns[1].userID == "user-2"
	}) {
		t.Fatal("reconnect with the new credential was not attempted")
	}
	if got := c.UserID(); got != "user-1" {
		t.Fatalf("client adopted another user: %q", got)
	}
	if got := c.ClientInstanceID(); got != instanceID {
		t.Fatalf("client instance changed on rejected login: %q", got)
	}
	if got := c.LinkState(LinkGroupMessage); got == LinkReady {
		t.Fatal("another user's welcome made the old client ready")
	}
}

// TestConnectFailsClosedWhenIdentityStoreErrors proves a store error never
// degrades into a locally generated identity and no dial is attempted.
func TestConnectFailsClosedWhenIdentityStoreErrors(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	store.identityErr = errors.New("disk unavailable")
	c, err := New(testConfig(peer, store), &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = c.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err == nil {
		t.Fatal("Connect succeeded despite identity store failure")
	}
	if peer.connCount() != 0 {
		t.Fatal("the client dialed without a stable identity")
	}

	store.mu.Lock()
	store.identityErr = nil
	store.mu.Unlock()
	ctx2, cancel2 := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel2()
	if err := c.Connect(ctx2); err != nil {
		t.Fatalf("Connect after store recovery: %v", err)
	}
	if got := c.LinkState(LinkGroupMessage); got != LinkReady {
		t.Fatalf("state = %s, want ready", got)
	}
}

// TestLegacyInstanceIDMismatchFailsClosed proves the optional install-id
// override must match the store.
func TestLegacyInstanceIDMismatchFailsClosed(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cfg := testConfig(peer, store)
	cfg.ClientInstanceID = "some-legacy-install-id"
	c, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = c.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	err = c.Connect(ctx)
	var ae *AGMessageError
	if !errors.As(err, &ae) || ae.Code != CodeUnauthorized {
		t.Fatalf("error = %v, want UNAUTHORIZED", err)
	}
}

// TestGroupLinkReadyIndependentOfControlRelay proves a dead control relay
// never gates the group message link.
func TestGroupLinkReadyIndependentOfControlRelay(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cfg := testConfig(peer, store)
	cfg.DisableControlRelay = false
	cfg.ControlRelay = &relay.Config{
		URL:                   "ws://127.0.0.1:1/relay/v1/ws",
		PeerKind:              relay.PeerKindHuman,
		AllowInsecureLoopback: true,
		AcceptTimeout:         time.Second,
	}
	c, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = c.Close() }()
	connectClientCtx(t, c)
	if got := c.LinkState(LinkGroupMessage); got != LinkReady {
		t.Fatalf("group link state = %s, want ready", got)
	}
	if got := c.LinkState(LinkControlRelay); got == LinkReady {
		t.Fatalf("control relay state = %s, want not ready (dead endpoint)", got)
	}
}

func TestControlOnlyClientNeverStartsGroupLink(t *testing.T) {
	peer := newFakePeer(t)
	cfg := testConfig(peer, newMemStore())
	cfg.DisableControlRelay = false
	cfg.DisableGroupMessage = true
	cfg.ControlRelay = &relay.Config{URL: "ws://127.0.0.1:1/relay/v1/ws", PeerKind: relay.PeerKindHuman, AllowInsecureLoopback: true}
	c, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	_ = c.WaitRelayReady(ctx)
	if c.groupLink != nil || c.LinkState(LinkGroupMessage) != LinkClosed {
		t.Fatal("control-only client started the group message link or reported it active")
	}
	if err := c.Connect(ctx); err == nil {
		t.Fatal("Connect must reject a disabled group link")
	}
}

func TestUnifiedClientSharesStoreBackedIdentityWithRelay(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	cfg := testConfig(peer, store)
	cfg.DisableControlRelay = false
	c, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = c.Close() }()
	if c.control == nil {
		t.Fatal("the unified client did not construct its relay link")
	}
	if _, err := c.OnRelayRequest(func(context.Context, relay.RelayRequest) (json.RawMessage, error) {
		return json.RawMessage(`{"ok":true}`), nil
	}); err != nil {
		t.Fatalf("register relay handler: %v", err)
	}
	connectClientCtx(t, c)
	deadline := time.Now().Add(time.Second)
	for c.control.ClientInstanceID() != c.ClientInstanceID() && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if got, want := c.control.ClientInstanceID(), c.ClientInstanceID(); got == "" || got != want {
		t.Fatalf("relay instance ID = %q, message instance ID = %q", got, want)
	}
}

// TestTokenNeverLeaks proves the token only ever appears inside the hello auth
// object: never in a URL, never in another frame's raw bytes and never in an
// error string (even when the provider's own error text carries it).
func TestTokenNeverLeaks(t *testing.T) {
	const token = "top-secret-token-value"
	peer := newFakePeer(t)
	store := newMemStore()
	c, err := New(testConfig(peer, store), &staticProvider{cred: relay.Credential{Token: token}})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	connectClientCtx(t, c)
	_ = c.Close()

	for _, u := range peer.requestURLs() {
		if strings.Contains(u, token) {
			t.Fatalf("token leaked into URL %q", u)
		}
	}
	for _, r := range peer.framesOfType(frameHello) {
		if !strings.Contains(string(r.raw), token) {
			t.Fatal("hello frame does not carry the token in auth")
		}
	}
	for _, typ := range []string{framePing, framePublish, frameHistoryGet, frameCall, framePublishStateGet} {
		for _, r := range peer.framesOfType(typ) {
			if strings.Contains(string(r.raw), token) {
				t.Fatalf("token leaked into %s frame", typ)
			}
		}
	}

	// Provider failure text may contain the token; the SDK must sanitize it.
	failing := &staticProvider{err: errors.New("refresh rejected token " + token)}
	c2, err := New(testConfig(peer, newMemStore()), failing)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = c2.Close() }()
	var reported []error
	c2.OnError(func(e error) { reported = append(reported, e) })
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c2.Connect(ctx); err == nil {
		t.Fatal("Connect succeeded with a failing provider")
	} else if strings.Contains(err.Error(), token) {
		t.Fatalf("connect error leaked the token: %v", err)
	}
	for _, e := range reported {
		if e != nil && strings.Contains(e.Error(), token) {
			t.Fatalf("reported error leaked the token: %v", e)
		}
	}
}

// TestCloseIsTerminalAndIdempotent proves operations after Close fail closed.
func TestCloseIsTerminalAndIdempotent(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)
	if err := c.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := c.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if got := c.LinkState(LinkGroupMessage); got != LinkClosed {
		t.Fatalf("state after close = %s", got)
	}
	if _, err := c.PublishDurable(context.Background(), "agv_a", "", "c-1", jsonData(map[string]any{"type": "x"})); !isCode(err, CodeInternal) {
		t.Fatalf("publish after close = %v", err)
	}
}

// TestReconnectReportsDegradedAndRecovers proves a dropped connection moves
// the group link to degraded and that reconnect reaches ready again.
func TestReconnectReportsDegradedAndRecovers(t *testing.T) {
	peer := newFakePeer(t)
	store := newMemStore()
	c := newTestClient(t, peer, store, nil)
	connectClientCtx(t, c)

	var degraded atomic.Bool
	c.OnLinkState(LinkGroupMessage, func(s LinkState) {
		if s == LinkDegraded {
			degraded.Store(true)
		}
	})
	peer.lastConn().closeNow()
	if !waitFor(t, 3*time.Second, degraded.Load) {
		t.Fatal("group link never reported degraded after the socket dropped")
	}
	if !waitFor(t, 5*time.Second, func() bool { return c.LinkState(LinkGroupMessage) == LinkReady }) {
		t.Fatalf("group link did not recover, state=%s", c.LinkState(LinkGroupMessage))
	}
	if peer.connCount() < 2 {
		t.Fatalf("connections = %d, want a reconnect", peer.connCount())
	}
}

func connectClientCtx(t *testing.T, c *Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := c.Connect(ctx); err != nil {
		t.Fatalf("Connect: %v", err)
	}
	if got := c.LinkState(LinkGroupMessage); got != LinkReady {
		t.Fatalf("group link state = %s, want ready", got)
	}
}
