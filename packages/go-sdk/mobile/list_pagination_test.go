package mobile

import (
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
	"testing"
)

func TestNativeListRequestPagination(t *testing.T) {
	raw, o, e := splitListRequest([]byte(`{"runtimeId":"r","limit":2,"cursor":"opaque"}`))
	if e != nil || o.Limit != 2 || o.Cursor != "opaque" {
		t.Fatal(string(raw), o, e)
	}
	var ref m.RuntimeRef
	if decodeRequest(raw, &ref) != nil || ref.RuntimeID != "r" || strings.Contains(string(raw), "cursor") {
		t.Fatal(string(raw))
	}
	for _, raw := range []string{`{"limit":0}`, `{"limit":101}`, `{"limit":1.5}`, `{"cursor":""}`, `{"cursor":1}`, `null`} {
		if _, _, e := splitListRequest([]byte(raw)); e == nil {
			t.Fatal("invalid native request accepted", raw)
		}
	}
}
