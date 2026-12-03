package business

import (
	"context"
	"errors"
	m "github.com/aliyun/wuying-sdk-go/model"
	"time"
)

// Only retry a readiness check before the first business RPC. No failed/unknown
// business write enters this loop; every attempt retains the same auth/target gate.
func nativeRetryReadiness(ctx context.Context, check, refresh func() error) error {
	for attempt := 0; ; attempt++ {
		if ctx.Err() != nil {
			return contextError(ctx.Err(), false)
		}
		e := check()
		if e == nil {
			return nil
		}
		var b *m.BusinessError
		if attempt >= 2 || !errors.As(e, &b) || b.Code != "SYNC_NOT_READY" {
			return e
		}
		if refresh != nil {
			if e = refresh(); e != nil {
				var transient *m.BusinessError
				if !errors.As(e, &transient) || transient.Code != "SYNC_NOT_READY" {
					return e
				}
			}
		}
		timer := time.NewTimer(100 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return contextError(ctx.Err(), false)
		case <-timer.C:
		}
	}
}
func (s *Service) nativeAdmitCommand(ctx context.Context, t *Target, conversation, method string, params map[string]any) error {
	return nativeRetryReadiness(ctx, func() error { return s.admitCommand(ctx, t, conversation, method, params) }, func() error {
		if conversation == "" || method == "gateway.newSession" {
			return nil
		}
		_, e := s.SyncConversation(ctx, ref(t.RuntimeID, conversation))
		return e
	})
}
