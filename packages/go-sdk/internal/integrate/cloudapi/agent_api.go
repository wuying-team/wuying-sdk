package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
)

// wrapAPIError extracts *model.APIError from the error chain and returns it directly.

// wrapDecodeError returns a structured decode error with action context.

// CreateAgentIMGroup calls the anonymous CreateAgentIMGroup API (appstream-center::2021-09-03).
// It creates an IM group for agent session communication.
func (c *AnonymousClient) CreateAgentIMGroup(ctx context.Context, req *CreateAgentIMGroupReq) (*CreateAgentIMGroupResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: CreateAgentIMGroup: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: CreateAgentIMGroup: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.SessionToken != "" {
		params["SessionToken"] = req.SessionToken
	}
	if req.OwnerUserID != "" {
		params["OwnerUserID"] = req.OwnerUserID
	}
	if req.RegionId != "" {
		params["RegionId"] = req.RegionId
	} else {
		params["RegionId"] = "cn-shanghai"
	}

	if req.GroupInfo != "" {
		params["GroupInfo"] = req.GroupInfo
	}

	for i, id := range req.MemberUserIDs {
		params[fmt.Sprintf("MemberUserIDs.%d", i+1)] = id
	}
	for i, id := range req.AdminUserIDs {
		params[fmt.Sprintf("AdminUserIDs.%d", i+1)] = id
	}

	if req.SendWelcomeMessage {
		params["SendWelcomeMessage"] = "true"
	}

	body, err := c.doAnonymousRPC(ctx, "CreateAgentIMGroup", "2021-09-03", params)
	if err != nil {
		return nil, wrapAPIError("CreateAgentIMGroup", err)
	}

	var resp CreateAgentIMGroupResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("CreateAgentIMGroup", err)
	}

	return &resp, nil
}

// DismissAgentIMGroup calls the anonymous DismissAgentIMGroup API (appstream-center::2021-09-03).
// It dismisses an existing IM group for agent session communication.
func (c *AnonymousClient) DismissAgentIMGroup(ctx context.Context, req *DismissAgentIMGroupReq) (*DismissAgentIMGroupResp, error) {
	params := make(map[string]string)

	if req.GroupId == "" {
		return nil, fmt.Errorf("appstream: DismissAgentIMGroup: GroupId is required")
	}
	params["GroupId"] = req.GroupId
	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: DismissAgentIMGroup: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: DismissAgentIMGroup: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.SessionToken != "" {
		params["SessionToken"] = req.SessionToken
	}
	if req.OperatorUid != "" {
		params["OperatorUid"] = req.OperatorUid
	}
	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}

	body, err := c.doAnonymousRPC(ctx, "DismissAgentIMGroup", "2021-09-03", params)
	if err != nil {
		return nil, wrapAPIError("DismissAgentIMGroup", err)
	}

	var resp DismissAgentIMGroupResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("DismissAgentIMGroup", err)
	}

	return &resp, nil
}

// ListAgentInstances calls the anonymous ListAgentInstances API (appstream-center::2021-09-03).
// It lists agent instances available for the authenticated user.
func (c *AnonymousClient) ListAgentInstances(ctx context.Context, req *ListAgentInstancesReq) (*ListAgentInstancesResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: ListAgentInstances: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: ListAgentInstances: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.ClientId != "" {
		params["ClientId"] = req.ClientId
	}
	if req.ClientOS != "" {
		params["ClientOS"] = req.ClientOS
	}
	if req.ClientVersion != "" {
		params["ClientVersion"] = req.ClientVersion
	}
	if req.ClientChannel != "" {
		params["ClientChannel"] = req.ClientChannel
	}
	if req.Uuid != "" {
		params["Uuid"] = req.Uuid
	}
	if req.AgentInstanceName != "" {
		params["AgentInstanceName"] = req.AgentInstanceName
	}
	if req.AgentPlatform != "" {
		params["AgentPlatform"] = req.AgentPlatform
	}

	for i, id := range req.AgentInstanceIdList {
		params[fmt.Sprintf("AgentInstanceIdList.%d", i+1)] = id
	}
	for i, p := range req.AgentProviderList {
		params[fmt.Sprintf("AgentProviderList.%d", i+1)] = p
	}
	for i, o := range req.OsTypeList {
		params[fmt.Sprintf("OsTypeList.%d", i+1)] = o
	}
	for i, r := range req.RuntimeTypeList {
		params[fmt.Sprintf("RuntimeTypeList.%d", i+1)] = r
	}
	for i, u := range req.AuthUsers {
		params[fmt.Sprintf("AuthUsers.%d", i+1)] = u
	}

	body, err := c.doAnonymousRPC(ctx, "ListAgentInstances", "2021-09-03", params)
	if err != nil {
		return nil, wrapAPIError("ListAgentInstances", err)
	}

	var resp ListAgentInstancesResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("ListAgentInstances", err)
	}

	return &resp, nil
}
