package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"regexp"
	"strings"
)

var commandIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

func mutationOptions(options []m.MutationOptions) (*m.MutationOptions, error) {
	if len(options) > 1 {
		return nil, invalid()
	}
	if len(options) == 0 {
		return nil, nil
	}
	if !commandIDPattern.MatchString(options[0].MutationID) {
		return nil, invalid()
	}
	return &options[0], nil
}
func stableID(r m.ConversationRef, kind string, opts *m.MutationOptions) string {
	if opts == nil {
		return uuid.NewString()
	}
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte(r.RuntimeID+"\x00"+r.ConversationID+"\x00"+kind+"\x00"+opts.MutationID)).String()
}
func command(ctx context.Context, s servicePort, r m.ConversationRef, method string, params, input any, opts *m.MutationOptions) (any, error) {
	if opts == nil {
		return s.Call(ctx, r, method, params)
	}
	return s.Mutate(ctx, r, method, params, opts.MutationID, input)
}

// conversationView 让业务服务按会话读取；测试适配器继续使用其自身 View，避免误调嵌入的空服务。
func conversationView(ctx context.Context, s servicePort, runtime, conversation string) (business.View, error) {
	if conversation != "" {
		if scoped, ok := s.(*business.Service); ok {
			return scoped.ConversationView(ctx, runtime, conversation)
		}
	}
	return s.View(ctx, runtime)
}

func remoteSnapshot[T any](ctx context.Context, s servicePort, r m.ConversationRef, kind string, p map[string]any) (m.Snapshot[T], error) {
	var out m.Snapshot[T]
	if r.RuntimeID == "" {
		return out, invalid()
	}
	if real, ok := s.(*business.Service); ok {
		raw, e := real.ReadSnapshot(ctx, r, kind, p)
		if e != nil {
			return out, e
		}
		out.Data, e = business.Remarshal[T](raw.Data)
		if e != nil {
			return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
		}
		out.Projection = raw.Projection
		return out, nil
	}
	v, e := conversationView(ctx, s, r.RuntimeID, r.ConversationID)
	if e != nil {
		return out, e
	}
	raw, e := s.RemoteRead(ctx, r, kind, p)
	if e != nil {
		return out, e
	}
	out.Data, e = business.Remarshal[T](raw)
	if e != nil {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	after, e := conversationView(ctx, s, r.RuntimeID, r.ConversationID)
	if e != nil {
		return out, e
	}
	if after.Projection.Generation != v.Projection.Generation {
		return out, m.NewBusinessError("FORBIDDEN", "not_started")
	}
	out.Projection = after.Projection
	return out, nil
}
func consistency(s string) bool { return s == "" || s == "cache" || s == "refresh" }
func responsibility(p *m.ResponsibilityPatch) error {
	if p == nil {
		return nil
	}
	if p.Mode == "inherit" && p.Text == "" || p.Mode == "override" && strings.TrimSpace(p.Text) != "" {
		return nil
	}
	return invalid()
}
func opaqueJSON(v any) string { b, _ := business.CanonicalJSON(v); return string(b) }

func commandPrepared(ctx context.Context, s servicePort, r m.ConversationRef, method string, input any, opts *m.MutationOptions, prepare func(context.Context) (any, error)) (any, error) {
	if opts != nil {
		return s.Mutate(ctx, r, method, prepare, opts.MutationID, input)
	}
	p, e := prepare(ctx)
	if e != nil {
		return nil, e
	}
	return s.Call(ctx, r, method, p)
}
