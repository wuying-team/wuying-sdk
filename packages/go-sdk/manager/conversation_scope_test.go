package manager

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

// 从业务投影到 Manager 详情分页验证同 ID 的存活消息不会跨会话串项。
func TestGetMessageDetailKeepsConversationIdentity(t *testing.T) {
	rows := []business.ArchivedRow{}
	add := func(typ, conversation string, p map[string]any) {
		raw, _ := json.Marshal(p)
		rows = append(rows, business.ArchivedRow{Row: business.Row{ID: json.Number(fmt.Sprint(len(rows) + 1)), Source: "store", DataType: typ, EntityKey: fmt.Sprint(len(rows)), RootConversationID: conversation, Payload: string(raw)}})
	}
	for _, conversation := range []string{"a", "b"} {
		add("conversation_message", conversation, map[string]any{"op": "upsert", "conversation_id": conversation, "id": "same-message", "member_id": "__user__", "turn_id": "same-turn", "source_conversation_id": conversation, "start_item_id": "same-item", "end_item_id": "same-item", "message_sequence": "1"})
		add("turn_item", conversation, map[string]any{"op": "upsert", "conversation_id": conversation, "turn_id": "same-turn", "msg_id": "same-item", "position": "1", "kind": "assistant_message", "data_json": fmt.Sprintf(`{"text":%q}`, conversation)})
	}
	view, err := business.Project("runtime", rows)
	if err != nil {
		t.Fatal(err)
	}
	service := fake()
	service.view = view
	manager := &ConversationManager{service: service}
	for _, conversation := range []string{"a", "b"} {
		detail, err := manager.GetMessageDetail(context.Background(), m.MessageDetailQuery{ConversationRef: m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: conversation}, MessageID: "same-message"})
		if err != nil || detail.Data == nil || len(detail.Data.Items) != 1 || len(detail.Data.Items[0].Blocks) != 1 || detail.Data.Items[0].Blocks[0].Text != conversation {
			t.Fatalf("%s details=%+v err=%v", conversation, detail.Data, err)
		}
	}
}
