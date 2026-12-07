package agmessage

import "context"

// ResolveVirtualGroupV1 uses the existing OWNER-authorized CID-first protocol.
// controllerUserID is an optional ambiguity hint, not authority to join a group.
// This does not scan member-visible directories or activate a Runtime/group.
func (c *Client) ResolveVirtualGroupV1(ctx context.Context, conversationID, controllerUserID string) (*VirtualGroup, error) {
	if ctx == nil || conversationID == "" || len(conversationID) > 1024 || len(controllerUserID) > 256 {
		return nil, newError(CodeInvalidArgument, "invalid conversation read locator")
	}
	if err := c.WaitGroupDirectory(ctx); err != nil {
		return nil, err
	}
	gen, genErr := c.currentConn()
	if genErr != nil {
		return nil, genErr
	}
	bound, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(gen.ctx, cancel)
	defer cancel()
	defer stop()
	current := func() error {
		if err := bound.Err(); err != nil {
			return err
		}
		live, err := c.currentConn()
		if err != nil {
			return err
		}
		if live != gen {
			return newError(CodeInternal, "conversation read connection changed")
		}
		return nil
	}
	request := map[string]any{"conversationId": conversationID}
	if controllerUserID != "" {
		request["controllerUserId"] = controllerUserID
	}
	raw, err := c.managementCall(bound, OpResolveVirtualGroupV1, request, false)
	if err != nil {
		return nil, err
	}
	if err = current(); err != nil {
		return nil, err
	}
	var group VirtualGroup
	if err = decodeDirectoryResult(raw, &group, "groupId", "conversationId", "controllerUserId", "status", "membershipGeneration", "joinedAfterSeq", "persistedSeq", "memberRevision", "joinedAtMs"); err != nil {
		return nil, err
	}
	if !IsVirtualGroupID(group.GroupID) || group.ConversationID != conversationID || group.ControllerUserID == "" || group.Status != GroupStatusReady || group.MembershipGeneration == 0 || group.MembershipGeneration > 9007199254740991 || group.JoinedAtMs < 0 {
		return nil, newError(CodeConflict, "invalid owner conversation locator response")
	}
	if err = current(); err != nil {
		return nil, err
	}
	// Reuse the sole metadata/membership owner and its stale/revoked fences.
	if err = c.cacheGroupContext(bound, &group); err != nil {
		return nil, err
	}
	if err = current(); err != nil {
		return nil, err
	}
	return &group, nil
}
