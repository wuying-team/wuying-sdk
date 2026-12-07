package business

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"strconv"
	"testing"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

func fixture(t *testing.T) (*Service, *Target) {
	t.Helper()
	s := NewService(nil, testDB(t), slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.state = s.db.State("alice")
	target := &Target{RuntimeID: "runtime", Machine: "machine", Tenant: "tenant", Installation: "install", Session: "session"}
	s.targets[target.RuntimeID] = target
	t.Cleanup(s.cancel)
	if e := s.state.SaveGroupState(context.Background(), sdk.GroupState{GroupID: "g", ConversationID: "root", Visible: true, Status: "ready"}); e != nil {
		t.Fatal(e)
	}
	return s, target
}
func row(id, typ string, p map[string]any) Row {
	raw, _ := json.Marshal(p)
	return Row{ID: json.Number(id), Source: "store", DataType: typ, EntityKey: str(p["id"], str(p["turn_id"], str(p["member_id"], str(p["permission_id"], text(p["conversation_id"]))))), Payload: string(raw), RootConversationID: "root"}
}
func conversationRow(id, name string) Row {
	return row(id, "conversation", map[string]any{"op": "upsert", "conversation_id": "root", "conversation_role": "primary", "name": name})
}
func TestReplicaCommitsBeforeAckAndRejectsSpoof(t *testing.T) {
	s, target := fixture(t)
	ctx := context.Background()
	env := Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("1", "first")}
	raw, _ := json.Marshal(env)
	msg := sdk.DurableMessage{GroupID: "g", SenderUserID: "intruder", Data: raw}
	if e := s.receive(ctx, msg); e == nil {
		t.Fatal("spoof accepted")
	}
	msg.SenderUserID = "machine"
	if e := s.receive(ctx, msg); e != nil {
		t.Fatal(e)
	}
	rows, e := s.rows(ctx, target)
	if e != nil || len(rows) != 1 {
		t.Fatalf("rows=%v error=%v", rows, e)
	}
	if e = s.receive(ctx, msg); e != nil {
		t.Fatal("replay", e)
	}
	env.Row = conversationRow("2", "second")
	raw, _ = json.Marshal(env)
	msg.Data = raw
	if e = s.receive(ctx, msg); e != nil {
		t.Fatal(e)
	}
	env.Row = conversationRow("1", "old")
	raw, _ = json.Marshal(env)
	msg.Data = raw
	if e = s.receive(ctx, msg); e != nil {
		t.Fatal(e)
	}
	rows, _ = s.rows(ctx, target)
	v, e := Project("runtime", rows)
	if e != nil || len(v.Conversations) != 1 || v.Conversations[0].Name != "second" {
		t.Fatalf("stale overwrite: %+v %v", v, e)
	}
	if e = s.state.CleanupGroup(ctx, "g"); e != nil {
		t.Fatal(e)
	}
	rows, _ = s.rows(ctx, target)
	if len(rows) != 0 {
		t.Fatal("removed membership still visible")
	}
}
func TestBatchRollbackAndChunkRestart(t *testing.T) {
	s, target := fixture(t)
	ctx := context.Background()
	bad := conversationRow("2", "bad")
	bad.RootConversationID = "other"
	e := s.apply(ctx, target, "g", Envelope{Type: outboxType + ".batch", Machine: "machine", Root: "root", Rows: []Row{conversationRow("1", "first"), bad}}, nil)
	if e == nil {
		t.Fatal("cross-root batch accepted")
	}
	rows, _ := s.rows(ctx, target)
	if len(rows) != 0 {
		t.Fatal("partial batch committed")
	}
	env := Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: conversationRow("3", "chunked")}
	body, _ := json.Marshal(env)
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	half := len(body) / 2
	for index, part := range [][]byte{body[:half], body[half:]} {
		chunk := Envelope{Type: outboxType + ".chunk", Machine: "machine", Root: "root", Source: "store", OutboxID: "3", SHA256: hash, Index: index, Count: 2, Encoding: "base64", Data: base64.StdEncoding.EncodeToString(part)}
		if e = s.chunk(ctx, target, "g", chunk); e != nil {
			t.Fatal(e)
		}
		if index == 0 {
			rows, _ = s.rows(ctx, target)
			if len(rows) != 0 {
				t.Fatal("partial chunk projected")
			}
		}
	}
	rows, _ = s.rows(ctx, target)
	if len(rows) != 1 {
		t.Fatal("assembled row missing")
	}
}
func TestHubDedupTerminalAndDeletion(t *testing.T) {
	root := conversationRow("1", "test")
	turn := row("2", "turn", map[string]any{"op": "upsert", "conversation_id": "root", "turn_id": "run", "status": "completed"})
	rows := []ArchivedRow{{Row: root}, {Row: turn}}
	frames := []struct {
		typ  string
		body map[string]any
	}{{"TEXT_MESSAGE_START", map[string]any{"role": "assistant"}}, {"TEXT_MESSAGE_CONTENT", map[string]any{"delta": "hello"}}, {"TEXT_MESSAGE_END", map[string]any{}}}
	for i, f := range frames {
		f.body["type"] = f.typ
		p := map[string]any{"visibility": "public", "conversation_id": "root", "run_id": "run", "message_id": "msg_one", "frame_type": f.typ, "sequence": strconv.Itoa(i + 1), "timestamp": "100", "body": f.body}
		raw, _ := json.Marshal(p)
		r := Row{ID: json.Number(strconv.Itoa(i + 3)), Source: "hub", DataType: "hub_frame", EntityKey: "frame", Payload: string(raw), RootConversationID: "root"}
		rows = append(rows, ArchivedRow{Row: r})
		if i == 1 {
			r.ID = "20"
			rows = append(rows, ArchivedRow{Row: r})
		}
	}
	v, e := Project("runtime", rows)
	if e != nil || len(v.Messages) != 1 || v.Messages[0].Blocks[0].Text != "hello" {
		t.Fatalf("projection=%+v %v", v, e)
	}
	if len(v.Turns) != 1 || v.Turns[0].State != "completed" {
		t.Fatal(v.Turns)
	}
	deleted := conversationRow("30", "deleted")
	var p map[string]any
	_ = decode([]byte(deleted.Payload), &p)
	p["op"] = "delete"
	raw, _ := json.Marshal(p)
	deleted.Payload = string(raw)
	rows[0] = ArchivedRow{Row: deleted}
	v, e = Project("runtime", rows)
	if e != nil || len(v.Messages) > 0 || len(v.Activities) > 0 {
		t.Fatal("deleted content resurrected", e)
	}
}
func TestConversationMessageWithoutOpAndSafeInt64(t *testing.T) {
	r := row("1", "conversation_message", map[string]any{"conversation_id": "root", "id": "bubble", "member_id": "__user__", "message_sequence": "9007199254740993", "revision": "1", "created_at": "2", "summary_output_json": `{"text":"hello"}`})
	v, e := Project("runtime", []ArchivedRow{{Row: r}})
	if e != nil || len(v.Messages) != 1 || v.Messages[0].Position != "9007199254740993" {
		t.Fatalf("%+v %v", v, e)
	}
	if _, e = uintText(json.Number("1.5")); e == nil {
		t.Fatal("fraction accepted")
	}
}
