package manager

import (
	"context"
	"encoding/json"
	"errors"
	m "github.com/aliyun/wuying-sdk-go/model"
	"reflect"
	"testing"
)

type cloudAttachmentFixture struct {
	servicePort
	calls []map[string]any
	raw   map[string]any
	err   error
}

func (f *cloudAttachmentFixture) RemoteRead(_ context.Context, r m.ConversationRef, kind string, p map[string]any) (any, error) {
	if kind != "imGroup.attach" || r.RuntimeID != "runtime" || r.ConversationID != "conversation" {
		return nil, errors.New("wrong attachment scope/method")
	}
	f.calls = append(f.calls, p)
	return f.raw, f.err
}
func TestCloudFileAttachmentUsesOriginalReceiptAndCleanResult(t *testing.T) {
	id := "55b829f2-6eb8-4c6f-a137-c149de99434d"
	r := m.AttachCloudFileRequest{ConversationRef: m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: "runtime"}, ConversationID: "conversation"}, ClientCommandID: id, File: m.CloudFileRef{RegionID: "cn-hangzhou", DriveID: "drive", FileID: "file", StorageEnvironment: "pre"}}
	f := &cloudAttachmentFixture{raw: map[string]any{"schemaVersion": 1, "conversationId": "conversation", "operationId": id, "state": "ready", "attachmentId": "formal", "fileName": "a.txt", "mimeType": "text/plain", "sizeBytes": 1, "kind": "text"}}
	a := &AttachmentManager{service: f}
	for i := 0; i < 2; i++ {
		v, e := a.AttachCloudFile(context.Background(), r)
		if e != nil || v.AttachmentID != "formal" || v.Kind != "text" {
			t.Fatal(v, e)
		}
		encoded, _ := json.Marshal(v)
		var clean map[string]any
		json.Unmarshal(encoded, &clean)
		if len(clean) != 5 {
			t.Fatal(string(encoded))
		}
	}
	expected := map[string]any{"schemaVersion": 1, "conversationId": "conversation", "operationId": id, "regionId": "cn-hangzhou", "driveId": "drive", "fileId": "file", "storageEnvironment": "pre"}
	if len(f.calls) != 2 || !reflect.DeepEqual(f.calls[0], expected) || !reflect.DeepEqual(f.calls[1], expected) {
		t.Fatal(f.calls)
	}
	f.err = m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	if _, e := a.AttachCloudFile(context.Background(), r); e != f.err || len(f.calls) != 3 {
		t.Fatal(e, f.calls)
	}
	f.err = nil
	f.raw["state"] = "not_found"
	_, e := a.AttachCloudFile(context.Background(), r)
	var businessError *m.BusinessError
	if !errors.As(e, &businessError) || businessError.Outcome != "unknown" {
		t.Fatal(e)
	}
	for _, name := range []string{"AttachImGroupFile", "GetImGroupAttachmentOperation"} {
		if _, ok := reflect.TypeOf(a).MethodByName(name); ok {
			t.Fatal("IM method exposed", name)
		}
	}
	r.ClientCommandID = "invalid"
	count := len(f.calls)
	if _, e := a.AttachCloudFile(context.Background(), r); e == nil || len(f.calls) != count {
		t.Fatal("invalid request dispatched")
	}
}
