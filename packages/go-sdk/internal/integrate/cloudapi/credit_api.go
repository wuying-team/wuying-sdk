package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
)

// AnonymousDescribeCreditPackageAgents calls the anonymous AnonymousDescribeCreditPackageAgents API (ecd::2020-10-02).
// It retrieves the list of agents bound to a credit package.
func (c *AnonymousClient) AnonymousDescribeCreditPackageAgents(ctx context.Context, req *DescribeCreditPackageAgentsReq) (*DescribeCreditPackageAgentsResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: AnonymousDescribeCreditPackageAgents: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: AnonymousDescribeCreditPackageAgents: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.AgentType != "" {
		params["AgentType"] = req.AgentType
	}
	for i, id := range req.AgentIds {
		params[fmt.Sprintf("AgentIds.%d", i+1)] = id
	}
	if req.FillAgent {
		params["FillAgent"] = "true"
	}

	body, err := c.doAnonymousRPC(ctx, "AnonymousDescribeCreditPackageAgents", "2020-10-02", params)
	if err != nil {
		return nil, wrapAPIError("AnonymousDescribeCreditPackageAgents", err)
	}

	var resp DescribeCreditPackageAgentsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("AnonymousDescribeCreditPackageAgents", err)
	}

	return &resp, nil
}

// AnonymousDescribeCreditUsageInfo calls the anonymous AnonymousDescribeCreditUsageInfo API (ecd::2020-10-02).
// It retrieves credit usage information for the authenticated user.
func (c *AnonymousClient) AnonymousDescribeCreditUsageInfo(ctx context.Context, req *DescribeCreditUsageInfoReq) (*DescribeCreditUsageInfoResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: AnonymousDescribeCreditUsageInfo: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: AnonymousDescribeCreditUsageInfo: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.UsageType != "" {
		params["UsageType"] = req.UsageType
	}
	for i, id := range req.InstanceIds {
		params[fmt.Sprintf("InstanceIds.%d", i+1)] = id
	}
	if req.FillInstance {
		params["FillInstance"] = "true"
	}

	body, err := c.doAnonymousRPC(ctx, "AnonymousDescribeCreditUsageInfo", "2020-10-02", params)
	if err != nil {
		return nil, wrapAPIError("AnonymousDescribeCreditUsageInfo", err)
	}

	var resp DescribeCreditUsageInfoResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("AnonymousDescribeCreditUsageInfo", err)
	}

	return &resp, nil
}
