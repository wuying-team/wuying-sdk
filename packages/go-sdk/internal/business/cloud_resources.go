package business

import (
	"context"
	"encoding/json"
	"fmt"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

func (s *Service) CloudResource(ctx context.Context, kind, region, action, version string, req any) (map[string]any, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return nil, e
	}
	defer cancel()
	raw, e := json.Marshal(req)
	if e != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	var fields map[string]any
	if decode(raw, &fields) != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	params := map[string]string{}
	for k, v := range fields {
		if v == nil {
			continue
		}
		switch v.(type) {
		case string, json.Number, bool:
		default:
			return nil, failure("INVALID_ARGUMENT")
		}
		if k == "jvsSessionId" && text(v) != "" {
			return nil, failure("UNSUPPORTED")
		}
		params[strings.ToUpper(k[:1])+k[1:]] = fmt.Sprint(v)
	}
	if kind == "drive" && params["ProductType"] == "" {
		params["ProductType"] = "AIAgentProducts"
	}
	out, e := s.auth.ResourceCall(c, kind, region, action, version, params)
	if e != nil {
		return nil, e
	}
	if e = s.Check(); e != nil {
		if knowledgeDownloadMutation(kind, action) {
			// HTTP already returned a successful body. Preserve observed task
			// receipts for the composite owner; closure is not a no-effect proof.
			return out, m.NewBusinessError("CLIENT_CLOSED", "unknown")
		}
		return nil, e
	}
	return out, nil
}
func CloudPayload(raw map[string]any) map[string]any {
	if p, ok := raw["Data"].(map[string]any); ok {
		return p
	}
	return raw
}
func CloudList(raw map[string]any, field string) []any {
	p := CloudPayload(raw)
	if out, ok := p[field].([]any); ok {
		return out
	}
	if out, ok := raw["Data"].([]any); ok {
		return out
	}
	return []any{}
}
