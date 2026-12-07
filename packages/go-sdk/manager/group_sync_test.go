package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

type groupSyncFake struct {
	*fakeService
	ref     m.ConversationRef
	stopped bool
}

func (f *groupSyncFake) ListGroupSyncStates(_ context.Context, id string) ([]m.GroupSyncState, error) {
	return []m.GroupSyncState{{GroupID: "agv_a", ConversationID: "business", State: "deferred", ControllerUserID: id}}, nil
}
func (f *groupSyncFake) SyncConversation(_ context.Context, ref m.ConversationRef) (m.GroupSyncState, error) {
	f.ref = ref
	return m.GroupSyncState{GroupID: "agv_a", ConversationID: ref.ConversationID, State: "ready"}, nil
}

type stopGroupSync func()

func (f stopGroupSync) Unsubscribe() { f() }
func (f *groupSyncFake) SubscribeGroupSyncStates(_ context.Context, _ string, h func(m.GroupSyncState)) (m.Subscription, error) {
	h(m.GroupSyncState{GroupID: "agv_a", State: "deferred"})
	return stopGroupSync(func() { f.stopped = true }), nil
}

func TestConversationManagerPublicGroupSync(t *testing.T) {
	f := &groupSyncFake{fakeService: fake()}
	a := &ConversationManager{service: f}
	ctx := context.Background()
	runtime := m.RuntimeRef{RuntimeID: "runtime"}
	states, err := a.listGroupSyncStates(ctx, runtime)
	if err != nil || len(states.Items) != 1 || states.Items[0].State != "deferred" {
		t.Fatal(states, err)
	}
	ref := m.ConversationRef{RuntimeRef: runtime, ConversationID: "business"}
	state, err := a.syncConversation(ctx, ref)
	if err != nil || state.State != "ready" || f.ref != ref {
		t.Fatal(state, err)
	}
	count := 0
	sub, err := a.subscribeGroupSyncStates(ctx, runtime, func(m.GroupSyncState) { count++ })
	if err != nil || count != 1 {
		t.Fatal(count, err)
	}
	sub.Unsubscribe()
	if !f.stopped {
		t.Fatal("subscription not released")
	}
	if _, err = a.syncConversation(ctx, m.ConversationRef{}); err == nil {
		t.Fatal("empty scope accepted")
	}
}
