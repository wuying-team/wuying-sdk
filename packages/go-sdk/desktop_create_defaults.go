package wuying

import (
	"context"
	"encoding/json"
	"regexp"
	"sort"
	"strings"

	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

// The cloud service owns the default office network. No tenant-specific ID is cached here.
func (c *Client) resolveCreateRequest(ctx context.Context, request *model.CreateDesktopsRequest) (*model.CreateDesktopsRequest, error) {
	a, call, done, err := c.admin(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	var r model.CreateDesktopsRequest
	if request != nil {
		r = *request
		r.EndUserIDs = append([]string(nil), request.EndUserIDs...)
	}
	if r.RegionID == "" {
		r.RegionID = "cn-shanghai"
	}
	if r.OfficeSiteID == "" {
		r.OfficeSiteID = "default"
	}
	if !regexp.MustCompile(`^[a-z0-9-]+$`).MatchString(r.RegionID) || strings.TrimSpace(r.OfficeSiteID) == "" {
		return nil, adminInvalid()
	}
	if r.BundleID != "" {
		if strings.TrimSpace(r.BundleID) == "" {
			return nil, adminInvalid()
		}
		return &r, nil
	}
	type bundle struct {
		BundleID     string `json:"BundleId"`
		BundleType   string `json:"BundleType"`
		OsType       string `json:"OsType"`
		ProtocolType string `json:"ProtocolType"`
		Platform     string `json:"Platform"`
		ImageName    string `json:"ImageName"`
		ImageStatus  string `json:"ImageStatus"`
		StockState   string `json:"StockState"`
		Language     string `json:"Language"`
		Attribute    struct {
			CPU    int     `json:"CpuCount"`
			Memory int     `json:"MemorySize"`
			GPU    float64 `json:"GpuCount"`
		} `json:"DesktopTypeAttribute"`
	}
	var matches []bundle
	token := ""
	seen := map[string]bool{}
	for page := 0; page < 100; page++ {
		p := map[string]string{"RegionId": r.RegionID, "BundleType": "SYSTEM", "CpuCount": "4", "MemorySize": "8", "OsType": "Windows", "ProtocolType": "ASP", "CheckStock": "true", "MaxResults": "100"}
		if token != "" {
			p["NextToken"] = token
		}
		endpoint := a.desktopEndpoint
		endpoint = regexp.MustCompile(`^(https://ecd\.)[^./]+(\.aliyuncs\.com)`).ReplaceAllString(endpoint, "${1}"+r.RegionID+"${2}")
		body, e := cloudapi.NewClient(endpoint, a.ak, a.sk, a.timeout).DoAdministrativeRPC(call, "DescribeBundles", "2020-09-30", p)
		if e != nil {
			return nil, e
		}
		var reply struct {
			Bundles   *[]bundle `json:"Bundles"`
			NextToken string    `json:"NextToken"`
		}
		if json.Unmarshal(body, &reply) != nil || reply.Bundles == nil {
			return nil, model.NewBusinessError("PROTOCOL_ERROR", "not_started")
		}
		for _, b := range *reply.Bundles {
			image := b.Platform
			if strings.TrimSpace(image) == "" {
				image = b.ImageName
			}
			if b.BundleID != "" && b.BundleType == "SYSTEM" && b.OsType == "Windows" && b.ProtocolType == "ASP" && b.ImageStatus == "Available" && b.StockState == "Sufficient" && b.Attribute.CPU == 4 && b.Attribute.Memory == 8192 && b.Attribute.GPU == 0 && regexp.MustCompile(`(?i)windows\s*server\s*2025`).MatchString(image) {
				matches = append(matches, b)
			}
		}
		if reply.NextToken == "" {
			if len(matches) == 0 {
				return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
			}
			sort.Slice(matches, func(i, j int) bool {
				if (matches[i].Language == "zh-CN") != (matches[j].Language == "zh-CN") {
					return matches[i].Language == "zh-CN"
				}
				return matches[i].BundleID < matches[j].BundleID
			})
			r.BundleID = matches[0].BundleID
			if r.Amount == 0 {
				r.Amount = 1
			}
			if r.PolicyGroupID == "" {
				r.PolicyGroupID = "system-all-enabled-policy"
			}
			return &r, nil
		}
		if seen[reply.NextToken] {
			return nil, model.NewBusinessError("PROTOCOL_ERROR", "not_started")
		}
		seen[reply.NextToken] = true
		token = reply.NextToken
	}
	return nil, model.NewBusinessError("CONFLICT", "not_started")
}
