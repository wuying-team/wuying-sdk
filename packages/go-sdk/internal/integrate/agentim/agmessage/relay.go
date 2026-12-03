package agmessage

import (
	"context"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/internal/relay"
)

// The unified Client exposes the relay business API without asking callers to
// construct a second client. The two transports still have independent states.
// Relay data is an opaque business JSON value and never enters virtual-group
// message history.

func (c *Client) relayClient() (*relay.Client, error) {
	if c == nil || c.control == nil {
		return nil, &relay.RelayError{Code: relay.CodeLocalOffline, Message: "control relay is not configured"}
	}
	return c.control, nil
}

// WaitRelayReady waits for the independently authenticated control link. The
// unified Connect method itself only waits for the group message link.
func (c *Client) WaitRelayReady(ctx context.Context) error {
	if _, err := c.relayClient(); err != nil {
		return err
	}
	// 与Connect一致：预取消的等待不启动任何一条链路。
	if err := ctx.Err(); err != nil {
		return err
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return &relay.RelayError{Code: relay.CodeClientClosed, Message: "the unified client is closed"}
	}
	if c.supCancel == nil {
		c.startSupervisorLocked()
	}
	c.mu.Unlock()
	updates := make(chan LinkState, 1)
	stop := c.OnLinkState(LinkControlRelay, func(state LinkState) {
		select {
		case updates <- state:
		default:
		}
	})
	defer stop()
	for {
		switch c.LinkState(LinkControlRelay) {
		case LinkReady:
			return nil
		case LinkClosed:
			return &relay.RelayError{Code: relay.CodeClientClosed, Message: "control relay is closed"}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-updates:
		}
	}
}

// RelayRequest sends one synchronous control request and waits for its
// terminal business response. It never treats an admission ACK as completion.
func (c *Client) RelayRequest(ctx context.Context, req RelayRequestOptions) (*RelayResponse, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.Request(ctx, req)
}

// RelaySend sends an asynchronous control request. Its receipt proves only
// admission, not execution or delivery to a business handler.
func (c *Client) RelaySend(ctx context.Context, req RelaySendOptions) (*RelayReceipt, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.Send(ctx, req)
}

func (c *Client) RelayRetry(ctx context.Context, envelope RelayRetryEnvelope) (*RelayRetryResult, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.Retry(ctx, envelope)
}

func (c *Client) RelayCancel(ctx context.Context, requestID string) (*RelayCancelResult, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.Cancel(ctx, requestID)
}

func (c *Client) RelayGetRequest(ctx context.Context, requestID string) (*RelayRequestState, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.GetRequest(ctx, requestID)
}

func (c *Client) RelayGetHistory(ctx context.Context, query RelayHistoryQuery) (*RelayHistoryPage, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.GetHistory(ctx, query)
}

func (c *Client) OnRelayRequest(handler RelayRequestHandler) (func(), error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	return client.OnRequest(handler)
}

func (c *Client) OnRelayMessage(handler RelayMessageHandler) (func(), error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	return client.OnMessage(handler)
}

func (c *Client) OnRelayLateResponse(handler func(*RelayResponse)) (func(), error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	return client.OnLateResponse(handler), nil
}

func (c *Client) OnRelayError(handler func(error)) (func(), error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	return client.OnError(handler), nil
}

// RelayOutboundSnapshot 只读查看 Relay 受理窗口、回包预算与晚通知溢出。
// 不启动连接、不访问远端；未配置 Relay 时返回零值。业务调用无需使用此诊断接口。
func (c *Client) RelayOutboundSnapshot() RelayOutboundSnapshot {
	if c == nil || c.control == nil {
		return RelayOutboundSnapshot{}
	}
	return c.control.OutboundSnapshot()
}
