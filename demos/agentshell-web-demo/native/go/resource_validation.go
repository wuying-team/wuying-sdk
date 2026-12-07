package business

import (
	m "github.com/aliyun/wuying-sdk-go/model"
	"math"
	"strings"
	"time"
)

func nativeStrings(p map[string]any, keys string, max int) error {
	for _, key := range strings.Fields(keys) {
		if v, ok := p[key]; ok && v != nil {
			s, ok := v.(string)
			if !ok || len(s) > max {
				return failure("PROTOCOL_ERROR")
			}
		}
	}
	return nil
}
func nativeNumeric(v any) bool {
	n := nativeNumber(v)
	return n >= 0 && n <= 9007199254740991 && !math.IsInf(n, 0)
}
func nativeResourceValid(r m.NativeContractRequest, value any) error {
	bad := func() error { return failure("PROTOCOL_ERROR") }
	p, ok := value.(map[string]any)
	if !ok {
		return bad()
	}
	op := text(r.Params["operation"])
	for _, key := range []string{"modifiedAt", "ownerSourceSize"} {
		if v, ok := p[key]; ok && v != nil && !nativeNumeric(v) {
			return bad()
		}
	}
	if r.Kind == "workspaceFiles" {
		if op == "download" {
			b, ok := p["bytes"].([]byte)
			if !ok || len(b) > 16*1024*1024 || nativeNumber(p["size"]) != float64(len(b)) {
				return bad()
			}
			return nativeStrings(p, "mimeType fileName", 8192)
		}
		if _, ok := p["workspace"].(string); !ok {
			return bad()
		}
		if _, ok := p["truncated"].(bool); !ok {
			return bad()
		}
		if e := nativeStrings(p, "workspace relativePath query", 8192); e != nil {
			return e
		}
		if op == "tree" || op == "search" {
			count := 0
			var walk func(any, int) error
			walk = func(value any, depth int) error {
				rows, ok := value.([]any)
				if !ok || depth > 8 {
					return bad()
				}
				for _, v := range rows {
					count++
					if count > 5000 {
						return failure("UNSUPPORTED")
					}
					entry, ok := v.(map[string]any)
					if !ok {
						return bad()
					}
					for _, key := range []string{"name", "relativePath"} {
						if _, ok := entry[key].(string); !ok {
							return bad()
						}
					}
					if e := nativeStrings(entry, "name relativePath kind", 8192); e != nil {
						return e
					}
					if entry["kind"] != "file" && entry["kind"] != "directory" && entry["kind"] != "symlink" {
						return bad()
					}
					for _, key := range []string{"size", "modifiedAt"} {
						if v, ok := entry[key]; ok && !nativeNumeric(v) {
							return bad()
						}
					}
					if v, ok := entry["children"]; ok {
						if entry["kind"] != "directory" {
							return bad()
						}
						if e := walk(v, depth+1); e != nil {
							return e
						}
					}
				}
				return nil
			}
			return walk(p["entries"], 0)
		}
		if !nativeNumeric(p["size"]) || p["kind"] != "text" && p["kind"] != "image" && p["kind"] != "pdf" && p["kind"] != "binary" {
			return bad()
		}
		if e := nativeStrings(p, "content", 1048576); e != nil {
			return e
		}
		if e := nativeStrings(p, "dataUrl", 10000000); e != nil {
			return e
		}
		return nativeStrings(p, "mimeType", 256)
	}
	switch op {
	case "create", "manifest":
		if e := nativeStrings(p, "previewSessionId kind mimeType sourceVersion entryPath", 8192); e != nil {
			return e
		}
		for _, key := range []string{"previewSessionId", "kind", "mimeType", "sourceVersion"} {
			if text(p[key]) == "" {
				return bad()
			}
		}
		if !nativeNumeric(p["size"]) || nativeNumber(p["size"]) < 1 || nativeNumber(p["size"]) > 1073741824 || !nativeNumeric(p["expiresAt"]) || nativeNumber(p["expiresAt"]) <= float64(time.Now().UnixMilli()) {
			return bad()
		}
		policy, ok := p["policy"].(map[string]any)
		if !ok {
			return bad()
		}
		for _, key := range strings.Fields("sourceRead sourceRange derivedView derivedExport nativeOpen clipboard") {
			if _, ok := policy[key].(bool); !ok {
				return bad()
			}
		}
	case "read":
		b, ok := p["bytes"].([]byte)
		if !ok || len(b) > 16*1024*1024 || p["status"] != 200 && p["status"] != 206 {
			return bad()
		}
		if e := nativeStrings(p, "mimeType sourceVersion sourceVersionEvidence ownerPreviewSessionId", 8192); e != nil {
			return e
		}
		headers, ok := p["headers"].(map[string]string)
		if !ok {
			if values, ok := p["headers"].(map[string]any); ok {
				for _, value := range values {
					str, ok := value.(string)
					if !ok || len(str) > 16384 || strings.ContainsAny(str, "\r\n\x00") {
						return bad()
					}
				}
			} else {
				return bad()
			}
		}
		for _, v := range headers {
			if len(v) > 16384 || strings.ContainsAny(v, "\r\n\x00") {
				return bad()
			}
		}
	case "touch":
		if _, ok := p["alive"].(bool); !ok {
			return bad()
		}
	case "release":
		if p["released"] != true {
			return bad()
		}
	default:
		return bad()
	}
	return nil
}
