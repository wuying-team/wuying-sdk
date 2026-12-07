package wuying

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

var desktopActions = map[string]string{"start": "StartDesktops", "stop": "StopDesktops", "reboot": "RebootDesktops", "reset": "RebuildDesktops", "delete": "DeleteDesktops"}

func (c *Client) Start(ctx context.Context, r *model.DesktopOperationRequest) (*model.DesktopOperationResponse, error) {
	return c.desktopOperation(ctx, "start", r)
}
func (c *Client) Stop(ctx context.Context, r *model.DesktopOperationRequest) (*model.DesktopOperationResponse, error) {
	return c.desktopOperation(ctx, "stop", r)
}
func (c *Client) Reboot(ctx context.Context, r *model.DesktopOperationRequest) (*model.DesktopOperationResponse, error) {
	return c.desktopOperation(ctx, "reboot", r)
}
func (c *Client) Reset(ctx context.Context, r *model.DesktopOperationRequest) (*model.DesktopOperationResponse, error) {
	return c.desktopOperation(ctx, "reset", r)
}
func (c *Client) Delete(ctx context.Context, r *model.DesktopOperationRequest) (*model.DesktopOperationResponse, error) {
	return c.desktopOperation(ctx, "delete", r)
}

func desktopParameters(operation string, r *model.DesktopOperationRequest, admin bool) (map[string]string, []string, error) {
	if _, ok := desktopActions[operation]; !ok {
		return nil, nil, adminInvalid()
	}
	if !admin && operation == "delete" {
		return nil, nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	max := 20
	if admin && operation != "reset" {
		max = 100
	}
	if r == nil || !regexp.MustCompile(`^[a-z0-9-]+$`).MatchString(r.RegionID) || len(r.DesktopIDs) < 1 || len(r.DesktopIDs) > max {
		return nil, nil, adminInvalid()
	}
	if admin && r.ClientToken != "" || r.StoppedMode != "" && (!admin || operation != "stop") || r.OSUpdate != nil && operation != "stop" && operation != "reboot" || r.ImageID != "" && operation != "reset" || r.OperateType != "" && operation != "reset" {
		return nil, nil, adminInvalid()
	}
	if r.ClientToken != "" && (!regexp.MustCompile(`^[\x20-\x7e]{1,64}$`).MatchString(r.ClientToken) || strings.TrimSpace(r.ClientToken) == "") {
		return nil, nil, adminInvalid()
	}
	if r.StoppedMode != "" && r.StoppedMode != "StopCharging" && r.StoppedMode != "KeepCharging" || operation == "reset" && (!admin || r.ImageID != "") && strings.TrimSpace(r.ImageID) == "" || r.OperateType != "" && r.OperateType != "replace" {
		return nil, nil, adminInvalid()
	}
	p := map[string]string{"RegionId": r.RegionID}
	ids := append([]string(nil), r.DesktopIDs...)
	seen := map[string]bool{}
	for i, id := range ids {
		if strings.TrimSpace(id) == "" || seen[id] {
			return nil, nil, adminInvalid()
		}
		seen[id] = true
		p["DesktopId."+strconv.Itoa(i+1)] = id
	}
	for key, value := range map[string]string{"ClientToken": r.ClientToken, "StoppedMode": r.StoppedMode, "ImageId": r.ImageID, "OperateType": r.OperateType} {
		if value != "" {
			p[key] = value
		}
	}
	if r.OSUpdate != nil {
		p["OsUpdate"] = strconv.FormatBool(*r.OSUpdate)
	}
	if !admin && p["ClientToken"] == "" {
		p["ClientToken"] = cloudapi.UUIDv4()
	}
	return p, ids, nil
}
func desktopOperationEndpoint(value, region string) (string, error) {
	if !validAdminEndpoint(value) {
		return "", adminInvalid()
	}
	u, _ := url.Parse(value)
	if regexp.MustCompile(`^ecd\.[a-z0-9-]+\.aliyuncs\.com$`).MatchString(u.Hostname()) {
		u.Host = strings.Replace(u.Host, u.Hostname(), "ecd."+region+".aliyuncs.com", 1)
	}
	return u.String(), nil
}
func desktopReceipt(body []byte, operation string, ids []string) (*model.DesktopOperationResponse, error) {
	var raw struct {
		RequestID string `json:"RequestId"`
		Results   []struct {
			DesktopID string `json:"DesktopId"`
			Code      string `json:"Code"`
		} `json:"RebuildResults"`
	}
	if json.Unmarshal(body, &raw) != nil || strings.TrimSpace(raw.RequestID) == "" {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	out := &model.DesktopOperationResponse{RequestID: raw.RequestID}
	if operation == "reset" {
		if len(raw.Results) != len(ids) {
			return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
		selected := map[string]bool{}
		for _, id := range ids {
			selected[id] = true
		}
		for _, row := range raw.Results {
			if !selected[row.DesktopID] || strings.TrimSpace(row.Code) == "" {
				return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
			}
			delete(selected, row.DesktopID)
			out.Results = append(out.Results, model.DesktopOperationItem{DesktopID: row.DesktopID, Code: row.Code, Accepted: row.Code == "Success" || row.Code == "success"})
		}
	}
	return out, nil
}
func (c *Client) desktopOperation(ctx context.Context, operation string, r *model.DesktopOperationRequest) (*model.DesktopOperationResponse, error) {
	c.mu.Lock()
	closed, admin, cloud, service := c.closed, c.administration, c.cloud, c.service
	c.mu.Unlock()
	if closed {
		return nil, model.NewBusinessError("CLIENT_CLOSED", "not_started")
	}
	if ctx == nil {
		return nil, adminInvalid()
	}
	p, ids, err := desktopParameters(operation, r, admin != nil)
	if err != nil {
		return nil, err
	}
	var body []byte
	if admin != nil {
		a, call, done, e := c.admin(ctx)
		if e != nil {
			return nil, e
		}
		defer done()
		endpoint, e := desktopOperationEndpoint(a.desktopEndpoint, p["RegionId"])
		if e != nil {
			return nil, e
		}
		body, err = cloudapi.NewClient(endpoint, a.ak, a.sk, a.timeout).DoAdministrativeRPC(call, desktopActions[operation], "2020-09-30", p)
	} else {
		call, done, e := service.Context(ctx)
		if e != nil {
			return nil, e
		}
		defer done()
		cfg := cloud.Config()
		endpoint, e := desktopOperationEndpoint(cfg.SalesEndpoint(), p["RegionId"])
		if e != nil {
			return nil, e
		}
		credential := cloud.Credential()
		if credential.IsExpired() {
			if e = credential.Refresh(call); e != nil {
				if b, ok := e.(*model.BusinessError); ok && b.Code == "LOGIN_CHALLENGE_REQUIRED" {
					return nil, b
				}
				return nil, model.NewBusinessError("UNAUTHENTICATED", "not_started")
			}
		}
		login, ok := credential.(*auth.AuthCodeCredential)
		if !ok || strings.TrimSpace(login.LoginToken()) == "" || strings.TrimSpace(login.SessionID()) == "" {
			return nil, model.NewBusinessError("UNAUTHENTICATED", "not_started")
		}
		p["ClientId"] = cfg.ClientID()
		p["SessionId"] = login.SessionID()
		p["LoginToken"] = login.LoginToken()
		body, err = cloudapi.NewAnonymousClient(endpoint, cfg.Timeout()).DoResourceOperationRPC(call, desktopActions[operation], "2020-10-02", p)
	}
	if err != nil {
		return nil, err
	}
	return desktopReceipt(body, operation, ids)
}
