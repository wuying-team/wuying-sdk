package mobile

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type events chan string

func (e events) OnEvent(s string) { e <- s }
func receive(t *testing.T, e events) map[string]any {
	t.Helper()
	select {
	case raw := <-e:
		var v map[string]any
		if json.Unmarshal([]byte(raw), &v) != nil {
			t.Fatal(raw)
		}
		return v
	case <-time.After(3 * time.Second):
		t.Fatal("missing callback")
		return nil
	}
}
func testClient(t *testing.T) *Client {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	c := &Client{ctx: ctx, cancel: cancel, operations: map[*Operation]int{}}
	t.Cleanup(func() { c.Close() })
	return c
}
func waitDone(t *testing.T, c *Client) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		n := len(c.operations)
		c.mu.Unlock()
		if n == 0 {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("operation retained")
}
func TestFailurePreservesUncertainty(t *testing.T) {
	f := failure(&m.BusinessError{Code: "TRANSPORT_ERROR", Outcome: "unknown", Retryable: false, TraceID: "trace"})
	if f.Code != "TRANSPORT_ERROR" || f.Outcome != "unknown" || f.TraceID != "trace" {
		t.Fatal(f)
	}
	for _, e := range []error{context.Canceled, context.DeadlineExceeded, errors.New("credential secret")} {
		f = failure(e)
		if f.Outcome != "unknown" || f.Retryable {
			t.Fatal(f)
		}
		b, _ := json.Marshal(f)
		if string(b) == "credential secret" {
			t.Fatal("raw error leaked")
		}
	}
}
func TestConfigurationRejectsSharedOrLegacyPaths(t *testing.T) {
	for _, raw := range []string{`{}`, `{"authCode":"secret","dataPath":"relative.db"}`, `{"authCode":"secret","dataPath":"/tmp/a.db","IMPlatformID":5}`} {
		r := NewClient(raw)
		if r.Client != nil || r.Error.Code != "INVALID_ARGUMENT" {
			t.Fatal(r)
		}
	}
}
func TestCreatesOwnRootAndClosesIdempotently(t *testing.T) {
	raw, _ := json.Marshal(map[string]any{"authCode": "test-credential", "dataPath": filepath.Join(t.TempDir(), "business.db")})
	r := NewClient(string(raw))
	if r.Error != nil {
		t.Fatal(r.Error)
	}
	if r.Client.Close() != nil || r.Client.Close() != nil {
		t.Fatal("close failed")
	}
	h := r.Client.Start("runtime.listRuntimes", `{}`, 0, events(make(chan string, 1)))
	if h.StartError() == nil || h.StartError().Code != "CLIENT_CLOSED" {
		t.Fatal(h.StartError())
	}
}
func TestZeroValueNativeObjectsAreSafe(t *testing.T) {
	c := new(Client)
	if c.Close() != nil {
		t.Fatal("close")
	}
	h := c.Start("runtime.listRuntimes", `{}`, 0, events(make(chan string, 1)))
	if h.StartError() == nil {
		t.Fatal("zero Client accepted")
	}
	new(Operation).Cancel()
}
func TestSnapshotAndReceiptTerminal(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	e := make(events, 3)
	h := &Operation{ctx: ctx, stop: cancel, callback: e}
	h.snapshot(m.Snapshot[m.CommandReceipt]{Data: m.CommandReceipt{State: "pending"}})
	if receive(t, e)["terminal"] != false {
		t.Fatal("pending terminal")
	}
	h.snapshot(m.Snapshot[m.CommandReceipt]{Data: m.CommandReceipt{State: "succeeded"}})
	if receive(t, e)["terminal"] != true || ctx.Err() == nil {
		t.Fatal("terminal retained")
	}
	h.fail(context.Canceled)
	if len(e) != 0 {
		t.Fatal("duplicate terminal")
	}
}
func TestStartCopiesBytesAndPreservesNumbers(t *testing.T) {
	c := testClient(t)
	ready, proceed := make(chan struct{}), make(chan struct{})
	c.run = func(ctx context.Context, method string, p parameters, data []byte, h *Operation) (any, error) {
		close(ready)
		<-proceed
		if string(data) != "abc" {
			t.Error("attachment alias")
		}
		var req map[string]any
		d := json.NewDecoder(bytes.NewReader(p.Request))
		d.UseNumber()
		_ = d.Decode(&req)
		return req, nil
	}
	e := make(events, 2)
	data := []byte("abc")
	h := c.StartWithData("attachment.stageAttachment", `{"request":{"size":"9223372036854775807"}}`, data, 0, e)
	if h.StartError() != nil {
		t.Fatal(h.StartError())
	}
	<-ready
	data[0] = 'x'
	close(proceed)
	v := receive(t, e)
	if v["data"].(map[string]any)["size"] != "9223372036854775807" {
		t.Fatal(v)
	}
	waitDone(t, c)
}
func TestBoundsAndUnknownMethodFailBeforeExecution(t *testing.T) {
	c := testClient(t)
	e := make(events, 2)
	for _, h := range []*Operation{c.Start("gateway.arbitrary", `{}`, 0, e), c.StartWithData("runtime.listRuntimes", `{}`, []byte("x"), 0, e), c.Start("runtime.listRuntimes", `{"request":{},"wrong":true}`, 0, e), c.Start("runtime.listRuntimes", `{}`, 600001, e)} {
		if h.StartError() == nil {
			t.Fatal("accepted invalid input")
		}
	}
	c.run = func(ctx context.Context, _ string, _ parameters, _ []byte, _ *Operation) (any, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	hs := []*Operation{}
	for i := 0; i < maxOperations; i++ {
		h := c.Start("runtime.subscribeRuntimes", `{}`, 0, e)
		if h.StartError() != nil {
			t.Fatal(i)
		}
		hs = append(hs, h)
	}
	if c.Start("runtime.subscribeRuntimes", `{}`, 0, e).StartError().Code != "RESOURCE_EXHAUSTED" {
		t.Fatal("missing budget")
	}
	for _, h := range hs {
		h.Cancel()
	}
	waitDone(t, c)
	if len(e) != 0 {
		t.Fatal("callback after cancel")
	}
}
func TestCloseDuringCallbackIsReentrant(t *testing.T) {
	c := testClient(t)
	done := make(chan struct{})
	c.run = func(context.Context, string, parameters, []byte, *Operation) (any, error) { return true, nil }
	c.Start("runtime.listRuntimes", `{}`, 0, callbackFunc(func(string) { c.Close(); close(done) }))
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("deadlock")
	}
	waitDone(t, c)
}

type callbackFunc func(string)

func (f callbackFunc) OnEvent(s string) { f(s) }
func TestDispatchRejectsInvalidRequestBeforeTransport(t *testing.T) {
	c := testClient(t) // nil Managers are safe because decoding fails first.
	e := make(events, 2)
	h := c.Start("conversation.sendMessage", `{"request":{"unknownField":1}}`, 0, e)
	if h.StartError() != nil {
		t.Fatal(h.StartError())
	}
	v := receive(t, e)
	if v["error"].(map[string]any)["outcome"] != "not_started" {
		t.Fatal(v)
	}
	waitDone(t, c)
}
func TestMethodManifestMatchesPolicies(t *testing.T) {
	b, e := os.ReadFile("api.json")
	if e != nil {
		t.Fatal(e)
	}
	var manifest struct {
		Methods []struct {
			Name, Mode string
			Data       bool
		}
	}
	if json.Unmarshal(b, &manifest) != nil || len(manifest.Methods) != 96 {
		t.Fatal("manifest drift")
	}
	seen := map[string]bool{}
	for _, m := range manifest.Methods {
		mode, data, ok := methodPolicy(m.Name)
		if !ok || mode != m.Mode || data != m.Data || seen[m.Name] {
			t.Fatal(m.Name)
		}
		seen[m.Name] = true
	}
}

func TestDeadlineNeverReplaysWrite(t *testing.T) {
	c := testClient(t)
	calls := 0
	c.run = func(ctx context.Context, _ string, _ parameters, _ []byte, _ *Operation) (any, error) {
		calls++
		<-ctx.Done()
		return nil, ctx.Err()
	}
	e := make(events, 2)
	c.Start("conversation.sendMessage", `{"request":{"clientCommandId":"command-1"}}`, 1, e)
	v := receive(t, e)
	f := v["error"].(map[string]any)
	if f["outcome"] != "unknown" || f["retryable"] != false {
		t.Fatal(v)
	}
	waitDone(t, c)
	if calls != 1 {
		t.Fatal("replayed mutation")
	}
}

type testStream struct {
	next          int
	remoteCancels int
}

func (s *testStream) Accepted(context.Context) (m.MessageAccepted, error) {
	return m.MessageAccepted{ClientMessageID: "id", TurnID: "turn"}, nil
}
func (s *testStream) Next(context.Context) (m.StreamChunk, error) {
	s.next++
	if s.next > 1 {
		return m.StreamChunk{}, io.EOF
	}
	return m.StreamChunk{Content: "hello"}, nil
}
func (s *testStream) Result(context.Context) (m.Turn, error) { return m.Turn{State: "completed"}, nil }
func (s *testStream) Cancel(context.Context) (m.StateResult, error) {
	s.remoteCancels++
	return m.StateResult{}, nil
}
func (s *testStream) Close() {}
func TestStreamSeparatesAcceptanceAndCompletion(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	e := make(events, 8)
	h := &Operation{ctx: ctx, stop: cancel, callback: e}
	s := &testStream{}
	if err := pumpStream(ctx, s, h); err != nil {
		t.Fatal(err)
	}
	if receive(t, e)["kind"] != "accepted" || receive(t, e)["kind"] != "chunk" || receive(t, e)["kind"] != "completed" {
		t.Fatal("stream contract")
	}
	h.Cancel()
	if s.remoteCancels != 0 {
		t.Fatal("local cancellation changed remote execution")
	}
}
func TestOutputBudgetFailsClosed(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	e := make(events, 1)
	h := &Operation{ctx: ctx, stop: cancel, callback: e}
	h.emit("result", strings.Repeat("x", 8*1024*1024), nil, true)
	v := receive(t, e)
	if v["kind"] != "error" || v["terminal"] != true {
		t.Fatal("oversized payload crossed binding")
	}
}

func TestOversizedObservationReleasesRegistry(t *testing.T) {
	c := testClient(t)
	c.run = func(ctx context.Context, _ string, _ parameters, _ []byte, h *Operation) (any, error) {
		h.emit("snapshot", strings.Repeat("x", 8*1024*1024), nil, false)
		<-ctx.Done()
		return nil, ctx.Err()
	}
	e := make(events, 2)
	c.Start("runtime.subscribeRuntimes", `{}`, 0, e)
	if receive(t, e)["terminal"] != true {
		t.Fatal("overflow not terminal")
	}
	waitDone(t, c)
	if len(e) != 0 {
		t.Fatal("duplicate terminal")
	}
}

type readyProbe struct {
	calls        int
	panicOnReady bool
}

func (p *readyProbe) OnEvent(string) {}
func (p *readyProbe) OnSubscribed() {
	p.calls++
	if p.panicOnReady {
		panic("fixture")
	}
}
func TestOptionalGoSubscriptionNotification(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	probe := &readyProbe{}
	h := &Operation{ctx: ctx, stop: cancel, callback: probe}
	h.subscribed()
	if probe.calls != 1 {
		t.Fatal("missing subscription readiness")
	}
	h.Cancel()
	h.subscribed()
	if probe.calls != 1 {
		t.Fatal("notification after local cancellation")
	}
	probe = &readyProbe{panicOnReady: true}
	h = &Operation{ctx: ctx, stop: cancel, callback: probe}
	h.subscribed()
	h.mu.Lock()
	stopped := h.canceled
	h.mu.Unlock()
	if !stopped {
		t.Fatal("callback panic did not release local wait")
	}
}
