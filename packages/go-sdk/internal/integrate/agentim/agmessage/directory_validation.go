package agmessage

import (
	"bytes"
	"encoding/json"
)

// v1响应必须带齐分页字段；未知服务返回的空对象不能被解读为空账号。
func decodeDirectoryResult(raw []byte, target any, required ...string) error {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return newError(CodeInternal, "invalid directory response")
	}
	for _, key := range required {
		value, ok := fields[key]
		if !ok || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return newError(CodeInternal, "directory response omitted required metadata")
		}
	}
	if json.Unmarshal(raw, target) != nil {
		return newError(CodeInternal, "invalid directory response field type")
	}
	return nil
}
