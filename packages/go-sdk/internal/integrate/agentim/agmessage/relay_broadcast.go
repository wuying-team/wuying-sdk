package agmessage

import "context"

// RelayBroadcastRequest sends one AI-to-human sync request and returns after
// the first valid device response, not merely after the IM admission ACK.
// Every response is also delivered through OnRelayBroadcastResponse, including
// later replies. The first response is not a business winner or aggregation.
func (c *Client) RelayBroadcastRequest(ctx context.Context, req RelayRequestOptions) (*RelayResponse, error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	if err := c.WaitRelayReady(ctx); err != nil {
		return nil, err
	}
	return client.RequestBroadcast(ctx, req)
}

// OnRelayBroadcastResponse observes every distinct response from one of the
// human's online sessions. Register before RelayBroadcastRequest and filter
// by RequestID when several requests are active at once.
func (c *Client) OnRelayBroadcastResponse(handler func(*RelayResponse)) (func(), error) {
	client, err := c.relayClient()
	if err != nil {
		return nil, err
	}
	return client.OnBroadcastResponse(handler), nil
}
