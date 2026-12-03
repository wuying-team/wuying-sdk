package mobile

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func splitListRequest(raw []byte) ([]byte, m.ListOptions, error) {
	var fields map[string]json.RawMessage
	var o m.ListOptions
	if e := decodeRequest(raw, &fields); e != nil || fields == nil {
		return nil, o, invalid()
	}
	if b, ok := fields["limit"]; ok {
		if json.Unmarshal(b, &o.Limit) != nil || o.Limit < 1 || o.Limit > 100 {
			return nil, o, invalid()
		}
		delete(fields, "limit")
	}
	if b, ok := fields["cursor"]; ok {
		if json.Unmarshal(b, &o.Cursor) != nil || o.Cursor == "" || len(o.Cursor) > 16384 {
			return nil, o, invalid()
		}
		delete(fields, "cursor")
	}
	b, e := json.Marshal(fields)
	return b, o, e
}
