package business

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strconv"
	"testing"
	"time"
)

func TestReplicaVersionIncludesIndependentSourcesAndVisibility(t *testing.T) {
	a := ArchivedRow{Row: Row{ID: "100", Source: "hub", DataType: "hub_frame", Payload: "a"}, Group: "g"}
	b := ArchivedRow{Row: conversationRow("4", "new"), Group: "g"}
	if replicaVersion([]ArchivedRow{a}) == replicaVersion([]ArchivedRow{a, b}) {
		t.Fatal("independent source progress lost")
	}
	if replicaVersion([]ArchivedRow{a, b}) != replicaVersion([]ArchivedRow{b, a}) {
		t.Fatal("version depends on map iteration")
	}
	if replicaVersion([]ArchivedRow{b}) == replicaVersion([]ArchivedRow{a, b}) {
		t.Fatal("visibility removal lost")
	}
}
func TestHistoricalAttachmentPayload(t *testing.T) {
	r := row("1", "attachment", map[string]any{"op": "upsert", "conversation_id": "root", "attachment_id": "attachment"})
	p, e := payload(r)
	if e != nil || p["attachment_id"] != "attachment" {
		t.Fatal(p, e)
	}
	r.Payload = `{"op":"upsert","conversation_id":"root"}`
	if _, e = payload(r); e == nil {
		t.Fatal("missing attachment identity accepted")
	}
}

func TestHistoricalAttachmentAccessAndIsolation(t *testing.T) {
	s, target := fixture(t)
	s.directory[target.RuntimeID] = target
	s.directoryAt = time.Now()
	ctx := context.Background()
	attachment := row("2", "attachment", map[string]any{"op": "upsert", "conversation_id": "root", "attachment_id": "file"})
	for _, r := range []Row{conversationRow("1", "demo"), attachment} {
		if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: r}, nil); e != nil {
			t.Fatal(e)
		}
	}
	calls := 0
	s.request = func(_ context.Context, _ *Target, method string, _ any, _ string) (any, error) {
		calls++
		return map[string]any{"attachmentId": "file", "previewUrl": "https://files.example/test?Expires=" + strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)}, nil
	}
	request := m.AttachmentAccessRequest{AttachmentRef: m.AttachmentRef{ConversationRef: ref("runtime", "root"), AttachmentID: "file"}, Purpose: "preview"}
	if _, e := s.AttachmentAccess(ctx, request); e != nil {
		t.Fatal(e)
	}
	request.ConversationID = "other"
	if _, e := s.AttachmentAccess(ctx, request); e == nil {
		t.Fatal("cross-conversation attachment granted")
	}
	request.ConversationID = "root"
	deleted := row("3", "attachment", map[string]any{"op": "delete", "conversation_id": "root", "attachment_id": "file"})
	deleted.EntityKey = attachment.EntityKey
	if e := s.apply(ctx, target, "g", Envelope{Type: outboxType, Machine: "machine", Root: "root", Row: deleted}, nil); e != nil {
		t.Fatal(e)
	}
	if _, e := s.AttachmentAccess(ctx, request); e == nil {
		t.Fatal("deleted attachment granted")
	}
	if calls != 1 {
		t.Fatal("unauthorized access dispatched", calls)
	}
}
