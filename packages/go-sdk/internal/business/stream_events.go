package business

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
)

func (s *Service) SubscribeStream(handler sdk.StreamHandler) (func(), error) {
	if handler == nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	if !config.StreamingPolicy(s.auth.cfg).Enabled {
		return nil, failure("UNSUPPORTED_VERSION")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, failure("CLIENT_CLOSED")
	}
	if s.streamHandlers == nil {
		s.streamHandlers = map[uint64]sdk.StreamHandler{}
	}
	s.streamNext++
	id := s.streamNext
	s.streamHandlers[id] = handler
	return func() { s.mu.Lock(); delete(s.streamHandlers, id); s.mu.Unlock() }, nil
}

// 回调与持久业务投影完全分开。校验当前Client后在锁外调用，防止回调重入死锁。
func (s *Service) forwardStream(ctx context.Context, client *sdk.Client, event sdk.StreamEvent) error {
	s.mu.Lock()
	if s.closed || s.client != client {
		s.mu.Unlock()
		return nil
	}
	handlers := make([]sdk.StreamHandler, 0, len(s.streamHandlers)+1)
	for _, f := range s.streamHandlers {
		handlers = append(handlers, f)
	}
	s.mu.Unlock()
	s.liveStream(client, event)
	if s.previewStream(ctx, client, event) {
		s.signal()
	}
	var failures []error
	for _, f := range handlers {
		copy := event
		copy.Data = append([]byte(nil), event.Data...)
		if err := invokeOpaqueStream(ctx, f, copy); err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}
func invokeOpaqueStream(ctx context.Context, f sdk.StreamHandler, event sdk.StreamEvent) (err error) {
	defer func() {
		if recover() != nil {
			err = errors.New("stream observer panicked")
		}
	}()
	return f(ctx, event)
}
