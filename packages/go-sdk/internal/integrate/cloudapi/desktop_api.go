package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/aliyun/wuying-sdk-go/model"
)

// DescribeDesktops calls the anonymous DescribeDesktops API (ecd::2020-10-02).
// It queries the list of desktops, optionally including FOTA upgrade status detection.
// DesktopIds are encoded using the POP repeatList convention (DesktopId.1, DesktopId.2, ...).
func (c *AnonymousClient) DescribeDesktops(ctx context.Context, req *DescribeDesktopsReq) (*DescribeDesktopsResp, error) {
	params := make(map[string]string)

	if req.RegionId != "" {
		params["RegionId"] = req.RegionId
	} else {
		params["RegionId"] = "cn-shanghai"
	}

	if req.ClientId == "" {
		return nil, fmt.Errorf("ecd: DescribeDesktops: ClientId is required")
	}
	params["ClientId"] = req.ClientId

	if req.LoginToken != "" {
		params["LoginToken"] = req.LoginToken
	}
	if req.SessionId != "" {
		params["SessionId"] = req.SessionId
	}

	for i, id := range req.DesktopIds {
		params[fmt.Sprintf("DesktopId.%d", i+1)] = id
	}

	if req.QueryFotaUpdate {
		params["QueryFotaUpdate"] = "true"
	}

	if req.ProtocolType != "" {
		params["ProtocolType"] = req.ProtocolType
	} else {
		params["ProtocolType"] = "1"
	}

	if req.MaxResults > 0 {
		params["MaxResults"] = strconv.Itoa(int(req.MaxResults))
	}
	if req.NextToken != "" {
		params["NextToken"] = req.NextToken
	}

	body, err := c.doAnonymousRPC(ctx, "DescribeDesktops", "2020-10-02", params)
	if err != nil {
		return nil, wrapAPIError("DescribeDesktops", err)
	}

	var resp DescribeDesktopsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("DescribeDesktops", err)
	}

	return &resp, nil
}

// GenerateSceneUrl calls the anonymous GenerateSceneUrl API (ecd::2020-10-02).
// It generates a scene URL for the specified desktop.
func (c *AnonymousClient) GenerateSceneUrl(ctx context.Context, req *GenerateSceneUrlReq) (*GenerateSceneUrlResp, error) {
	params := make(map[string]string)

	if req.RegionId != "" {
		params["RegionId"] = req.RegionId
	} else {
		params["RegionId"] = "cn-shanghai"
	}

	if req.ClientId == "" {
		return nil, fmt.Errorf("ecd: GenerateSceneUrl: ClientId is required")
	}
	params["ClientId"] = req.ClientId

	if req.LoginToken == "" {
		return nil, fmt.Errorf("ecd: GenerateSceneUrl: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken

	if req.SessionId != "" {
		params["SessionId"] = req.SessionId
	}

	if req.DesktopId == "" {
		return nil, fmt.Errorf("ecd: GenerateSceneUrl: DesktopId is required")
	}
	params["DesktopId"] = req.DesktopId

	if req.Scene != "" {
		params["Scene"] = req.Scene
	}
	if req.ClientOS != "" {
		params["ClientOS"] = req.ClientOS
	}
	if req.ClientType != "" {
		params["ClientType"] = req.ClientType
	}
	if req.Uuid != "" {
		params["Uuid"] = req.Uuid
	}

	body, err := c.doAnonymousRPC(ctx, "GenerateSceneUrl", "2020-10-02", params)
	if err != nil {
		return nil, wrapAPIError("GenerateSceneUrl", err)
	}

	var resp GenerateSceneUrlResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("GenerateSceneUrl", err)
	}

	return &resp, nil
}

// ApproveFotaUpdate calls the anonymous ApproveFotaUpdate API (ecd::2020-10-02).
// It triggers a FOTA upgrade for the specified desktop and app version.
// The Uuid field is mapped to backend parameter clientUuid.
func (c *AnonymousClient) ApproveFotaUpdate(ctx context.Context, req *ApproveFotaUpdateReq) (*ApproveFotaUpdateResp, error) {
	params := make(map[string]string)

	if req.RegionId != "" {
		params["RegionId"] = req.RegionId
	} else {
		params["RegionId"] = "cn-shanghai"
	}

	if req.ClientId == "" {
		return nil, fmt.Errorf("ecd: ApproveFotaUpdate: ClientId is required")
	}
	params["ClientId"] = req.ClientId

	if req.LoginToken == "" {
		return nil, fmt.Errorf("ecd: ApproveFotaUpdate: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken

	if req.SessionId != "" {
		params["SessionId"] = req.SessionId
	}
	if req.DesktopId != "" {
		params["DesktopId"] = req.DesktopId
	}

	if req.AppVersion == "" {
		return nil, fmt.Errorf("ecd: ApproveFotaUpdate: AppVersion is required")
	}
	params["AppVersion"] = req.AppVersion

	if req.Uuid != "" {
		params["clientUuid"] = req.Uuid
	}
	if req.TargetStatus != "" {
		params["TargetStatus"] = req.TargetStatus
	}

	body, err := c.doAnonymousRPC(ctx, "ApproveFotaUpdate", "2020-10-02", params)
	if err != nil {
		return nil, err
	}

	var resp ApproveFotaUpdateResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}

	return &resp, nil
}

// DescribeUserResourceFeatures calls the anonymous DescribeUserResourceFeatures API (ecd::2020-10-02).
// It queries available features (scenes) for the specified desktop resource.
// FeatureTypeList and Resources use POP RepeatList encoding convention.
func (c *AnonymousClient) DescribeUserResourceFeatures(ctx context.Context, req *DescribeUserResourceFeaturesReq) (*DescribeUserResourceFeaturesResp, error) {
	params := make(map[string]string)

	if req.RegionId != "" {
		params["RegionId"] = req.RegionId
	} else {
		params["RegionId"] = "cn-shanghai"
	}

	if req.ClientId == "" {
		return nil, fmt.Errorf("ecd: DescribeUserResourceFeatures: ClientId is required")
	}
	params["ClientId"] = req.ClientId

	if req.LoginToken == "" {
		return nil, fmt.Errorf("ecd: DescribeUserResourceFeatures: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken

	if req.SessionId != "" {
		params["SessionId"] = req.SessionId
	}

	params["ClientType"] = "SDK"

	// FeatureTypeList: RepeatList encoding (FeatureTypeList.1, FeatureTypeList.2, ...)
	for i, ft := range req.FeatureTypeList {
		params[fmt.Sprintf("FeatureTypeList.%d", i+1)] = ft
	}

	// Resources: RepeatList encoding (Resources.1.ResourceType, Resources.1.ResourceId, ...)
	for i, res := range req.Resources {
		params[fmt.Sprintf("Resources.%d.ResourceType", i+1)] = res.ResourceType
		params[fmt.Sprintf("Resources.%d.ResourceId", i+1)] = res.ResourceId
	}

	body, err := c.doAnonymousRPC(ctx, "DescribeUserResourceFeatures", "2020-10-02", params)
	if err != nil {
		return nil, wrapAPIError("DescribeUserResourceFeatures", err)
	}

	var resp DescribeUserResourceFeaturesResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("DescribeUserResourceFeatures", err)
	}

	return &resp, nil
}
