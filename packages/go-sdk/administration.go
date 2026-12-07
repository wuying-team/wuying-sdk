package wuying

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

type administration struct {
	ak, sk, authEndpoint, desktopEndpoint string
	timeout                               time.Duration
	life                                  context.Context
	cancel                                context.CancelFunc
	events                                desktopEvents
}

func (o ClientOptions) String() string   { return "ClientOptions[redacted]" }
func (o ClientOptions) GoString() string { return o.String() }

func adminInvalid() error { return model.NewBusinessError("INVALID_ARGUMENT", "not_started") }
func validAdminEndpoint(s string) bool {
	u, err := url.Parse(s)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")
}
func newAdministration(o ClientOptions, cfg config.Config) (*administration, error) {
	if !validAdminEndpoint(cfg.AppStreamEndpoint()) || !validAdminEndpoint(cfg.SalesEndpoint()) {
		return nil, adminInvalid()
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &administration{ak: o.AccessKeyID, sk: o.AccessKeySecret, authEndpoint: cfg.AppStreamEndpoint(), desktopEndpoint: cfg.SalesEndpoint(), timeout: cfg.Timeout(), life: ctx, cancel: cancel}, nil
}
func (c *Client) admin(ctx context.Context) (*administration, context.Context, func(), error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, nil, nil, model.NewBusinessError("CLIENT_CLOSED", "not_started")
	}
	if ctx == nil {
		return nil, nil, nil, adminInvalid()
	}
	if c.administration == nil {
		return nil, nil, nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, nil, err
	}
	a := c.administration
	child, cancel := context.WithTimeout(ctx, a.timeout)
	stop := context.AfterFunc(a.life, cancel)
	return a, child, func() { stop(); cancel() }, nil
}

// createDesktops makes one signed request. Unknown outcomes are never retried.
func (c *Client) createDesktops(ctx context.Context, r *model.CreateDesktopsRequest) (*model.CreateDesktopsResponse, error) {
	a, call, done, err := c.admin(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	if r == nil || !regexp.MustCompile(`^[a-z0-9-]+$`).MatchString(r.RegionID) || strings.TrimSpace(r.OfficeSiteID) == "" || strings.TrimSpace(r.BundleID) == "" || r.Amount < 0 || r.Amount > 300 || len(r.EndUserIDs) > 100 || r.Period < 0 {
		return nil, adminInvalid()
	}
	if r.ChargeType != "" && r.ChargeType != "PostPaid" && r.ChargeType != "PrePaid" || r.UserAssignMode != "" && r.UserAssignMode != "ALL" && r.UserAssignMode != "PER_USER" || r.PeriodUnit != "" && r.PeriodUnit != "Month" && r.PeriodUnit != "Year" || r.ChargeType == "PrePaid" && r.Period == 0 {
		return nil, adminInvalid()
	}
	p := map[string]string{"RegionId": r.RegionID, "OfficeSiteId": r.OfficeSiteID, "BundleId": r.BundleID}
	for k, v := range map[string]string{"PolicyGroupId": r.PolicyGroupID, "DesktopName": r.DesktopName, "UserAssignMode": r.UserAssignMode, "ChargeType": r.ChargeType, "PeriodUnit": r.PeriodUnit} {
		if v != "" {
			p[k] = v
		}
	}
	if r.Amount != 0 {
		p["Amount"] = strconv.Itoa(r.Amount)
	}
	if r.Period != 0 {
		p["Period"] = strconv.Itoa(r.Period)
	}
	if r.AutoPay != nil {
		p["AutoPay"] = strconv.FormatBool(*r.AutoPay)
	}
	if r.AutoRenew != nil {
		p["AutoRenew"] = strconv.FormatBool(*r.AutoRenew)
	}
	for i, u := range r.EndUserIDs {
		if strings.TrimSpace(u) == "" {
			return nil, adminInvalid()
		}
		p["EndUserId."+strconv.Itoa(i+1)] = u
	}
	endpoint := a.desktopEndpoint
	u, _ := url.Parse(endpoint)
	if regexp.MustCompile(`^ecd\.[a-z0-9-]+\.aliyuncs\.com$`).MatchString(u.Hostname()) {
		u.Host = "ecd." + r.RegionID + ".aliyuncs.com"
		endpoint = u.String()
	}
	body, err := cloudapi.NewClient(endpoint, a.ak, a.sk, a.timeout).DoAdministrativeRPC(call, "CreateDesktops", "2020-09-30", p)
	if err != nil {
		return nil, err
	}
	var out model.CreateDesktopsResponse
	if json.Unmarshal(body, &out) != nil || len(out.DesktopIDs) == 0 && strings.TrimSpace(out.OrderID) == "" {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	if out.DesktopIDs == nil {
		out.DesktopIDs = []string{}
	}
	for _, id := range out.DesktopIDs {
		if strings.TrimSpace(id) == "" {
			return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
	}
	return &out, nil
}

// GetAuthCode issues a user authorization code through this same AK/SK Client.
func (c *Client) GetAuthCode(ctx context.Context, r *model.GetAuthCodeRequest) (*model.GetAuthCodeResponse, error) {
	a, call, done, err := c.admin(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	if r == nil || strings.TrimSpace(r.EndUserID) == "" && strings.TrimSpace(r.ExternalUserID) == "" {
		return nil, adminInvalid()
	}
	tokenType := r.TokenType
	if tokenType == "" {
		tokenType = "LoginToken"
	}
	p := map[string]string{"TokenType": tokenType}
	for k, v := range map[string]string{"EndUserId": r.EndUserID, "ExternalUserId": r.ExternalUserID, "Policy": r.Policy} {
		if v != "" {
			p[k] = v
		}
	}
	if r.AutoCreateUser {
		p["AutoCreateUser"] = "true"
	}
	body, err := cloudapi.NewClient(a.authEndpoint, a.ak, a.sk, a.timeout).DoAdministrativeRPC(call, "GetAuthCode", "2021-02-18", p)
	if err != nil {
		return nil, err
	}
	var out struct {
		RequestID string `json:"RequestId"`
		AuthModel *struct {
			AuthCode string `json:"AuthCode"`
		} `json:"AuthModel"`
	}
	if json.Unmarshal(body, &out) != nil || out.AuthModel == nil || strings.TrimSpace(out.AuthModel.AuthCode) == "" {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	return &model.GetAuthCodeResponse{AuthCode: out.AuthModel.AuthCode, RequestID: out.RequestID}, nil
}
