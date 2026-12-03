package manager

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strconv"
	"sync"
	"time"
)

func invalid() error                    { return m.NewBusinessError("INVALID_ARGUMENT", "not_started") }
func validRef(r m.ConversationRef) bool { return r.RuntimeID != "" && r.ConversationID != "" }
func compareInt(a, b string) int {
	if len(a) < len(b) {
		return -1
	}
	if len(a) > len(b) {
		return 1
	}
	if a < b {
		return -1
	}
	if a > b {
		return 1
	}
	return 0
}

type subscription struct {
	once   sync.Once
	cancel context.CancelFunc
}

func (s *subscription) Unsubscribe() { s.once.Do(s.cancel) }
func observe[T any](ctx context.Context, svc servicePort, query func(context.Context) (m.Snapshot[T], error), o m.SubscriptionListener[T]) (m.Subscription, error) {
	if ctx == nil || o.OnSnapshot == nil || o.OnError == nil {
		return nil, invalid()
	}
	if e := svc.Check(); e != nil {
		return nil, e
	}
	life, cancel := context.WithCancel(ctx)
	sub := &subscription{cancel: cancel}
	go func() {
		defer cancel()
		tick := time.NewTicker(30 * time.Second)
		defer tick.Stop()
		last := ""
		for {
			change := svc.Changed()
			v, e := query(life)
			if life.Err() != nil {
				return
			}
			if e != nil {
				deliverObserver(func() { o.OnError(e) })
				if svc.Check() != nil {
					return
				}
			} else {
				raw, _ := json.Marshal(v)
				sum := sha256.Sum256(raw)
				key := hex.EncodeToString(sum[:])
				if key != last {
					deliverObserver(func() { o.OnSnapshot(v) })
					last = key
				}
			}
			select {
			case <-life.Done():
				return
			case <-change:
			case <-tick.C:
			}
		}
	}()
	return sub, nil
}
func snapshot[T any](v business.View, data T) m.Snapshot[T] {
	return m.Snapshot[T]{Data: data, Projection: v.Projection}
}

type pageCursor struct {
	Kind    string
	Ref     string
	Version string
	Offset  int
	Hash    string
}

func paginate[T any](values []T, kind, ref, version, cursor string, limit int) (m.Page[T], error) {
	out := m.Page[T]{Items: []T{}}
	if limit == 0 {
		limit = 50
	}
	if limit < 1 || limit > 200 {
		return out, invalid()
	}
	offset := 0
	if cursor != "" {
		raw, e := base64.RawURLEncoding.DecodeString(cursor)
		if e != nil {
			return out, invalid()
		}
		var c pageCursor
		if json.Unmarshal(raw, &c) != nil {
			return out, invalid()
		}
		hash := c.Hash
		c.Hash = ""
		encoded, _ := json.Marshal(c)
		sum := sha256.Sum256(encoded)
		if hash != hex.EncodeToString(sum[:]) || c.Kind != kind || c.Ref != ref {
			return out, invalid()
		}
		if c.Version != version {
			return out, m.NewBusinessError("CURSOR_EXPIRED", "not_started")
		}
		offset = c.Offset
		if offset < 0 || offset > len(values) {
			return out, invalid()
		}
	}
	end := offset + limit
	if end > len(values) {
		end = len(values)
	}
	out.Items = append(out.Items, values[offset:end]...)
	if end < len(values) {
		c := pageCursor{Kind: kind, Ref: ref, Version: version, Offset: end}
		raw, _ := json.Marshal(c)
		sum := sha256.Sum256(raw)
		c.Hash = hex.EncodeToString(sum[:])
		raw, _ = json.Marshal(c)
		token := base64.RawURLEncoding.EncodeToString(raw)
		out.NextCursor = &token
	}
	return out, nil
}
func sortedItems(items []m.Item) []m.Item {
	out := append([]m.Item{}, items...)
	sort.Slice(out, func(i, j int) bool { return compareInt(out[i].Position, out[j].Position) < 0 })
	return out
}
func decimal(s string) bool {
	v, e := strconv.ParseUint(s, 10, 64)
	return e == nil && strconv.FormatUint(v, 10) == s
}

// An application callback cannot terminate the SDK's observer worker.
func deliverObserver(fn func()) { defer func() { _ = recover() }(); fn() }
func distinctObserver[T any](o m.SubscriptionListener[T]) m.SubscriptionListener[T] {
	if o.OnSnapshot == nil || o.OnError == nil {
		return o
	}
	previous := ""
	return m.SubscriptionListener[T]{OnError: o.OnError, OnSnapshot: func(v m.Snapshot[T]) {
		key := opaqueJSON([]any{v.Data, v.Projection.Phase, v.Projection.Coverage, v.Projection.Generation})
		if key != previous {
			previous = key
			o.OnSnapshot(v)
		}
	}}
}
