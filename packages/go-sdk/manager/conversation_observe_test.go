package manager

import (
	"context"
	"sync"
	"testing"
	"time"

	m "github.com/aliyun/wuying-sdk-go/model"
)

type summaryObserverService struct {
	*fakeService
	readMu sync.Mutex
	row    m.Conversation
	err    error
	reads  int
	ref    m.ConversationRef
	kind   string
}

func (s *summaryObserverService) RemoteRead(ctx context.Context, ref m.ConversationRef, kind string, _ map[string]any) (any, error) {
	s.readMu.Lock()
	defer s.readMu.Unlock()
	s.reads++
	s.ref, s.kind = ref, kind
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return s.row, s.err
}

func (s *summaryObserverService) change(name string, err error) {
	s.readMu.Lock()
	s.row.Name, s.err = name, err
	s.readMu.Unlock()
	s.mu.Lock()
	close(s.changed)
	s.changed = make(chan struct{})
	s.mu.Unlock()
}

func TestSubscribeConversationSummary(t *testing.T) {
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	s := &summaryObserverService{fakeService: fake(), row: m.Conversation{ConversationRef: r, Name: "server summary"}}
	// A different local replica must never replace the server summary.
	s.view.Conversations = []m.Conversation{{ConversationRef: r, Name: "stale replica"}}
	a := &ConversationManager{service: s}
	values := make(chan m.Snapshot[m.Conversation], 8)
	errors := make(chan error, 8)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sub, err := a.SubscribeConversation(ctx, r, m.SubscriptionListener[m.Conversation]{
		OnSnapshot: func(v m.Snapshot[m.Conversation]) { values <- v }, OnError: func(e error) { errors <- e },
	})
	if err != nil {
		t.Fatal(err)
	}
	defer sub.Unsubscribe()
	next := func(name string) {
		t.Helper()
		select {
		case v := <-values:
			if v.Data.Name != name || v.Data.ConversationRef != r || v.Projection.Generation != "install" {
				t.Fatal(v)
			}
		case err := <-errors:
			t.Fatal(err)
		case <-time.After(3 * time.Second):
			t.Fatal("summary was not delivered")
		}
	}
	next("server summary")
	s.change("updated", nil)
	next("updated")
	s.change("", m.NewBusinessError("FORBIDDEN", "not_started"))
	select {
	case err := <-errors:
		requireCode(t, err, "FORBIDDEN")
	case <-time.After(3 * time.Second):
		t.Fatal("read error was not delivered")
	}
	sub.Unsubscribe()
	sub.Unsubscribe()
	s.change("after unsubscribe", nil)
	select {
	case v := <-values:
		t.Fatalf("snapshot delivered after unsubscribe: %v", v)
	case <-time.After(50 * time.Millisecond):
	}
	s.readMu.Lock()
	defer s.readMu.Unlock()
	if s.ref != r || s.kind != "conversationSummary" || s.reads != 3 || s.calls != 0 {
		t.Fatalf("ref=%v kind=%s reads=%d writes=%d", s.ref, s.kind, s.reads, s.calls)
	}
}

func TestSubscribeConversationRejectsInvalidArguments(t *testing.T) {
	s := &summaryObserverService{fakeService: fake()}
	a := &ConversationManager{service: s}
	r := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "root"}
	o := m.SubscriptionListener[m.Conversation]{OnSnapshot: func(m.Snapshot[m.Conversation]) {}, OnError: func(error) {}}
	for _, invalidRef := range []m.ConversationRef{{}, {RuntimeRef: r.RuntimeRef}, {ConversationID: r.ConversationID}} {
		_, err := a.SubscribeConversation(context.Background(), invalidRef, o)
		requireCode(t, err, "INVALID_ARGUMENT")
	}
	_, err := a.SubscribeConversation(nil, r, o)
	requireCode(t, err, "INVALID_ARGUMENT")
	_, err = a.SubscribeConversation(context.Background(), r, m.SubscriptionListener[m.Conversation]{})
	requireCode(t, err, "INVALID_ARGUMENT")
	if s.reads != 0 {
		t.Fatal("invalid subscription performed a read")
	}
}
