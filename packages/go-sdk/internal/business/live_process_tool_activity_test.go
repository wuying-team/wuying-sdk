package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"os"
	"testing"
)

func publishedToolFrames(t *testing.T) []map[string]any {
	t.Helper()
	raw, err := os.ReadFile("../../../../testdata/live-process/gateway-tool-activity.json")
	if err != nil {
		t.Fatal(err)
	}
	var frames []map[string]any
	if err = json.Unmarshal(raw, &frames); err != nil {
		t.Fatal(err)
	}
	return frames
}
func publishedToolRow(t *testing.T, f map[string]any) Row {
	t.Helper()
	raw, err := json.Marshal(f)
	if err != nil {
		t.Fatal(err)
	}
	seq := text(f["sequence"])
	return Row{ID: json.Number(seq), Source: "hub", DataType: "hub_frame", EntityKey: seq, RootConversationID: "root", TurnID: "run", Payload: string(raw)}
}
func TestPublishedGatewayToolActivity(t *testing.T) {
	frames := publishedToolFrames(t)
	r := newLiveRoot(nil, ref("runtime", "root"), m.ConversationReadBinding{})
	r.consume(publishedToolRow(t, frames[0]), true)
	s := r.snapshot()
	if len(s.Items) != 1 || s.Items[0].Kind != "tool" || s.Items[0].State != "running" || s.Items[0].ToolCallID != "functions.exec_command:0" || s.Items[0].Payload.Name != "exec_command" {
		t.Fatal("Published running tool missing")
	}
	if s.Items[0].LiveProgress == nil {
		t.Fatal("No original stream watermark")
	}
	watermark := *s.Items[0].LiveProgress
	r.consume(publishedToolRow(t, frames[0]), false)
	if *r.snapshot().Items[0].LiveProgress != watermark {
		t.Fatal("Durable duplicate advanced live watermark")
	}
	r.consume(publishedToolRow(t, frames[1]), true)
	s = r.snapshot()
	if len(s.Items) != 1 || s.Items[0].State != "completed" || s.Diagnostics.Tools != 1 {
		t.Fatal("Explicit state did not converge on original tool")
	}
}
func TestPublishedGatewayToolActivityExactTypesAndPrivacy(t *testing.T) {
	for _, kind := range []string{"agent-gateway.tool.v1", "other", "agent-gateway.tool-activity.v2"} {
		t.Run(kind, func(t *testing.T) {
			f := publishedToolFrames(t)[0]
			obj(f["body"])["activityType"] = kind
			r := newLiveRoot(nil, ref("runtime", "root"), m.ConversationReadBinding{})
			r.consume(publishedToolRow(t, f), true)
			want := 0
			if kind == "agent-gateway.tool.v1" {
				want = 1
			}
			if len(r.snapshot().Items) != want {
				t.Fatal("Activity type boundary changed")
			}
		})
	}
	for _, field := range []string{"visibility", "presentation_conversation_id", "runId", "nested-formal-type", "missing-tool-id"} {
		t.Run(field, func(t *testing.T) {
			f := publishedToolFrames(t)[0]
			switch field {
			case "visibility":
				f[field] = "private"
			case "presentation_conversation_id":
				f[field] = "foreign"
			case "runId":
				obj(f["body"])[field] = "foreign"
			case "nested-formal-type":
				obj(f["body"])["activityType"] = "other"
				obj(obj(f["body"])["content"])["activityType"] = "agent-gateway.tool-activity.v1"
			default:
				b := obj(f["body"])
				delete(obj(b["content"]), "toolCallId")
				delete(obj(b["content"]), "tool_call_id")
				delete(b, "entityId")
			}
			r := newLiveRoot(nil, ref("runtime", "root"), m.ConversationReadBinding{})
			r.consume(publishedToolRow(t, f), true)
			if len(r.snapshot().Items) != 0 {
				t.Fatal("Invalid scope or tool identity exposed")
			}
		})
	}
}
