package business

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func previewFrames(t *testing.T) []json.RawMessage {
	t.Helper()
	raw, e := os.ReadFile("../../../../testdata/live-process/gateway-tool-activity-running.json")
	if e != nil {
		t.Fatal(e)
	}
	var out []json.RawMessage
	if e = json.Unmarshal(raw, &out); e != nil {
		t.Fatal(e)
	}
	return out
}
func previewActivityCount(t *testing.T, f *ExecutionActivityStreamFixture) int {
	t.Helper()
	v, e := f.Service.ConversationView(context.Background(), "runtime", "root")
	if e != nil {
		t.Fatal(e)
	}
	return len(v.Activities)
}
func TestActivityPreviewRetainsOriginalAdmissionAndBudgets(t *testing.T) {
	for _, mode := range []string{"sender", "group", "envelope-root", "envelope-machine", "row-root", "row-group", "private", "invalid-json", "oversize", "old-client", "stored-revoke", "stored-generation"} {
		t.Run(mode, func(t *testing.T) {
			f := NewExecutionActivityStreamFixture(t)
			frame := previewFrames(t)[0]
			event := f.event(frame, 1)
			var envelope Envelope
			if e := json.Unmarshal(event.Data, &envelope); e != nil {
				t.Fatal(e)
			}
			client := f.client
			switch mode {
			case "sender":
				event.SenderUserID = "foreign"
			case "group":
				event.GroupID = "agv_foreign"
			case "envelope-root":
				envelope.Root = "foreign"
			case "envelope-machine":
				envelope.Machine = "foreign"
			case "row-root":
				envelope.Row.RootConversationID = "foreign"
			case "row-group":
				envelope.Row.GroupID = "agv_foreign"
			case "old-client":
				client = &sdk.Client{}
			case "stored-revoke", "stored-generation":
				g, ok, e := f.Service.state.LoadGroupState(context.Background(), "agv_fixture")
				if e != nil || !ok {
					t.Fatal("group fixture missing")
				}
				if mode == "stored-revoke" {
					g.Visible = false
				} else {
					g.MembershipGeneration++
				}
				if e = f.Service.state.SaveGroupState(context.Background(), g); e != nil {
					t.Fatal(e)
				}
			case "invalid-json":
				envelope.Row.Payload = "{"
			case "private", "oversize":
				var body map[string]any
				_ = json.Unmarshal(frame, &body)
				if mode == "private" {
					body["visibility"] = "internal"
				} else {
					body["padding"] = string(make([]byte, activityPreviewRowBytes))
				}
				b, _ := json.Marshal(body)
				envelope.Row.Payload = string(b)
			}
			event.Data, _ = json.Marshal(envelope)
			f.Service.previewStream(context.Background(), client, event)
			rows := f.Service.withActivityPreviews(context.Background(), f.target, "root", nil)
			if len(rows) != 0 {
				t.Fatal("unverified or over-budget stream entered public display")
			}
			if f.StoredHubRows(t) != 0 {
				t.Fatal("display stream persisted")
			}
		})
	}
}
func TestActivityPreviewReplayAndDurableCutover(t *testing.T) {
	f := NewExecutionActivityStreamFixture(t)
	frame := previewFrames(t)[0]
	if e := f.Send(frame, 1); e != nil {
		t.Fatal(e)
	}
	if e := f.Send(frame, 1); e != nil {
		t.Fatal(e)
	}
	v, e := f.Service.ConversationView(context.Background(), "runtime", "root")
	if e != nil || len(v.Activities) != 1 || v.Activities[0].FrameCount != 1 {
		t.Fatal("replay did not share one original activity frame")
	}
	if f.StoredHubRows(t) != 0 {
		t.Fatal("stream became durable")
	}
	event := f.event(frame, 1)
	var envelope Envelope
	_ = json.Unmarshal(event.Data, &envelope)
	if e = f.Service.apply(context.Background(), f.target, event.GroupID, envelope, nil); e != nil {
		t.Fatal(e)
	}
	v, e = f.Service.ConversationView(context.Background(), "runtime", "root")
	if e != nil || len(v.Activities) != 1 || v.Activities[0].FrameCount != 1 {
		t.Fatal("original durable cutover duplicated activity")
	}
	f.Service.activityPreview.mu.Lock()
	for _, g := range f.Service.activityPreview.groups {
		if len(g.rows) != 0 {
			t.Error("durable original left an unnecessary display copy")
		}
	}
	f.Service.activityPreview.mu.Unlock()
}
func TestActivityPreviewNoLiveLeaseExpiryAndClose(t *testing.T) {
	f := NewExecutionActivityStreamFixture(t)
	if e := f.Send(previewFrames(t)[0], 1); e != nil {
		t.Fatal(e)
	}
	if previewActivityCount(t, f) != 1 {
		t.Fatal("activity-only ingress depends on LiveProcess lease")
	}
	f.Service.liveMu.Lock()
	n := len(f.Service.live)
	f.Service.liveMu.Unlock()
	if n != 0 {
		t.Fatal("display secretly acquired a LiveProcess")
	}
	p := &f.Service.activityPreview
	p.mu.Lock()
	for _, g := range p.groups {
		for k, row := range g.rows {
			row.at = time.Now().Add(-activityPreviewTTL)
			g.rows[k] = row
		}
	}
	p.mu.Unlock()
	if previewActivityCount(t, f) != 0 {
		t.Fatal("expired stream display survived")
	}
	if e := f.Send(previewFrames(t)[1], 2); e != nil {
		t.Fatal(e)
	}
	if previewActivityCount(t, f) != 1 {
		t.Fatal("new original frame missing")
	}
	if e := f.Service.Close(); e != nil {
		t.Fatal(e)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.timer != nil || len(p.groups) != 0 {
		t.Fatal("Client close retained preview content or timer")
	}
}
func TestActivityPreviewAccountAndTargetChange(t *testing.T) {
	for _, mode := range []string{"account", "target"} {
		t.Run(mode, func(t *testing.T) {
			f := NewExecutionActivityStreamFixture(t)
			if e := f.Send(previewFrames(t)[0], 1); e != nil {
				t.Fatal(e)
			}
			if previewActivityCount(t, f) != 1 {
				t.Fatal("positive ingress missing")
			}
			f.Service.mu.Lock()
			if mode == "account" {
				f.Service.state = f.Service.db.State("other-account")
			} else {
				copy := *f.target
				f.Service.targets[f.target.RuntimeID] = &copy
			}
			f.Service.mu.Unlock()
			if rows := f.Service.withActivityPreviews(context.Background(), f.target, "root", nil); len(rows) != 0 {
				t.Fatal("old authorization display survived")
			}
		})
	}
}
func TestActivityPreviewChunkAssemblyIsHashVerifiedAndNotDurable(t *testing.T) {
	for _, corrupt := range []bool{false, true} {
		t.Run(map[bool]string{false: "valid", true: "corrupt"}[corrupt], func(t *testing.T) {
			f := NewExecutionActivityStreamFixture(t)
			var frame map[string]any
			_ = json.Unmarshal(previewFrames(t)[0], &frame)
			frame["padding"] = string(make([]byte, 4000))
			raw, _ := json.Marshal(frame)
			event := f.event(raw, 1)
			sum := sha256.Sum256(event.Data)
			hash := hex.EncodeToString(sum[:])
			if corrupt {
				hash = string(make([]byte, 64))
			}
			const size = 12000
			count := (len(event.Data) + size - 1) / size
			if count < 2 {
				t.Fatal("fixture did not require chunks")
			}
			for i := 0; i < count; i++ {
				end := min(len(event.Data), (i+1)*size)
				chunk := Envelope{Type: outboxType + ".chunk", Machine: "machine", Root: "root", Source: "hub", OutboxID: "1", SHA256: hash, Index: i, Count: count, Encoding: "base64", Data: base64.StdEncoding.EncodeToString(event.Data[i*size : end])}
				part := event
				part.Data, _ = json.Marshal(chunk)
				part.Stream.Seq = uint64(i + 1)
				f.Service.forwardStream(context.Background(), f.client, part)
				if i < count-1 && previewActivityCount(t, f) != 0 {
					t.Fatal("partial chunk became public activity")
				}
			}
			want := 1
			if corrupt {
				want = 0
			}
			if previewActivityCount(t, f) != want {
				t.Fatal("chunk integrity boundary failed")
			}
			if f.StoredHubRows(t) != 0 {
				t.Fatal("chunked stream became durable")
			}
		})
	}
}

func TestActivityPreviewExpiryNotifiesOriginalService(t *testing.T) {
	f := NewExecutionActivityStreamFixture(t)
	if e := f.Send(previewFrames(t)[0], 1); e != nil {
		t.Fatal(e)
	}
	change := f.Service.Changed()
	p := &f.Service.activityPreview
	p.mu.Lock()
	for _, group := range p.groups {
		for id, row := range group.rows {
			row.at = time.Now().Add(-activityPreviewTTL + 10*time.Millisecond)
			group.rows[id] = row
		}
	}
	f.Service.scheduleActivityPreviewExpiryLocked(time.Now())
	p.mu.Unlock()
	select {
	case <-change:
	case <-time.After(time.Second):
		t.Fatal("expiry did not notify the original Service observer owner")
	}
	if previewActivityCount(t, f) != 0 {
		t.Fatal("expired display still visible after notification")
	}
	if f.StoredHubRows(t) != 0 {
		t.Fatal("expiry wrote a durable row")
	}
}

// A slow Context.Err simulates preemption between the original owner capture
// and its member-state read without adding any product hook.
type activityOwnerReadGate struct {
	context.Context
	calls   atomic.Int32
	entered chan struct{}
	release chan struct{}
}

func (g *activityOwnerReadGate) Err() error {
	if g.calls.Add(1) == 2 {
		close(g.entered)
		<-g.release
	}
	return nil
}
func TestActivityPreviewInFlightCannotRepopulateClosingOwner(t *testing.T) {
	f := NewExecutionActivityStreamFixture(t)
	gate := &activityOwnerReadGate{Context: context.Background(), entered: make(chan struct{}), release: make(chan struct{})}
	var release sync.Once
	defer release.Do(func() { close(gate.release) })
	p := &f.Service.activityPreview
	p.mu.Lock()
	serial := p.serial
	p.mu.Unlock()
	done := make(chan bool, 1)
	go func() { done <- f.Service.previewStream(gate, f.client, f.event(previewFrames(t)[0], 1)) }()
	select {
	case <-gate.entered:
	case <-time.After(2 * time.Second):
		t.Fatal("inflight fixture did not pass its original owner capture")
	}
	// The existing connection lock models a real in-progress startup. Close first
	// retires its owner/preview and then waits here before closing the Database.
	f.Service.connectMu.Lock()
	var unlock sync.Once
	defer unlock.Do(f.Service.connectMu.Unlock)
	closed := make(chan error, 1)
	go func() { closed <- f.Service.Close() }()
	deadline := time.Now().Add(2 * time.Second)
	retired := false
	for time.Now().Before(deadline) {
		f.Service.mu.Lock()
		closing := f.Service.closed
		f.Service.mu.Unlock()
		p.mu.Lock()
		cleared := p.serial > serial && len(p.groups) == 0 && p.timer == nil
		p.mu.Unlock()
		if closing && cleared {
			retired = true
			break
		}
		time.Sleep(time.Millisecond)
	}
	if !retired {
		t.Fatal("original Close did not retire its preview before the existing DB-close gate")
	}
	release.Do(func() { close(gate.release) })
	var admitted bool
	select {
	case admitted = <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("old in-flight stream did not return")
	}
	unlock.Do(f.Service.connectMu.Unlock)
	select {
	case e := <-closed:
		if e != nil {
			t.Fatal(e)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("original Close did not finish")
	}
	p.mu.Lock()
	retained := len(p.groups) > 0 || p.timer != nil
	p.mu.Unlock()
	f.Service.closeActivityPreviews()
	if admitted || retained {
		t.Fatal("inflight stream repopulated content/timer after the original owner was retired")
	}
}
