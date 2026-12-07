package relay

import "context"

// RequestBroadcast sends a sync-mode request to a human's online sessions.
// It returns when the first valid device response arrives, not on the admission
// ACK. Each distinct response, including later ones, is also delivered
// immediately through OnBroadcastResponse. A failed business status is still
// a valid transport response and is returned as ResponseFailed, not a local
// request error; the business layer decides what that result means.
// The caller should subscribe before invoking this method and correlate events
// by RequestID plus DeliveryID. Persisted replies can be recovered via history.
func (c *Client) RequestBroadcast(ctx context.Context, req RequestOptions) (*Response, error) {
	if c.cfg.PeerKind != PeerKindDesktop {
		return nil, errInvalid("broadcast requests are only available to the AI device side")
	}
	o, err := c.prepareOutbound(ModeSync, req.SendOptions, req.Timeout, req.TimeoutPolicy, nil)
	if err != nil {
		return nil, err
	}
	o.broadcast = true
	o.envelope.Broadcast = true
	response, rerr := c.runOutbound(ctx, o)
	if rerr != nil {
		return nil, rerr
	}
	if response == nil {
		return nil, newRelayError(CodeInternalError, "first broadcast response is missing")
	}
	return response, nil
}
