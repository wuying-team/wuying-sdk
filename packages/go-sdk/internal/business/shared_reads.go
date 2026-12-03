package business

import (
	"context"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
)

type sharedRead struct {
	waiters int
	done    chan struct{}
	value   any
	err     error
}

// Only one-shot reads are coalesced. Cancellation releases a waiter, never a shared transport or write.
func (s *Service) RemoteRead(ctx context.Context, r m.ConversationRef, kind string, p map[string]any) (any, error) {
	if kind == "imGroup.prepare" || kind == "imGroup.attach" || kind == "imGroup.query" {
		return s.remoteRead(ctx, r, kind, p)
	}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return nil, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return nil, e
	}
	raw, e := json.Marshal(p)
	if e != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	var frozen map[string]any
	if decode(raw, &frozen) != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	key := liveKey(t.RuntimeID, t.Tenant, t.Machine, t.Installation, t.Session, r.ConversationID, kind, string(raw))
	s.readMu.Lock()
	if s.reads == nil {
		s.reads = map[string]*sharedRead{}
	}
	call := s.reads[key]
	if call == nil {
		if len(s.reads) >= 32 {
			s.readMu.Unlock()
			return nil, failure("SYNC_NOT_READY")
		}
		call = &sharedRead{done: make(chan struct{})}
		s.reads[key] = call
		go func() {
			defer func() { s.readMu.Lock(); delete(s.reads, key); close(call.done); s.readMu.Unlock() }()
			call.value, call.err = s.remoteRead(s.life, r, kind, frozen)
		}()
	}
	if call.waiters >= 128 {
		s.readMu.Unlock()
		return nil, failure("SYNC_NOT_READY")
	}
	call.waiters++
	s.readMu.Unlock()
	defer func() { s.readMu.Lock(); call.waiters--; s.readMu.Unlock() }()
	select {
	case <-c.Done():
		return nil, contextError(c.Err(), false)
	case <-call.done:
	}
	if !s.targetCurrent(t) {
		return nil, failure("FORBIDDEN")
	}
	if call.err != nil {
		return nil, call.err
	}
	var out any
	data, e := json.Marshal(call.value)
	if e != nil || decode(data, &out) != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	if !s.targetCurrent(t) {
		return nil, failure("FORBIDDEN")
	}
	return out, nil
}
