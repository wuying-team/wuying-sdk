package manager

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	m "github.com/aliyun/wuying-sdk-go/model"
)

type listCursor struct {
	Version  int    `json:"v"`
	Scope    string `json:"scope"`
	Kind     string `json:"kind"`
	Revision string `json:"revision,omitempty"`
	Offset   int    `json:"offset,omitempty"`
	Size     int    `json:"size,omitempty"`
	Total    int64  `json:"total,omitempty"`
}

func listLimit(o m.ListOptions) (int, error) {
	if o.Limit == 0 {
		o.Limit = 50
	}
	if o.Limit < 1 || o.Limit > 100 || len(o.Cursor) > 16384 {
		return 0, invalid()
	}
	return o.Limit, nil
}
func listOptions(opts []m.ListOptions) (m.ListOptions, error) {
	if len(opts) > 1 {
		return m.ListOptions{}, invalid()
	}
	var o m.ListOptions
	if len(opts) == 1 {
		o = opts[0]
	}
	_, e := listLimit(o)
	return o, e
}
func listScope(owner any, operation string, request any) string {
	b, _ := json.Marshal(request)
	h := sha256.Sum256(append([]byte(fmt.Sprintf("%p/%s/", owner, operation)), b...))
	return fmt.Sprintf("%x", h)
}
func parseListCursor(o m.ListOptions, scope, kind string) (listCursor, error) {
	var c listCursor
	if o.Cursor == "" {
		return c, nil
	}
	if len(o.Cursor) > 16384 {
		return c, invalid()
	}
	b, e := base64.RawURLEncoding.DecodeString(o.Cursor)
	if e != nil {
		return c, invalid()
	}
	if json.Unmarshal(b, &c) != nil || c.Version != 1 || c.Scope != scope || c.Kind != kind {
		return c, invalid()
	}
	return c, nil
}
func encodeListCursor(c listCursor) string {
	c.Version = 1
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}
func paginateList[T any](values []T, o m.ListOptions, scope string) (m.Page[T], error) {
	out := m.Page[T]{Items: []T{}}
	n, e := listLimit(o)
	if e != nil {
		return out, e
	}
	c, e := parseListCursor(o, scope, "local")
	if e != nil {
		return out, e
	}
	b, e := json.Marshal(values)
	if e != nil {
		return out, e
	}
	h := sha256.Sum256(b)
	revision := fmt.Sprintf("%x", h)
	if o.Cursor != "" && c.Revision != revision {
		return out, m.NewBusinessError("CURSOR_EXPIRED", "not_started")
	}
	if c.Offset < 0 || c.Offset > len(values) {
		return out, invalid()
	}
	end := c.Offset + n
	if end > len(values) {
		end = len(values)
	}
	out.Items = append(out.Items, values[c.Offset:end]...)
	if end < len(values) {
		v := encodeListCursor(listCursor{Scope: scope, Kind: "local", Revision: revision, Offset: end})
		out.NextCursor = &v
	}
	return out, nil
}
func paginateSnapshot[T any](v m.Snapshot[[]T], o m.ListOptions, scope string) (m.Page[T], error) {
	p, e := paginateList(v.Data, o, scope)
	p.Projection = &v.Projection
	return p, e
}
func numberedList[T any](o m.ListOptions, scope string, fetch func(int, int) ([]T, int64, error)) (m.Page[T], error) {
	out := m.Page[T]{Items: []T{}}
	size, e := listLimit(o)
	if e != nil {
		return out, e
	}
	c, e := parseListCursor(o, scope, "numbered")
	if e != nil {
		return out, e
	}
	page := 1
	if o.Cursor != "" {
		if c.Size != size || c.Offset < 1 {
			return out, invalid()
		}
		page = c.Offset
	}
	rows, total, e := fetch(page, size)
	if e != nil {
		return out, e
	}
	if total < 0 || len(rows) > size {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	if o.Cursor != "" && c.Total != total {
		return out, m.NewBusinessError("CURSOR_EXPIRED", "not_started")
	}
	offset := int64(page-1) * int64(size)
	if offset+int64(len(rows)) < total && len(rows) != size {
		return out, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	out.Items = append(out.Items, rows...)
	if offset+int64(len(rows)) < total {
		v := encodeListCursor(listCursor{Scope: scope, Kind: "numbered", Size: size, Total: total, Offset: page + 1})
		out.NextCursor = &v
	}
	return out, nil
}

func optionalListCursor(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
