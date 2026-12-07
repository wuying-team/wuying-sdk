package manager

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"regexp"
	"strings"
)

//go:embed native_cloud_routes.json
var nativeCloudRoutesJSON []byte

type nativeCloudRoute struct {
	Product  string `json:"product"`
	Version  string `json:"version"`
	Regional bool   `json:"regional"`
	Sales    bool   `json:"sales"`
}

func nativeCloudResponse(value any, depth int) error {
	if depth > 32 {
		return m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	switch v := value.(type) {
	case map[string]any:
		for k, child := range v {
			if regexp.MustCompile(`(?i)^(LoginToken|SessionToken|SessionId|AccessKeyId|AccessKeySecret|SecurityToken|Authorization|OssStsToken|StsToken|SignedUrl|DownloadUrl|UploadUrl|OssUrl)$`).MatchString(k) {
				return m.NewBusinessError("PROTOCOL_ERROR", "not_started")
			}
			if e := nativeCloudResponse(child, depth+1); e != nil {
				return e
			}
		}
	case []any:
		for _, child := range v {
			if e := nativeCloudResponse(child, depth+1); e != nil {
				return e
			}
		}
	}
	return nil
}
func (a *AgentManager) CallNativeCloud(ctx context.Context, r m.NativeCloudRequest) (map[string]any, error) {
	routes := map[string]nativeCloudRoute{}
	if json.Unmarshal(nativeCloudRoutesJSON, &routes) != nil {
		return nil, invalid()
	}
	route, ok := routes[r.Action]
	if !ok {
		return nil, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	if r.Region != "" && !regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}$`).MatchString(r.Region) || route.Regional && r.Region == "" || len(r.Params) > 256 {
		return nil, invalid()
	}
	params := map[string]string{}
	for k, v := range r.Params {
		if !regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.]{0,127}$`).MatchString(k) || regexp.MustCompile(`(?i)^(LoginToken|SessionToken|SessionId|LoginRegionId|AccessKeyId|AccessKeySecret|SecurityToken|Signature|SignatureMethod|SignatureVersion|SignatureNonce|Timestamp|Format|Action)$`).MatchString(k) {
			return nil, invalid()
		}
		switch v.(type) {
		case string, bool, float64, json.Number:
		default:
			return nil, invalid()
		}
		params[k] = fmt.Sprint(v)
	}
	if params["RequireExplicitDesktop"] != "" {
		if r.Action != "ListInstalledSkills" || params["RequireExplicitDesktop"] != "true" || strings.TrimSpace(params["DesktopId"]) == "" {
			return nil, invalid()
		}
		delete(params, "RequireExplicitDesktop")
	}
	encoded, _ := json.Marshal(params)
	if len(encoded) > 128*1024 {
		return nil, invalid()
	}
	var body map[string]any
	var e error
	if route.Product == "appstream-center" {
		body, e = a.service.(*business.Service).NativeCloudApp(ctx, r.Action, params)
	} else {
		kind := "knowledge"
		if route.Sales || route.Regional {
			kind = "drive"
		}
		region := ""
		if route.Regional {
			region = r.Region
		}
		body, e = a.service.CloudResource(ctx, kind, region, r.Action, route.Version, params)
	}
	if e != nil {
		return nil, e
	}
	if e = nativeCloudResponse(body, 0); e != nil {
		return nil, e
	}
	return map[string]any{"statusCode": 200, "body": body}, nil
}
func (a *AgentManager) ListNativeCloudAgentInstances(ctx context.Context, r map[string]any) (map[string]any, error) {
	params := map[string]string{}
	for k, v := range r {
		switch k {
		case "agentPlatform", "nextToken", "pageNumber", "pageSize":
			params[strings.ToUpper(k[:1])+k[1:]] = fmt.Sprint(v)
		case "runtimeTypeList", "agentProviderList":
			rows, ok := v.([]any)
			if !ok || len(rows) > 32 {
				return nil, invalid()
			}
			for i, v := range rows {
				s, ok := v.(string)
				if !ok || len(s) > 256 {
					return nil, invalid()
				}
				params[strings.ToUpper(k[:1])+k[1:]+"."+fmt.Sprint(i+1)] = s
			}
		default:
			return nil, invalid()
		}
	}
	body, e := a.service.(*business.Service).NativeCloudApp(ctx, "ListAgentInstances", params)
	if e != nil {
		return nil, e
	}
	rows, ok := body["Data"].([]any)
	if !ok || len(rows) > 500 {
		return nil, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	instances := []any{}
	for _, v := range rows {
		row, ok := v.(map[string]any)
		if !ok {
			return nil, invalid()
		}
		entry := map[string]any{}
		for _, key := range []string{"AgentInstanceId", "AgentInstanceName", "RuntimeId", "AgentImId", "RegionId", "RuntimeType", "AgentProvider", "AgentPlatform", "InstanceGroupId", "InstanceGroupName", "AgentInstanceStatus", "Status", "Description", "LastLaunchTime", "CreateTime", "ShowExpireTime"} {
			if v, ok := row[key]; ok {
				entry[strings.ToLower(key[:1])+key[1:]] = v
			}
		}
		if row["AliUid"] != nil {
			entry["aliUid"] = fmt.Sprint(row["AliUid"])
		}
		for parent, keys := range map[string][]string{"RuntimeResourceInfo": {"ResourceId", "ResourceStatus", "FotaVersion", "ResourceName", "LocalDeviceName"}, "DisplayInfo": {"AvatarUrl", "BackgroundImageUrl", "BackgroundLogoImageUrl", "BannerImageUrl"}, "TemplateInfo": {"TemplateId", "TemplateName"}} {
			if nested, ok := row[parent].(map[string]any); ok {
				out := map[string]any{}
				for _, key := range keys {
					if v, ok := nested[key]; ok {
						out[strings.ToLower(key[:1])+key[1:]] = v
					}
				}
				entry[strings.ToLower(parent[:1])+parent[1:]] = out
			}
		}
		instances = append(instances, entry)
	}
	count := body["Count"]
	if count == nil {
		count = body["TotalCount"]
	}
	if count == nil {
		return nil, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	out := map[string]any{"agentInstances": instances, "count": count}
	for _, key := range []string{"RequestId", "NextToken", "PageNumber", "PageSize", "MaxResults"} {
		if v, ok := body[key]; ok {
			out[strings.ToLower(key[:1])+key[1:]] = v
		}
	}
	return out, nil
}
