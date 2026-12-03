package agmessage

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
	"nhooyr.io/websocket"
)

// 使用真实回环中继连接与可阻塞目录的消息服务，验证两条链路的生命周期隔离。
type lifecycleFixture struct {
	client      *Client
	message     *fakePeer
	blockGroup  atomic.Bool
	holdAck     atomic.Bool
	hellos      atomic.Int32
	requests    chan struct{}
	mu          sync.Mutex
	controlConn *websocket.Conn
}

func newLifecycleFixture(t *testing.T, store MessageStateStore) *lifecycleFixture {
	t.Helper()
	f := &lifecycleFixture{message: newFakePeer(t), requests: make(chan struct{}, 16)}
	f.blockGroup.Store(true)
	f.message.onFrame(frameCall, func(*fakeConn, *frame) bool { return f.blockGroup.Load() })
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "done")
		f.mu.Lock()
		f.controlConn = conn
		f.mu.Unlock()
		for {
			_, raw, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			var frame map[string]json.RawMessage
			if json.Unmarshal(raw, &frame) != nil {
				return
			}
			var kind, id string
			_ = json.Unmarshal(frame["type"], &kind)
			_ = json.Unmarshal(frame["frameId"], &id)
			var reply map[string]any
			switch kind {
			case "hello":
				f.hellos.Add(1)
				reply = map[string]any{"version": 1, "type": "welcome", "frameId": id, "sessionId": "lifecycle-session", "userId": "user-1", "serverTime": time.Now().UnixMilli(), "dedupEpoch": "epoch-1", "limits": map[string]any{"dataBytes": 131072, "frameBytes": 262144, "maxSyncTimeoutMs": 120000}, "data": nil}
				if value, ok := frame["acceptSyncRequests"]; ok {
					var accepted bool
					_ = json.Unmarshal(value, &accepted)
					reply["acceptSyncRequests"] = accepted
				}
			case "ping":
				reply = map[string]any{"version": 1, "type": "pong", "frameId": id, "data": nil}
			case "request":
				select {
				case f.requests <- struct{}{}:
				default:
				}
				if f.holdAck.Load() {
					continue
				}
				var requestID string
				_ = json.Unmarshal(frame["requestId"], &requestID)
				reply = map[string]any{"version": 1, "type": "ack", "requestId": requestID, "groupId": "rlg_test", "status": "accepted", "acceptedAt": time.Now().UnixMilli(), "dedupExpiresAt": time.Now().Add(time.Hour).UnixMilli(), "persisted": false, "data": nil, "error": nil}
			default:
				continue
			}
			encoded, _ := json.Marshal(reply)
			if conn.Write(r.Context(), websocket.MessageText, encoded) != nil {
				return
			}
		}
	}))
	t.Cleanup(server.Close)
	cfg := testConfig(f.message, store)
	cfg.DisableControlRelay = false
	cfg.AcceptTimeout = 100 * time.Millisecond
	cfg.SyncTimeout = time.Second
	rc := relay.DefaultConfig()
	rc.URL = strings.Replace(server.URL, "http://", "ws://", 1) + "/relay/v1/ws"
	rc.PeerKind = relay.PeerKindHuman
	rc.AllowInsecureLoopback = true
	cfg.ControlRelay = &rc
	client, err := New(cfg, &staticProvider{cred: relay.Credential{Token: "token-for-user-1"}})
	if err != nil {
		t.Fatal(err)
	}
	f.client = client
	t.Cleanup(func() { _ = client.Close() })
	return f
}

func lifecycleReady(t *testing.T, c *Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.WaitRelayReady(ctx); err != nil {
		t.Fatalf("control ready: %v", err)
	}
}

func lifecycleSend(t *testing.T, c *Client) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	result, err := c.RelaySend(ctx, RelaySendOptions{TargetUserID: "machine-1", Data: json.RawMessage(`{"type":"lifecycle_probe"}`)})
	if err != nil || result == nil {
		t.Fatalf("relay send: result=%v error=%v", result, err)
	}
}

func TestLifecycleRepeatedGroupWaitTimeoutKeepsRelayAndSyncProgress(t *testing.T) {
	f := newLifecycleFixture(t, newMemStore())
	lifecycleReady(t, f.client)
	root := f.client.supCtx
	for range 3 {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		err := f.client.Connect(ctx)
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("group wait: %v", err)
		}
		lifecycleSend(t, f.client)
		if f.client.LinkState(LinkControlRelay) != LinkReady || f.client.control.State() != relay.StateConnected || f.client.supCtx != root {
			t.Fatal("group timeout changed ready control or its owning lifecycle")
		}
	}
	f.blockGroup.Store(false)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := f.client.Connect(ctx); err != nil {
		t.Fatal(err)
	}
	if f.hellos.Load() != 1 || f.message.frameCount(frameHello) != 1 {
		t.Fatal("waiters restarted an existing connection")
	}
}

func TestLifecycleOneConnectWaiterCannotCancelAnother(t *testing.T) {
	f := newLifecycleFixture(t, newMemStore())
	lifecycleReady(t, f.client)
	short, cancelShort := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer cancelShort()
	long, cancelLong := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelLong()
	first, second := make(chan error, 1), make(chan error, 1)
	go func() { first <- f.client.Connect(short) }()
	go func() { second <- f.client.Connect(long) }()
	if err := <-first; !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("short waiter: %v", err)
	}
	f.blockGroup.Store(false)
	if err := <-second; err != nil {
		t.Fatalf("other waiter was cancelled: %v", err)
	}
	lifecycleSend(t, f.client)
	if f.hellos.Load() != 1 {
		t.Fatal("duplicate control startup")
	}
}

func TestLifecyclePreCancelledWaitDoesNotStartConnections(t *testing.T) {
	f := newLifecycleFixture(t, newMemStore())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := f.client.Connect(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := f.client.WaitRelayReady(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if f.client.supCancel != nil || f.client.clientInstanceID != "" || f.hellos.Load() != 0 || f.message.frameCount(frameHello) != 0 {
		t.Fatal("pre-cancelled waiter started network or identity work")
	}
}

func TestLifecycleCloseStopsWaitersAndPendingRelay(t *testing.T) {
	f := newLifecycleFixture(t, newMemStore())
	lifecycleReady(t, f.client)
	f.holdAck.Store(true)
	groupResult, relayResult := make(chan error, 1), make(chan error, 1)
	go func() { groupResult <- f.client.Connect(context.Background()) }()
	go func() {
		_, err := f.client.RelaySend(context.Background(), RelaySendOptions{TargetUserID: "machine-1", Data: json.RawMessage(`{"type":"pending"}`)})
		relayResult <- err
	}()
	select {
	case <-f.requests:
	case <-time.After(time.Second):
		t.Fatal("pending request did not reach peer")
	}
	if err := f.client.Close(); err != nil {
		t.Fatal(err)
	}
	for _, ch := range []chan error{groupResult, relayResult} {
		select {
		case err := <-ch:
			if err == nil {
				t.Fatal("closed pending call reported success")
			}
		case <-time.After(time.Second):
			t.Fatal("Close left a waiter blocked")
		}
	}
	if f.client.LinkState(LinkControlRelay) != LinkClosed || f.client.LinkState(LinkGroupMessage) != LinkClosed {
		t.Fatal("closed client revived")
	}
	if err := f.client.Connect(context.Background()); err == nil {
		t.Fatalf("Connect after Close: %v", err)
	}
	if err := f.client.WaitRelayReady(context.Background()); err == nil {
		t.Fatal("closed control restarted")
	}
	if f.hellos.Load() != 1 {
		t.Fatal("Close started another control connection")
	}
}

func TestLifecycleActualRelayDisconnectRecoversDuringGroupSync(t *testing.T) {
	f := newLifecycleFixture(t, newMemStore())
	lifecycleReady(t, f.client)
	root := f.client.supCtx
	f.mu.Lock()
	conn := f.controlConn
	f.mu.Unlock()
	if conn == nil {
		t.Fatal("no control socket")
	}
	_ = conn.Close(websocket.StatusGoingAway, "injected disconnect")
	if !waitFor(t, 3*time.Second, func() bool { return f.hellos.Load() == 2 && f.client.LinkState(LinkControlRelay) == LinkReady }) {
		t.Fatal("control did not reconnect")
	}
	lifecycleSend(t, f.client)
	if f.client.supCtx != root || f.client.LinkState(LinkGroupMessage) == LinkReady {
		t.Fatal("control recovery reset lifecycle or fabricated group ready")
	}
}

type lifecycleIdentityStore struct {
	*memStore
	unavailable atomic.Bool
	calls       atomic.Int32
}

func (s *lifecycleIdentityStore) GetOrCreateClientInstanceID(ctx context.Context) (string, error) {
	s.calls.Add(1)
	if s.unavailable.Load() {
		return "", errors.New("temporary identity store unavailable")
	}
	return s.memStore.GetOrCreateClientInstanceID(ctx)
}

func TestLifecycleIdentityStoreRecoversWithoutRestartingClient(t *testing.T) {
	s := &lifecycleIdentityStore{memStore: newMemStore()}
	s.unavailable.Store(true)
	f := newLifecycleFixture(t, s)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	err := f.client.WaitRelayReady(ctx)
	cancel()
	if !errors.Is(err, context.DeadlineExceeded) || s.calls.Load() == 0 || f.hellos.Load() != 0 {
		t.Fatalf("unexpected initial attempt: %v", err)
	}
	root := f.client.supCtx
	s.unavailable.Store(false)
	lifecycleReady(t, f.client)
	lifecycleSend(t, f.client)
	if f.client.supCtx != root || f.hellos.Load() != 1 {
		t.Fatal("storage recovery recreated client or rebound control")
	}
}
