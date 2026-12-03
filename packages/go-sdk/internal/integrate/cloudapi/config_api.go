package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
)

// wrapAPIError extracts *model.APIError from the error chain and returns it directly.

// wrapDecodeError returns a structured decode error with action context.

// DescribeWuyingSdkConfig calls the anonymous DescribeWuyingSdkConfig API to get IM server endpoints.
// It uses the ClientId and LoginToken to dynamically retrieve the IM server HTTP and WebSocket addresses.
func (c *AnonymousClient) DescribeWuyingSdkConfig(ctx context.Context, req *DescribeWuyingSdkConfigReq) (*DescribeWuyingSdkConfigResp, error) {
	params := make(map[string]string)

	if req.ClientId == "" {
		return nil, fmt.Errorf("appstream: DescribeWuyingSdkConfig: ClientId is required")
	}
	params["ClientId"] = req.ClientId
	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: DescribeWuyingSdkConfig: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId != "" {
		params["SessionId"] = req.SessionId
	}
	if req.ClientType != "" {
		params["ClientType"] = req.ClientType
	}
	if req.ClientVersion != "" {
		params["ClientVersion"] = req.ClientVersion
	}
	if req.Uuid != "" {
		params["Uuid"] = req.Uuid
	}
	if req.AppStreamType != "" {
		params["AppStreamType"] = req.AppStreamType
	}

	body, err := c.doAnonymousRPC(ctx, "DescribeWuyingSdkConfig", "2020-10-02", params)
	if err != nil {
		return nil, wrapAPIError("DescribeWuyingSdkConfig", err)
	}

	var resp DescribeWuyingSdkConfigResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("DescribeWuyingSdkConfig", err)
	}

	return &resp, nil
}
