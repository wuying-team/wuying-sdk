package wuying

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"github.com/aliyun/wuying-sdk-go/model"
	"sync"
)

// OnStreamEvent在既有Client上增加不透明事件订阅，不改变SendMessageStream的业务命令语义。
// 需先在UserConfig.Streaming中启用；可在建立Runtime前注册，回调不得长时间阻塞。
func (c *Client) subscribeStreamEvents(ctx context.Context, handler agmessage.StreamHandler) (model.Subscription, error) {
	if err := c.check(ctx); err != nil {
		return nil, err
	}
	stop, e := c.service.SubscribeStream(handler)
	if e != nil {
		return nil, e
	}
	return &streamEventSubscription{stop: stop}, nil
}

type streamEventSubscription struct {
	once sync.Once
	stop func()
}

func (s *streamEventSubscription) Unsubscribe() {
	if s != nil {
		s.once.Do(s.stop)
	}
}
