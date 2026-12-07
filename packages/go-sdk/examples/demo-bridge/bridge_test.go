package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/mobile"
	"nhooyr.io/websocket"
)

const testOrigin = "http://127.0.0.1:30139"
const testToken = "fixture-secret-01234567890123456789"

func bridgeFixture(t *testing.T) (*bridge, string) {
	t.Helper()
	raw, e := os.ReadFile("../../mobile/api.json")
	if e != nil {
		t.Fatal(e)
	}
	b, e := newBridge(testOrigin, testToken, t.TempDir(), raw, "")
	if e != nil {
		t.Fatal(e)
	}
	server := httptest.NewServer(b)
	t.Cleanup(func() { b.close(); server.Close() })
	return b, "ws" + strings.TrimPrefix(server.URL, "http") + "/ws"
}
func dial(t *testing.T, address string) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, _, err := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {testOrigin}, "Authorization": {"Bearer " + testToken}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close(websocket.StatusNormalClosure, "test") })
	return c
}
func write(t *testing.T, c *websocket.Conn, value any) {
	t.Helper()
	raw, _ := json.Marshal(value)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if c.Write(ctx, websocket.MessageText, raw) != nil {
		t.Fatal("write failed")
	}
}
func read(t *testing.T, c *websocket.Conn) map[string]any {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, raw, e := c.Read(ctx)
	if e != nil {
		t.Fatal(e)
	}
	var v map[string]any
	if json.Unmarshal(raw, &v) != nil {
		t.Fatal("invalid wire")
	}
	return v
}
func initClient(t *testing.T, c *websocket.Conn) {
	t.Helper()
	write(t, c, map[string]any{"type": "init", "id": "init", "config": map[string]string{"authCode": "fake-unredeemed"}})
	v := read(t, c)
	if v["type"] != "ready" || len(v["manifest"].(map[string]any)["methods"].([]any)) != 96 {
		t.Fatal(v)
	}
}
func eventFor(t *testing.T, c *websocket.Conn, id string) map[string]any {
	t.Helper()
	for {
		v := read(t, c)
		if v["id"] == id && v["event"] != nil {
			return v["event"].(map[string]any)
		}
	}
}
func TestProxySecretAndExactOriginRequired(t *testing.T) {
	_, address := bridgeFixture(t)
	for _, headers := range []http.Header{{}, {"Origin": {testOrigin}}, {"Origin": {"https://evil.invalid"}, "Authorization": {"Bearer " + testToken}}} {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_, resp, e := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: headers})
		cancel()
		if e == nil || resp.StatusCode != 403 {
			t.Fatal("untrusted WebSocket accepted")
		}
	}
}
func TestRealSDKAllMethodsPreflightAndPrivateData(t *testing.T) {
	b, address := bridgeFixture(t)
	c := dial(t, address)
	initClient(t, c)
	entries, _ := os.ReadDir(b.dataDir)
	if len(entries) != 1 {
		t.Fatal("missing private account cache")
	}
	info, _ := os.Stat(b.dataDir + "/" + entries[0].Name())
	if info.Mode().Perm()&0077 != 0 {
		t.Fatal("cache not private")
	}
	var manifest struct {
		Methods []struct {
			Name string `json:"name"`
		}
	}
	_ = json.Unmarshal(b.manifest, &manifest)
	for _, method := range manifest.Methods {
		id := method.Name
		write(t, c, map[string]any{"type": "start", "id": id, "method": method.Name, "envelope": map[string]any{"request": map[string]any{"unknownBridgeField": true}}})
		event := eventFor(t, c, id)
		f := event["error"].(map[string]any)
		if event["terminal"] != true || f["code"] != "INVALID_ARGUMENT" || f["outcome"] != "not_started" {
			t.Fatal(method.Name, event)
		}
	}
	_ = c.Close(websocket.StatusNormalClosure, "done")
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		entries, _ = os.ReadDir(b.dataDir)
		if len(entries) == 0 {
			return
		}
		time.Sleep(time.Millisecond * 5)
	}
	t.Fatal("client cache retained after socket close")
}

type fakeOperation struct {
	mu           sync.Mutex
	canceled     bool
	startFailure *mobile.Failure
}

func (o *fakeOperation) StartError() *mobile.Failure { return o.startFailure }
func (o *fakeOperation) Cancel()                     { o.mu.Lock(); o.canceled = true; o.mu.Unlock() }
func (o *fakeOperation) isCanceled() bool            { o.mu.Lock(); defer o.mu.Unlock(); return o.canceled }

type fakeClient struct {
	mu        sync.Mutex
	handles   []*fakeOperation
	closed    bool
	callbacks []mobile.Callback
}

func (c *fakeClient) start(method, raw string, data []byte, timeout int64, cb mobile.Callback) localOperation {
	op := &fakeOperation{}
	c.mu.Lock()
	c.handles = append(c.handles, op)
	c.callbacks = append(c.callbacks, cb)
	c.mu.Unlock()
	if method == "watch" {
		if ready, ok := cb.(interface{ OnSubscribed() }); ok {
			ready.OnSubscribed()
		}
	}
	if method == "early" {
		cb.OnEvent(`{"kind":"result","data":{"revision":"9223372036854775807"},"terminal":true}`)
	}
	return op
}
func (c *fakeClient) close() *mobile.Failure { c.mu.Lock(); c.closed = true; c.mu.Unlock(); return nil }
func TestEarlyTerminalCancelAndClose(t *testing.T) {
	b, address := bridgeFixture(t)
	client := &fakeClient{}
	b.factory = func(string) (sdkClient, *mobile.Failure) { return client, nil }
	c := dial(t, address)
	initClient(t, c)
	write(t, c, map[string]any{"type": "start", "id": "early", "method": "early", "envelope": map[string]any{"request": map[string]any{}}})
	e := eventFor(t, c, "early")
	if e["data"].(map[string]any)["revision"] != "9223372036854775807" {
		t.Fatal(e)
	}
	write(t, c, map[string]any{"type": "start", "id": "watch", "method": "watch", "envelope": map[string]any{"request": map[string]any{}}})
	v := read(t, c)
	if v["type"] != "started" {
		t.Fatal(v)
	}
	write(t, c, map[string]any{"type": "cancel", "id": "watch"})
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		client.mu.Lock()
		handles := append([]*fakeOperation(nil), client.handles...)
		client.mu.Unlock()
		if len(handles) == 2 && handles[0].isCanceled() && handles[1].isCanceled() {
			break
		}
		time.Sleep(time.Millisecond)
	}
	client.mu.Lock()
	handles := append([]*fakeOperation(nil), client.handles...)
	client.mu.Unlock()
	if !handles[0].isCanceled() || !handles[1].isCanceled() {
		t.Fatal("handle retained")
	}
	_ = c.Close(websocket.StatusNormalClosure, "done")
	deadline = time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		client.mu.Lock()
		closed := client.closed
		client.mu.Unlock()
		if closed {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("client retained")
}
func TestBrowserCannotSelectDatabaseOrCloudEndpoint(t *testing.T) {
	for _, field := range []string{"dataPath", "salesEndpoint", "accessKeyID"} {
		t.Run(field, func(t *testing.T) {
			_, address := bridgeFixture(t)
			c := dial(t, address)
			write(t, c, map[string]any{"type": "init", "id": "init", "config": map[string]any{"authCode": "fake", field: "not-allowed"}})
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			_, _, err := c.Read(ctx)
			if err == nil {
				t.Fatal("unsafe config accepted")
			}
		})
	}
}

func TestSessionsIsolateCancellationAndEnforceCapacity(t *testing.T) {
	b, address := bridgeFixture(t)
	var mu sync.Mutex
	var clients []*fakeClient
	b.factory = func(string) (sdkClient, *mobile.Failure) {
		c := &fakeClient{}
		mu.Lock()
		clients = append(clients, c)
		mu.Unlock()
		return c, nil
	}
	peers := make([]*websocket.Conn, 4)
	for i := range peers {
		peers[i] = dial(t, address)
		initClient(t, peers[i])
	}
	for i := 0; i < 2; i++ {
		write(t, peers[i], map[string]any{"type": "start", "id": "same-id", "method": "watch", "envelope": map[string]any{"request": map[string]any{}}})
		if read(t, peers[i])["type"] != "started" {
			t.Fatal("missing start")
		}
	}
	write(t, peers[0], map[string]any{"type": "cancel", "id": "same-id"})
	write(t, peers[0], map[string]any{"type": "start", "id": "barrier", "method": "early", "envelope": map[string]any{"request": map[string]any{}}})
	_ = eventFor(t, peers[0], "barrier")
	mu.Lock()
	first, second := clients[0], clients[1]
	mu.Unlock()
	first.mu.Lock()
	a := first.handles[0]
	first.mu.Unlock()
	second.mu.Lock()
	other := second.handles[0]
	second.mu.Unlock()
	if !a.isCanceled() || other.isCanceled() {
		t.Fatal("cancellation crossed a client boundary")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	excess, _, e := websocket.Dial(ctx, address, &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {testOrigin}, "Authorization": {"Bearer " + testToken}}})
	if e == nil {
		defer excess.Close(websocket.StatusNormalClosure, "test")
		_, _, e = excess.Read(ctx)
		if websocket.CloseStatus(e) != websocket.StatusTryAgainLater {
			t.Fatal("capacity was not enforced", e)
		}
	}
}

func TestSubscriptionFailureDoesNotReportStarted(t *testing.T) {
	_, address := bridgeFixture(t)
	c := dial(t, address)
	initClient(t, c)
	write(t, c, map[string]any{"type": "start", "id": "bad-group", "method": "conversation.subscribeLiveProcess", "envelope": map[string]any{"request": map[string]any{"runtimeId": ""}}})
	first := read(t, c)
	if first["type"] == "started" {
		t.Fatal("subscription acknowledged before Manager setup")
	}
	e := first["event"].(map[string]any)
	if e["error"].(map[string]any)["code"] != "INVALID_ARGUMENT" {
		t.Fatal(first)
	}
}
