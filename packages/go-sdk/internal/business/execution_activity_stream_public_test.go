package business_test

import (
	"context"
	"encoding/json"
	business "github.com/aliyun/wuying-sdk-go/internal/business"
	"github.com/aliyun/wuying-sdk-go/manager"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"testing"
	"time"
)

func TestPublicExecutionActivityActualStreamIngress(t *testing.T) {
	f := business.NewExecutionActivityStreamFixture(t)
	a := manager.NewConversationManager(f.Service)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ref := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	live := make(chan m.LiveProcessSnapshot, 16)
	activity := make(chan []m.ExecutionActivity, 16)
	errors := make(chan error, 16)
	l, err := a.SubscribeLiveProcess(ctx, ref, m.SubscriptionListener[m.LiveProcessSnapshot]{OnSnapshot: func(v m.Snapshot[m.LiveProcessSnapshot]) {
		select {
		case live <- v.Data:
		default:
		}
	}, OnError: func(e error) { errors <- e }})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Unsubscribe()
	s, err := a.SubscribeExecutionActivity(ctx, ref, m.SubscriptionListener[[]m.ExecutionActivity]{OnSnapshot: func(v m.Snapshot[[]m.ExecutionActivity]) {
		select {
		case activity <- v.Data:
		default:
		}
	}, OnError: func(e error) { errors <- e }})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Unsubscribe()
	for _, ready := range []func(){func() {
		select {
		case <-live:
		case e := <-errors:
			t.Fatal(e)
		case <-time.After(time.Second):
			t.Fatal("live baseline missing")
		}
	}, func() {
		select {
		case rows := <-activity:
			if len(rows) != 0 {
				t.Fatal("activity cold baseline not empty")
			}
		case e := <-errors:
			t.Fatal(e)
		case <-time.After(time.Second):
			t.Fatal("activity baseline missing")
		}
	}} {
		ready()
	}
	raw, err := os.ReadFile("../../../../testdata/live-process/gateway-tool-activity-running.json")
	if err != nil {
		t.Fatal(err)
	}
	var frames []json.RawMessage
	if err = json.Unmarshal(raw, &frames); err != nil {
		t.Fatal(err)
	}
	if err = f.Send(frames[0], 1); err != nil {
		t.Fatal(err)
	}
	running := false
	deadline := time.After(time.Second)
	for !running {
		select {
		case v := <-live:
			for _, item := range v.Items {
				if item.Kind == "tool" && item.State == "running" && item.ToolCallID == "functions.exec_command:0" && item.LiveProgress != nil {
					running = true
				}
			}
		case e := <-errors:
			t.Fatal(e)
		case <-deadline:
			t.Fatal("actual production stream failed LiveProcess Running watermark")
		}
	}
	if f.StoredHubRows(t) != 0 {
		t.Fatal("stream was persisted")
	}
	deadline = time.After(500 * time.Millisecond)
	for {
		select {
		case rows := <-activity:
			for _, item := range rows {
				if item.Kind == "tool" && item.State == "running" && item.ToolCallID == "functions.exec_command:0" {
					page, e := a.ListExecutionActivity(ctx, ref)
					if e != nil {
						t.Fatal(e)
					}
					if len(page.Items) != 1 || page.Items[0].ActivityID != item.ActivityID {
						t.Fatal("public list/sub identity mismatch")
					}
					return
				}
			}
		case e := <-errors:
			t.Fatal(e)
		case <-deadline:
			t.Fatal("public Activity missing original stream Tool; LiveProcess Running verified; durable Hub rows=0")
		}
	}
}

func TestPublicActivitySubscribersShareOriginalStreamAndRelease(t *testing.T) {
	f := business.NewExecutionActivityStreamFixture(t)
	manager := manager.NewConversationManager(f.Service)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ref := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	a, b := make(chan []m.ExecutionActivity, 16), make(chan []m.ExecutionActivity, 16)
	errors := make(chan error, 16)
	listener := func(out chan []m.ExecutionActivity) m.SubscriptionListener[[]m.ExecutionActivity] {
		return m.SubscriptionListener[[]m.ExecutionActivity]{OnSnapshot: func(v m.Snapshot[[]m.ExecutionActivity]) { out <- v.Data }, OnError: func(e error) { errors <- e }}
	}
	sa, e := manager.SubscribeExecutionActivity(ctx, ref, listener(a))
	if e != nil {
		t.Fatal(e)
	}
	defer sa.Unsubscribe()
	sb, e := manager.SubscribeExecutionActivity(ctx, ref, listener(b))
	if e != nil {
		t.Fatal(e)
	}
	defer sb.Unsubscribe()
	next := func(out chan []m.ExecutionActivity, state string) m.ExecutionActivity {
		deadline := time.After(time.Second)
		for {
			select {
			case rows := <-out:
				if state == "baseline" {
					if len(rows) != 0 {
						t.Fatal("cold activity baseline was not empty")
					}
					return m.ExecutionActivity{}
				}
				if len(rows) == 1 && rows[0].Kind == "tool" && rows[0].State == state {
					return rows[0]
				}
			case e := <-errors:
				t.Fatal(e)
			case <-deadline:
				t.Fatal("public activity observer did not see expected original state")
			}
		}
	}
	next(a, "baseline")
	next(b, "baseline")
	raw, e := os.ReadFile("../../../../testdata/live-process/gateway-tool-activity-running.json")
	if e != nil {
		t.Fatal(e)
	}
	var frames []json.RawMessage
	if e = json.Unmarshal(raw, &frames); e != nil {
		t.Fatal(e)
	}
	if e = f.Send(frames[0], 1); e != nil {
		t.Fatal(e)
	}
	firstA, firstB := next(a, "running"), next(b, "running")
	if firstA.ActivityID != firstB.ActivityID || firstA.ToolCallID != "functions.exec_command:0" || firstA.TurnID != "run" {
		t.Fatal("A/B original activity identity mismatch")
	}
	sa.Unsubscribe()
	if e = f.Send(frames[1], 2); e != nil {
		t.Fatal(e)
	}
	last := next(b, "completed")
	if firstB.ActivityID != last.ActivityID {
		t.Fatal("B terminal update replaced activity identity")
	}
	page, e := manager.ListExecutionActivity(ctx, ref)
	if e != nil || len(page.Items) != 1 || page.Items[0].State != "completed" || page.Items[0].ActivityID != last.ActivityID {
		t.Fatal("public list did not share B updated activity")
	}
	select {
	case <-a:
		t.Fatal("unsubscribed A received the later controlled frame")
	default:
	}
	if f.StoredHubRows(t) != 0 {
		t.Fatal("activity-only original stream was persisted")
	}
}
