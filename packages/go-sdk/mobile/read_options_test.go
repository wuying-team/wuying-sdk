package mobile

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"testing"
)

func TestReadConsistencyStaysOutOfWireScope(t *testing.T) {
	raw, o, e := splitReadRequest([]byte(`{"runtimeId":"r","conversationId":"c","consistency":"refresh"}`))
	if e != nil || o.Consistency != "refresh" {
		t.Fatal(string(raw), o, e)
	}
	var ref m.ConversationRef
	if json.Unmarshal(raw, &ref) != nil || ref.RuntimeID != "r" || ref.ConversationID != "c" {
		t.Fatal(string(raw))
	}
	for _, raw := range []string{`{"consistency":"wrong"}`, `{"consistency":1}`, `null`} {
		if _, _, e := splitReadRequest([]byte(raw)); e == nil {
			t.Fatal("invalid read options accepted", raw)
		}
	}
}
