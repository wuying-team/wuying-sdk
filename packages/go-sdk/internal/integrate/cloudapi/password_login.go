package cloudapi

import (
	"context"
	"encoding/json"
	"github.com/aliyun/wuying-sdk-go/model"
	"net/url"
	"strings"
)

type PasswordLoginResponse struct {
	SessionID  string  `json:"SessionId"`
	EndUserID  string  `json:"EndUserId"`
	LoginToken string  `json:"LoginToken"`
	NextStage  *string `json:"NextStage"`
}

// PasswordLogin is anonymous HTTPS POST without retries, redirects, body logs or raw errors.
func (c *AnonymousClient) PasswordLogin(ctx context.Context, clientID, organization, username, password, region string) (*PasswordLoginResponse, error) {
	target, err := url.Parse(c.endpoint)
	if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" {
		return nil, model.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	p := map[string]string{"ClientId": clientID, "LoginIdentifier": organization, "EndUserId": username, "Password": password, "CurrentStage": "ADPassword"}
	if region != "" {
		p["RegionId"] = region
	}
	raw, err := c.DoResourceOperationRPC(ctx, "GetLoginToken", "2021-02-20", p)
	if err != nil {
		return nil, model.NewBusinessError("UNAUTHENTICATED", "not_started")
	}
	var reply PasswordLoginResponse
	if json.Unmarshal(raw, &reply) != nil {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	if reply.NextStage != nil && strings.TrimSpace(*reply.NextStage) != "" {
		return nil, model.NewBusinessError("LOGIN_CHALLENGE_REQUIRED", "not_started")
	}
	if strings.TrimSpace(reply.SessionID) == "" || strings.TrimSpace(reply.EndUserID) == "" || strings.TrimSpace(reply.LoginToken) == "" {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	return &reply, nil
}
