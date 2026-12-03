package mobile

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func splitReadRequest(raw []byte) ([]byte, m.ReadOptions, error) {
	var values map[string]json.RawMessage
	var o m.ReadOptions
	if decodeRequest(raw, &values) != nil || values == nil {
		return nil, o, invalid()
	}
	if b, ok := values["consistency"]; ok {
		if json.Unmarshal(b, &o.Consistency) != nil || o.Consistency != "cache" && o.Consistency != "refresh" {
			return nil, o, invalid()
		}
		delete(values, "consistency")
	}
	b, e := json.Marshal(values)
	return b, o, e
}
