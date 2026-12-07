package relay

import (
	"context"
	"encoding/json"
)

type PresenceItem struct {
	UserID string
	State  string
}

type PresenceResult struct {
	CheckedAtMs int64
	States      []PresenceItem
}

// GetPresence always repeats IM owner authorization. Results are connection
// liveness, not a promise that a business request handler is installed.
func (c *Client) GetPresence(ctx context.Context, ids []string) (*PresenceResult, error) {
	if c.cfg.PeerKind != PeerKindHuman {
		return nil, newRelayError(CodeForbidden, "presence requires a human identity")
	}
	if len(ids) < 1 || len(ids) > 100 {
		return nil, errInvalid("presence requires 1..100 devices")
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if len(id) < 1 || len(id) > 128 || seen[id] {
			return nil, errInvalid("invalid or duplicate device ID")
		}
		seen[id] = true
	}
	id := c.cfg.IDs.NewID()
	data, _ := json.Marshal(ids)
	b := newFrameBuilder(framePresenceGet)
	b.str("frameId", id)
	b.rawField("targetUserIds", data)
	b.null("data")
	raw, encErr := b.finish()
	if encErr != nil {
		return nil, encErr
	}
	f, err := c.exchangeControl(ctx, id, "presence", raw)
	if err != nil {
		return nil, err
	}
	if f.Type != framePresenceState {
		return nil, errProtocol("unexpected presence reply")
	}
	checked, _ := f.integer("checkedAtMs")
	result := &PresenceResult{CheckedAtMs: checked}
	for _, item := range f.field("states").elems {
		userID := authMember(item, "userId").str
		if !seen[userID] {
			return nil, errProtocol("presence reply has an unexpected device")
		}
		delete(seen, userID)
		result.States = append(result.States, PresenceItem{UserID: userID, State: authMember(item, "state").str})
	}
	if len(seen) != 0 {
		return nil, errProtocol("presence reply omitted a device")
	}
	return result, nil
}
