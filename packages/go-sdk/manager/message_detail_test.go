package manager

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"testing"

	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func TestMessageDetailCoverageIndependentOfPagination(t *testing.T) {
	ref := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "conversation"}
	for _, tc := range []struct {
		name, coverage, domain string
		complete               bool
	}{
		{name: "partial", coverage: "partial"},
		{name: "legacy-complete", coverage: "complete", complete: true},
		{name: "scoped-complete", coverage: "complete", domain: "conversation"},
	} {
		for _, count := range []int{0, 1, 3} {
			t.Run(fmt.Sprintf("%s/%d-items", tc.name, count), func(t *testing.T) {
				s := fake()
				s.view.Projection.Coverage = tc.coverage
				s.view.Projection.ReadinessDomain = tc.domain
				s.view.Messages = []m.Message{{ConversationRef: ref, MessageID: "message", State: "completed"}}
				wantIDs := []string{}
				for i := 1; i <= count; i++ {
					id := fmt.Sprint(i)
					wantIDs = append(wantIDs, id)
					s.view.Items["message"] = append(s.view.Items["message"], m.Item{ItemID: id, MessageID: "message", Position: id})
				}
				manager := &ConversationManager{service: s}
				gotIDs := []string{}
				cursor := ""
				for page := 0; ; page++ {
					if page > count {
						t.Fatal("item cursor did not terminate")
					}
					detail, err := manager.GetMessageDetail(context.Background(), m.MessageDetailQuery{ConversationRef: ref, MessageID: "message", ItemCursor: cursor, Limit: 1})
					if err != nil || detail.Data == nil {
						t.Fatalf("detail=%+v err=%v", detail.Data, err)
					}
					if detail.Data.Complete != tc.complete {
						t.Fatalf("page %d complete=%t, want %t (next cursor=%v)", page, detail.Data.Complete, tc.complete, detail.Data.NextItemCursor)
					}
					for _, item := range detail.Data.Items {
						gotIDs = append(gotIDs, item.ItemID)
					}
					more := len(gotIDs) < count
					if (detail.Data.NextItemCursor != nil) != more {
						t.Fatalf("page %d next cursor=%v, remaining=%t", page, detail.Data.NextItemCursor, more)
					}
					if detail.Data.NextItemCursor == nil {
						break
					}
					cursor = *detail.Data.NextItemCursor
				}
				if !reflect.DeepEqual(gotIDs, wantIDs) {
					t.Fatalf("paged items=%v, want %v", gotIDs, wantIDs)
				}
			})
		}
	}
}

func TestMessageDetailReadyGroupDoesNotProveRetainedSpanCoverage(t *testing.T) {
	ref := m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "conversation"}
	rows := []business.ArchivedRow{}
	add := func(kind string, data map[string]any) {
		data["op"] = "upsert"
		raw, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		id := fmt.Sprint(len(rows) + 1)
		rows = append(rows, business.ArchivedRow{Row: business.Row{ID: json.Number(id), Source: "store", DataType: kind, EntityKey: id, RootConversationID: ref.ConversationID, Payload: string(raw)}})
	}
	add("conversation_message", map[string]any{"conversation_id": ref.ConversationID, "id": "message", "turn_id": "turn", "member_id": "agent", "source_conversation_id": ref.ConversationID, "start_item_id": "first", "end_item_id": "last", "execution_status": "completed"})
	// The retained span has both anchors but lacks its middle item. The available page fits the limit.
	for i, id := range []string{"first", "last"} {
		add("turn_item", map[string]any{"conversation_id": ref.ConversationID, "turn_id": "turn", "msg_id": id, "position": fmt.Sprint(i*2 + 1), "kind": "assistant_message", "status": "completed", "data_json": map[string]any{"text": id}})
	}
	view, err := business.Project(ref.RuntimeID, rows)
	if err != nil {
		t.Fatal(err)
	}
	view.Projection = business.ScopedProjection(m.Projection{Generation: "installation", ViewVersion: "1"}, "conversation", business.ReadinessFacts{
		Control: true, MessageLink: "ready", Binding: &business.ReadinessBinding{GroupID: "group", MembershipGeneration: 1},
		Groups: []m.GroupSyncState{{GroupID: "group", MembershipGeneration: 1, State: "ready", TargetSeq: "3", ReceivedSeq: "3", AppliedSeq: "3"}},
	})
	s := fake()
	s.view = view
	detail, err := (&ConversationManager{service: s}).GetMessageDetail(context.Background(), m.MessageDetailQuery{ConversationRef: ref, MessageID: "message", Limit: 50})
	if err != nil || detail.Data == nil {
		t.Fatalf("detail=%+v err=%v", detail.Data, err)
	}
	if detail.Projection.Phase != "ready" || detail.Projection.Coverage != "complete" {
		t.Fatalf("group did not catch up: %+v", detail.Projection)
	}
	if len(detail.Data.Items) != 2 || detail.Data.NextItemCursor != nil || detail.Data.Complete {
		t.Fatalf("retained span was treated as complete: %+v", detail.Data)
	}
}
