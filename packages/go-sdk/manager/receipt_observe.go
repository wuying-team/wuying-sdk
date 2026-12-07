package manager

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"time"
)

func observeReceipt[T any](ctx context.Context, s servicePort, query func(context.Context) (m.Snapshot[T], error), terminal func(T) bool, o m.SubscriptionListener[T]) (m.Subscription, error) {
	if ctx == nil || o.OnSnapshot == nil || o.OnError == nil {
		return nil, invalid()
	}
	if e := s.Check(); e != nil {
		return nil, e
	}
	life, cancel := context.WithCancel(ctx)
	sub := &subscription{cancel: cancel}
	go func() {
		defer cancel()
		delay := time.Second
		last := ""
		for {
			v, e := query(life)
			if life.Err() != nil {
				return
			}
			if e != nil {
				deliverObserver(func() { o.OnError(e) })
				return
			}
			key := opaqueJSON(v)
			if key != last {
				deliverObserver(func() { o.OnSnapshot(v) })
				last = key
			}
			if terminal(v.Data) {
				return
			}
			timer := time.NewTimer(delay)
			select {
			case <-life.Done():
				timer.Stop()
				return
			case <-s.Changed():
				timer.Stop()
				if s.Check() != nil {
					return
				}
			case <-timer.C:
			}
			if delay < 30*time.Second {
				delay *= 2
				if delay > 30*time.Second {
					delay = 30 * time.Second
				}
			}
		}
	}()
	return sub, nil
}
