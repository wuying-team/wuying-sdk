package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
)

// wrapAPIError extracts *model.APIError from the error chain and returns it directly.
// This prevents %w wrapping from masking the full API error details.

// wrapDecodeError returns a structured decode error with action context.

// GetAuthCode calls the Alibaba Cloud AppStream Center GetAuthCode API.
// It generates an authorization code for the specified end user using AK/SK credentials.
func (c *Client) GetAuthCode(ctx context.Context, req *GetAuthCodeReq) (*GetAuthCodeResp, error) {
	params := make(map[string]string)

	if req.EndUserId != "" {
		params["EndUserId"] = req.EndUserId
	}
	if req.ExternalUserId != "" {
		params["ExternalUserId"] = req.ExternalUserId
	}
	if req.Policy != "" {
		params["Policy"] = req.Policy
	}
	if req.AutoCreateUser {
		params["AutoCreateUser"] = "true"
	}
	if req.TokenType != "" {
		params["TokenType"] = req.TokenType
	}

	body, err := c.doRPC(ctx, "GetAuthCode", "2021-02-18", params)
	if err != nil {
		return nil, wrapAPIError("GetAuthCode", err)
	}

	var resp GetAuthCodeResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("GetAuthCode", err)
	}

	return &resp, nil
}

// GetStsToken calls the anonymous GetStsToken API to exchange an AuthCode for STS token and LoginToken.
func (c *AnonymousClient) GetStsToken(ctx context.Context, req *GetStsTokenReq) (*GetStsTokenResp, error) {
	params := make(map[string]string)

	if req.AuthCode == "" {
		return nil, fmt.Errorf("appstream: GetStsToken: AuthCode is required")
	}
	params["AuthCode"] = req.AuthCode
	if req.ClientId != "" {
		params["ClientId"] = req.ClientId
	}
	if req.ClientOS != "" {
		params["ClientOS"] = req.ClientOS
	}
	if req.ClientVersion != "" {
		params["ClientVersion"] = req.ClientVersion
	}
	if req.ClientIp != "" {
		params["ClientIp"] = req.ClientIp
	}
	if req.Uuid != "" {
		params["Uuid"] = req.Uuid
	}

	body, err := c.doAnonymousRPC(ctx, "GetStsToken", "2021-02-20", params)
	if err != nil {
		return nil, wrapAPIError("GetStsToken", err)
	}

	var resp GetStsTokenResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("GetStsToken", err)
	}

	return &resp, nil
}

// RefreshLoginToken calls the anonymous RefreshLoginToken API to refresh a LoginToken.
func (c *AnonymousClient) RefreshLoginToken(ctx context.Context, req *RefreshLoginTokenReq) (*RefreshLoginTokenResp, error) {
	params := make(map[string]string)

	if req.ClientId == "" {
		return nil, fmt.Errorf("appstream: RefreshLoginToken: ClientId is required")
	}
	params["ClientId"] = req.ClientId
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: RefreshLoginToken: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.EndUserId == "" {
		return nil, fmt.Errorf("appstream: RefreshLoginToken: EndUserId is required")
	}
	params["EndUserId"] = req.EndUserId
	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: RefreshLoginToken: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.OfficeSiteId != "" {
		params["OfficeSiteId"] = req.OfficeSiteId
	}
	if req.LoginIdentifier != "" {
		params["LoginIdentifier"] = req.LoginIdentifier
	}
	if req.ClientType != "" {
		params["ClientType"] = req.ClientType
	}
	if req.Uuid != "" {
		params["Uuid"] = req.Uuid
	}
	if req.ProfileRegion != "" {
		params["ProfileRegion"] = req.ProfileRegion
	}

	body, err := c.doAnonymousRPC(ctx, "RefreshLoginToken", "2021-02-20", params)
	if err != nil {
		return nil, wrapAPIError("RefreshLoginToken", err)
	}

	var resp RefreshLoginTokenResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("RefreshLoginToken", err)
	}

	return &resp, nil
}

// ConsumerUserGetExtToken calls the anonymous ConsumerUserGetExtToken API to get IM token.
func (c *AnonymousClient) ConsumerUserGetExtToken(ctx context.Context, req *ConsumerUserGetExtTokenReq) (*ConsumerUserGetExtTokenResp, error) {
	params := make(map[string]string)

	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: ConsumerUserGetExtToken: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: ConsumerUserGetExtToken: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}

	if req.Uuid != "" {
		params["Uuid"] = req.Uuid
	}
	if req.ClientId != "" {
		params["ClientId"] = req.ClientId
	}
	if req.ClientType != "" {
		params["ClientType"] = req.ClientType
	}
	if req.PlatformId != 0 {
		params["PlatformId"] = fmt.Sprintf("%d", req.PlatformId)
	}

	body, err := c.doAnonymousRPC(ctx, "ConsumerUserGetExtToken", "2021-02-20", params)
	if err != nil {
		return nil, err
	}

	if err := validateReadBody("ConsumerUserGetExtToken", "2021-02-20", c.endpoint, body, 200); err != nil {
		return nil, err
	}

	var resp ConsumerUserGetExtTokenResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, readProtocolError()
	}

	return &resp, nil
}
