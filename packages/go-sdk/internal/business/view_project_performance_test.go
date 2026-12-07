package business

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"testing"
)

func projectTestRow(id, typ, root string, p map[string]any) ArchivedRow {
	if p["op"] == nil {
		p["op"] = "upsert"
	}
	raw, _ := json.Marshal(p)
	return ArchivedRow{Row: Row{
		ID:                 json.Number(id),
		Source:             "store",
		DataType:           typ,
		EntityKey:          str(p["id"], str(p["turn_id"], str(p["msg_id"], text(p["conversation_id"])))),
		Payload:            string(raw),
		RootConversationID: root,
	}}
}

func TestProjectKeepsConversationScopedItems(t *testing.T) {
	item := func(id, conversation, turn, msg, position, kind string, extra map[string]any) ArchivedRow {
		p := map[string]any{
			"conversation_id": conversation,
			"turn_id":         turn,
			"msg_id":          msg,
			"position":        position,
			"kind":            kind,
			"status":          "completed",
			"data_json":       `{"text":"` + id + `"}`,
		}
		for k, v := range extra {
			p[k] = v
		}
		return projectTestRow(id, "turn_item", conversation, p)
	}
	rows := []ArchivedRow{
		projectTestRow("1", "conversation", "rootA", map[string]any{"op": "upsert", "conversation_id": "rootA", "conversation_role": "primary", "name": "A"}),
		projectTestRow("2", "conversation", "rootB", map[string]any{"op": "upsert", "conversation_id": "rootB", "conversation_role": "primary", "name": "B"}),
		projectTestRow("3", "turn", "rootA", map[string]any{"op": "upsert", "conversation_id": "rootA", "turn_id": "turn-shared", "status": "completed"}),
		projectTestRow("4", "turn", "rootB", map[string]any{"op": "upsert", "conversation_id": "rootB", "turn_id": "turn-shared", "status": "completed"}),
		projectTestRow("5", "conversation_message", "rootA", map[string]any{"conversation_id": "rootA", "id": "dup", "member_id": "__user__", "turn_id": "turn-shared", "source_conversation_id": "childA", "start_item_id": "a1", "end_item_id": "a3", "message_sequence": "1", "created_at": "10", "execution_status": "completed", "summary_output_json": `{"text":"A"}`}),
		// 同 ID 的已删除消息排在 A 之后：旧实现会误用它作为 A 的 bubble，把 childB 的 item 串进来。
		projectTestRow("6", "conversation_message", "rootB", map[string]any{"conversation_id": "rootB", "id": "dup", "member_id": "__user__", "turn_id": "turn-shared", "source_conversation_id": "childB", "start_item_id": "leak", "end_item_id": "leak", "message_sequence": "2", "created_at": "11", "deleted_at": "9", "summary_output_json": `{"text":"deleted"}`}),
		projectTestRow("7", "conversation_message", "rootB", map[string]any{"conversation_id": "rootB", "id": "msgB", "member_id": "__user__", "turn_id": "turn-shared", "source_conversation_id": "childB", "start_item_id": "b1", "end_item_id": "b2", "message_sequence": "3", "created_at": "12", "execution_status": "completed", "summary_output_json": `{"text":"B"}`}),
		item("a1", "childA", "turn-shared", "a1", "10", "assistant_message", nil),
		item("a2", "childA", "turn-shared", "a2", "20", "tool_call", nil),
		item("a3", "childA", "turn-shared", "a3", "30", "assistant_message", map[string]any{"deleted_at": "5"}),
		item("a4", "childA", "turn-shared", "a4", "40", "assistant_message", map[string]any{"op": "delete"}),
		item("a5", "childA", "turn-shared", "a5", "25", "assistant_message", nil),
		item("a6", "childA", "turn-shared", "a6", "15", "assistant_message", nil),
		item("a7", "childA", "turn-shared", "a7", "500", "assistant_message", nil),
		item("leak", "childB", "turn-shared", "leak", "50", "assistant_message", nil),
		item("b1", "childB", "turn-shared", "b1", "100", "assistant_message", nil),
		item("b2", "childB", "turn-shared", "b2", "200", "assistant_message", nil),
		item("b3", "childB", "turn-shared", "b3", "150", "assistant_message", map[string]any{"deleted_at": "9"}),
	}
	v, err := Project("runtime", rows)
	if err != nil {
		t.Fatal(err)
	}
	if len(v.Messages) != 2 {
		t.Fatalf("messages=%d, want 2", len(v.Messages))
	}
	assertItems := func(messageID string, wantIDs, wantPositions []string) {
		t.Helper()
		gotIDs, gotPositions := []string{}, []string{}
		for _, x := range v.Items[messageID] {
			gotIDs = append(gotIDs, x.ItemID)
			gotPositions = append(gotPositions, x.Position)
		}
		if !reflect.DeepEqual(gotIDs, wantIDs) || !reflect.DeepEqual(gotPositions, wantPositions) {
			t.Fatalf("%s items=%v positions=%v, want %v %v", messageID, gotIDs, gotPositions, wantIDs, wantPositions)
		}
	}
	// span 内的候选保持原始行顺序，并过滤 kind/deleted_at/op delete/span 外条目。
	assertItems("dup", []string{"a1", "a5", "a6"}, []string{"10", "25", "15"})
	assertItems("msgB", []string{"b1", "b2"}, []string{"100", "200"})
	// 同 ID 的另一会话删除行不能生成额外详情或泄漏其 span。
	if len(v.Presentations) != 2 {
		t.Fatalf("presentations=%d, want 2 scoped messages", len(v.Presentations))
	}
	for _, presentation := range v.Presentations {
		if presentation.Message.ConversationID == "rootA" {
			for _, item := range presentation.Process.Items {
				if item.ItemID == "leak" {
					t.Fatal("cross-conversation presentation leaked")
				}
			}
		}
	}
	turns := map[string][]string{}
	for _, turn := range v.Turns {
		turns[turn.ConversationID] = turn.MessageIDs
	}
	if !reflect.DeepEqual(turns["rootA"], []string{"dup"}) || !reflect.DeepEqual(turns["rootB"], []string{"msgB"}) {
		t.Fatalf("turn message ids=%v, want rootA=[dup] rootB=[msgB]", turns)
	}
	for _, message := range v.Messages {
		for _, x := range v.Items[message.MessageID] {
			if x.ItemID == "leak" {
				t.Fatalf("%s leaked childB item", message.ConversationID)
			}
		}
	}
}

func projectHistoryRows(messages, itemsPer int) []ArchivedRow {
	rows := []ArchivedRow{
		projectTestRow("1", "conversation", "root", map[string]any{"op": "upsert", "conversation_id": "root", "conversation_role": "primary", "name": "history"}),
	}
	next := 2
	for i := 0; i < messages; i++ {
		turn := fmt.Sprintf("turn-%d", i)
		rows = append(rows, projectTestRow(strconv.Itoa(next), "turn", "root", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": turn, "status": "completed"}))
		next++
		rows = append(rows, projectTestRow(strconv.Itoa(next), "conversation_message", "root", map[string]any{
			"conversation_id":        "root",
			"id":                     fmt.Sprintf("msg-%d", i),
			"member_id":              "__user__",
			"turn_id":                turn,
			"source_conversation_id": "root",
			"start_item_id":          fmt.Sprintf("item-%d-0", i),
			"end_item_id":            fmt.Sprintf("item-%d-%d", i, itemsPer-1),
			"message_sequence":       strconv.Itoa(i + 1),
			"created_at":             strconv.Itoa(i + 100),
			"execution_status":       "completed",
			"summary_output_json":    `{"text":"history"}`,
		}))
		next++
		for j := 0; j < itemsPer; j++ {
			id := fmt.Sprintf("item-%d-%d", i, j)
			rows = append(rows, projectTestRow(strconv.Itoa(next), "turn_item", "root", map[string]any{
				"conversation_id": "root",
				"turn_id":         turn,
				"msg_id":          id,
				"position":        strconv.Itoa(j + 1),
				"kind":            "assistant_message",
				"status":          "completed",
				"data_json":       `{"text":"` + id + `"}`,
			}))
			next++
		}
	}
	return rows
}

func BenchmarkProjectHistory(b *testing.B) {
	for _, size := range []int{100, 1000} {
		b.Run(fmt.Sprintf("%d-messages", size), func(b *testing.B) {
			rows := projectHistoryRows(size, 8)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if _, err := Project("runtime", rows); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

func TestProjectLiveDuplicateMessageIDsKeepOwnDetails(t *testing.T) {
	rows := []ArchivedRow{}
	for i, conversation := range []string{"a", "b"} {
		rows = append(rows, projectTestRow(fmt.Sprint(i*3+1), "conversation_message", conversation, map[string]any{"op": "upsert", "conversation_id": conversation, "id": "same-message", "member_id": "__user__", "turn_id": "same-turn", "source_conversation_id": conversation, "start_item_id": "same-item", "end_item_id": "same-item", "message_sequence": "1"}))
		rows = append(rows, projectTestRow(fmt.Sprint(i*3+2), "turn_item", conversation, map[string]any{"op": "upsert", "conversation_id": conversation, "turn_id": "same-turn", "msg_id": "same-item", "position": "1", "kind": "assistant_message", "data_json": fmt.Sprintf(`{"text":%q}`, conversation)}))
	}
	v, err := Project("runtime", rows)
	if err != nil || len(v.Messages) != 2 {
		t.Fatalf("messages=%v %v", v.Messages, err)
	}
	for _, conversation := range []string{"a", "b"} {
		items := v.MessageItems(conversation, "same-message")
		if len(items) != 1 || len(items[0].Blocks) != 1 || items[0].Blocks[0].Text != conversation {
			t.Fatalf("%s details crossed conversation: %+v", conversation, items)
		}
	}
}
