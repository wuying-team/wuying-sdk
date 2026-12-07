package business

import (
	"context"
	"encoding/json"
	"fmt"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	bolt "go.etcd.io/bbolt"
	"strings"
	"testing"
	"time"
)

func archiveRows(t *testing.T, s *Service, target *Target, rows ...ArchivedRow) {
	t.Helper()
	if err := s.Scope(target).update(context.Background(), func(b *bolt.Bucket) error {
		for _, r := range rows {
			if err := put(b, rowKey(r.Row), r); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// 根会话范围必须保留子会话、Hub-only 数据和删除行；无关会话不能进入投影。
func TestConversationRowsKeepCompleteRootAndOneReadTransaction(t *testing.T) {
	s, target := fixture(t)
	ctx := context.Background()
	var all []ArchivedRow
	for i := 1; i <= 64; i++ {
		r := row(fmt.Sprint(i), "turn", map[string]any{"op": "upsert", "conversation_id": "child", "turn_id": fmt.Sprint("turn-", i), "root_conversation_id": "root"})
		all = append(all, ArchivedRow{Row: r, Group: "g"})
	}
	child := row("65", "conversation", map[string]any{"op": "upsert", "conversation_id": "child", "conversation_role": "child", "root_conversation_id": "root"})
	tombstone := row("66", "conversation_message", map[string]any{"op": "delete", "conversation_id": "root", "id": "deleted", "turn_id": "turn-1"})
	hub := Row{ID: json.Number("67"), Source: "hub", DataType: "hub_frame", EntityKey: "hub-only", RootConversationID: "root", Payload: `{"visibility":"public","conversation_id":"child","presentation_conversation_id":"root","run_id":"run-only","message_id":"hub-only","sequence":"1","frame_type":"TEXT_MESSAGE_CONTENT","body":{"delta":"hello"}}`}
	// 该行的业务 payload 故意损坏；根会话读取不应解析它。
	other := Row{ID: json.Number("68"), Source: "store", DataType: "conversation", EntityKey: "other", RootConversationID: "other", Payload: "broken"}
	all = append(all, ArchivedRow{Row: child, Group: "g"}, ArchivedRow{Row: tombstone, Group: "g"}, ArchivedRow{Row: hub, Group: "g"}, ArchivedRow{Row: other, Group: "other-group"})
	archiveRows(t, s, target, all...)
	before := s.db.db.Stats().TxN
	got, err := s.rowsForConversation(ctx, target, "root")
	if err != nil || len(got) != 67 {
		t.Fatalf("root rows=%d err=%v", len(got), err)
	}
	if transactions := s.db.db.Stats().TxN - before; transactions != 1 {
		t.Fatalf("read transactions=%d, want 1 for 67 same-group rows", transactions)
	}
	view, err := Project("runtime", got)
	if err != nil {
		t.Fatal(err)
	}
	for _, message := range view.Messages {
		if message.MessageID == "deleted" {
			t.Fatal("tombstone resurrected")
		}
	}
	childRows, err := s.rowsForConversation(ctx, target, "child")
	if err != nil || len(childRows) != len(got) {
		t.Fatalf("child omitted root/span rows: %d %v", len(childRows), err)
	}
}

func TestConversationRowsRecheckMembershipAccountAndInstallation(t *testing.T) {
	s, target := fixture(t)
	ctx := context.Background()
	r := conversationRow("1", "allowed")
	forged := conversationRow("2", "wrong-root")
	forged.RootConversationID = "other"
	forged.EntityKey = "forged"
	archiveRows(t, s, target, ArchivedRow{Row: r, Group: "g"}, ArchivedRow{Row: forged, Group: "g"})
	got, err := s.rows(ctx, target)
	if err != nil || len(got) != 1 || got[0].Row.RootConversationID != "root" {
		t.Fatalf("group-root isolation: %v %v", got, err)
	}
	if err = s.state.SaveGroupState(ctx, sdk.GroupState{GroupID: "g", ConversationID: "root", Visible: false, Status: "ready"}); err != nil {
		t.Fatal(err)
	}
	got, err = s.rowsForConversation(ctx, target, "root")
	if err != nil || len(got) != 0 {
		t.Fatalf("revoked rows exposed: %v %v", got, err)
	}
	if err = s.state.SaveGroupState(ctx, sdk.GroupState{GroupID: "g", ConversationID: "root", Visible: true, Status: "ready"}); err != nil {
		t.Fatal(err)
	}
	replaced := *target
	replaced.Installation = "new-install"
	got, err = s.rowsForConversation(ctx, &replaced, "root")
	if err != nil || len(got) != 0 {
		t.Fatalf("old install rows exposed: %v %v", got, err)
	}
	s.mu.Lock()
	s.state = s.db.State("other-account")
	s.mu.Unlock()
	if err = s.state.SaveGroupState(ctx, sdk.GroupState{GroupID: "g", ConversationID: "root", Visible: true, Status: "ready"}); err != nil {
		t.Fatal(err)
	}
	got, err = s.rowsForConversation(ctx, target, "root")
	if err != nil || len(got) != 0 {
		t.Fatalf("other-account rows exposed: %v %v", got, err)
	}
}

func pendingReceive(t *testing.T, s *Service, target *Target) (context.CancelFunc, <-chan error) {
	t.Helper()
	s.mu.Lock()
	delete(s.targets, target.RuntimeID)
	s.directory[target.RuntimeID] = target
	s.directoryAt = time.Now()
	s.mu.Unlock()
	raw, _ := json.Marshal(Envelope{Type: outboxType, Machine: target.Machine, Root: "root", Row: conversationRow("1", "recovered")})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	done := make(chan error, 1)
	go func() {
		done <- s.receive(ctx, sdk.DurableMessage{GroupID: "g", SenderUserID: target.Machine, Data: raw})
	}()
	// 回调应停在事件等待上，不能向低层返回 SYNC_NOT_READY 触发 Inbox 退避重读。
	select {
	case err := <-done:
		t.Fatalf("receive did not wait: %v", err)
	case <-time.After(25 * time.Millisecond):
	}
	seq, err := s.state.LoadAppliedSeq(context.Background(), "g")
	if err != nil || seq != 0 {
		t.Fatalf("waiting advanced applied seq: %d %v", seq, err)
	}
	return cancel, done
}

func TestReceiveWaitsForExplicitTargetAndRecovers(t *testing.T) {
	s, target := fixture(t)
	cancel, done := pendingReceive(t, s, target)
	defer cancel()
	s.mu.Lock()
	s.targets[target.RuntimeID] = target
	s.mu.Unlock()
	s.signal()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("target ready did not wake receiver")
	}
	got, err := s.rows(context.Background(), target)
	if err != nil || len(got) != 1 || !strings.Contains(got[0].Row.Payload, "recovered") {
		t.Fatalf("offline recovery lost message: %v %v", got, err)
	}
}

func TestReceiveWaitingStopsOnCancellationCloseAndIdentityChange(t *testing.T) {
	for _, kind := range []string{"cancel", "close", "account", "tenant", "revoked"} {
		t.Run(kind, func(t *testing.T) {
			s, target := fixture(t)
			cancel, done := pendingReceive(t, s, target)
			defer cancel()
			switch kind {
			case "cancel":
				cancel()
			case "close":
				if err := s.Close(); err != nil {
					t.Fatal(err)
				}
			case "account":
				s.mu.Lock()
				s.state = s.db.State("other-account")
				s.mu.Unlock()
				s.signal()
			case "tenant":
				s.mu.Lock()
				replacement := *target
				replacement.Tenant = "different-tenant"
				s.directory[target.RuntimeID] = &replacement
				s.targets[target.RuntimeID] = &replacement
				s.mu.Unlock()
				s.signal()
			case "revoked":
				s.mu.Lock()
				s.directory = map[string]*Target{}
				s.mu.Unlock()
				s.signal()
			}
			select {
			case err := <-done:
				if err == nil {
					t.Fatal("waiting receiver accepted after cancellation/revocation")
				}
			case <-time.After(time.Second):
				t.Fatal("waiting receive leaked")
			}
		})
	}
}

// 每个独立读都观察新提交，返回对象的修改不能污染下一次查询。
func TestConversationViewScopeFreshnessAndResultOwnership(t *testing.T) {
	s, target := fixture(t)
	s.directory[target.RuntimeID] = target
	s.directoryAt = time.Now()
	ctx := context.Background()
	first := conversationRow("1", "first")
	second := row("2", "conversation", map[string]any{"op": "upsert", "conversation_id": "other", "conversation_role": "primary", "name": "second"})
	second.RootConversationID = "other"
	if err := s.state.SaveGroupState(ctx, sdk.GroupState{GroupID: "other-group", ConversationID: "other", Visible: true, Status: "ready"}); err != nil {
		t.Fatal(err)
	}
	archiveRows(t, s, target, ArchivedRow{Row: first, Group: "g"}, ArchivedRow{Row: second, Group: "other-group"})
	all, err := s.View(ctx, "runtime")
	if err != nil || len(all.Conversations) != 2 {
		t.Fatalf("runtime scope: %v %v", all.Conversations, err)
	}
	scoped, err := s.ConversationView(ctx, "runtime", "root")
	if err != nil || len(scoped.Conversations) != 1 || scoped.Conversations[0].ConversationID != "root" {
		t.Fatalf("conversation scope: %v %v", scoped.Conversations, err)
	}
	scoped.Conversations[0].Name = "caller mutation"
	scoped.Configs["root"] = all.Configs["other"]
	archiveRows(t, s, target, ArchivedRow{Row: conversationRow("3", "committed"), Group: "g"})
	next, err := s.ConversationView(ctx, "runtime", "root")
	if err != nil || len(next.Conversations) != 1 || next.Conversations[0].Name != "committed" || next.Projection.ViewVersion == scoped.Projection.ViewVersion {
		t.Fatalf("stale or shared result: %v %v", next.Conversations, err)
	}
}
