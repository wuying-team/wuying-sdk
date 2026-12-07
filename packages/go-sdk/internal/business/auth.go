package business

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Authentication struct {
	mu         sync.Mutex
	Credential *auth.AuthCodeCredential
	api        *cloudapi.AnonymousClient
	cfg        config.Config
	owner      string
	invalid    bool
}

func NewAuthentication(c *auth.AuthCodeCredential, cfg config.Config) *Authentication {
	return &Authentication{Credential: c, api: cloudapi.NewAnonymousClient(cfg.AppStreamEndpoint(), cfg.Timeout()), cfg: cfg}
}
func failure(code string) error { return m.NewBusinessError(code, "not_started") }
func decode(raw []byte, v any) error {
	d := json.NewDecoder(strings.NewReader(string(raw)))
	d.UseNumber()
	if err := d.Decode(v); err != nil {
		return err
	}
	var extra any
	if err := d.Decode(&extra); err != io.EOF {
		return failure("PROTOCOL_ERROR")
	}
	return nil
}
func text(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	if n, ok := v.(json.Number); ok {
		return string(n)
	}
	return ""
}
func obj(v any) map[string]any {
	if o, ok := v.(map[string]any); ok {
		return o
	}
	return map[string]any{}
}
func array(v any) []any {
	if a, ok := v.([]any); ok {
		return a
	}
	return nil
}
func (a *Authentication) login(ctx context.Context) error {
	if a.invalid {
		return failure("UNAUTHENTICATED")
	}
	if a.Credential.IsExpired() {
		if err := a.Credential.Refresh(ctx); err != nil {
			if b, ok := err.(*m.BusinessError); ok && b.Code == "LOGIN_CHALLENGE_REQUIRED" {
				return b
			}
			return failure("UNAUTHENTICATED")
		}
	}
	return nil
}
func (a *Authentication) GetCredential(ctx context.Context) (sdk.Credential, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.login(ctx); err != nil {
		return sdk.Credential{}, err
	}
	res, err := a.api.ConsumerUserGetExtToken(ctx, &cloudapi.ConsumerUserGetExtTokenReq{SessionId: a.Credential.SessionID(), LoginToken: a.Credential.LoginToken(), ClientId: a.cfg.ClientID(), ClientType: "1", LoginRegionId: a.Credential.LoginRegionID()})
	if err != nil {
		return sdk.Credential{}, cloudapi.ReadError(err)
	}
	if res.TokenInfo == nil {
		return sdk.Credential{}, failure("PROTOCOL_ERROR")
	}
	t := res.TokenInfo
	if t.Token == "" || t.ImUserId == "" || !secureURL(t.ImWssEndpoint, "wss") {
		return sdk.Credential{}, failure("PROTOCOL_ERROR")
	}
	if a.owner != "" && a.owner != t.ImUserId {
		a.invalid = true
		return sdk.Credential{}, failure("UNAUTHENTICATED")
	}
	a.owner = t.ImUserId
	return sdk.Credential{UserID: t.ImUserId, Token: t.Token}, nil
}
func secureURL(raw, scheme string) bool {
	u, e := url.Parse(raw)
	return e == nil && u.Scheme == scheme && u.Host != "" && u.User == nil && u.RawQuery == "" && u.Fragment == ""
}
func (a *Authentication) call(ctx context.Context, action string, p map[string]string) (map[string]any, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.login(ctx); err != nil {
		return nil, err
	}
	p["LoginToken"] = a.Credential.LoginToken()
	p["SessionId"] = a.Credential.SessionID()
	p["ClientId"] = a.cfg.ClientID()
	if region := a.Credential.LoginRegionID(); region != "" {
		p["LoginRegionId"] = region
	}
	var raw []byte
	var err error
	if action == "GetRuntimeData" {
		q := map[string]string{}
		for _, k := range []string{"RuntimeId", "DataType", "MaxSchemaVersion"} {
			q[k] = p[k]
			delete(p, k)
		}
		raw, err = a.api.CallRuntimeData(ctx, q, p)
	} else {
		raw, err = a.api.Call(ctx, action, "2021-09-03", p)
	}
	if err != nil {
		return nil, cloudapi.ReadError(err)
	}
	var out map[string]any
	if decode(raw, &out) != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	return out, nil
}
func (a *Authentication) gateway(ctx context.Context) (sdk.Credential, string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.login(ctx); err != nil {
		return sdk.Credential{}, "", err
	}
	res, e := a.api.ConsumerUserGetExtToken(ctx, &cloudapi.ConsumerUserGetExtTokenReq{SessionId: a.Credential.SessionID(), LoginToken: a.Credential.LoginToken(), ClientId: a.cfg.ClientID(), ClientType: "1", LoginRegionId: a.Credential.LoginRegionID()})
	if e != nil {
		return sdk.Credential{}, "", cloudapi.ReadError(e)
	}
	if res.TokenInfo == nil {
		return sdk.Credential{}, "", failure("PROTOCOL_ERROR")
	}
	t := res.TokenInfo
	if !secureURL(t.ImWssEndpoint, "wss") || t.Token == "" || t.ImUserId == "" {
		return sdk.Credential{}, "", failure("PROTOCOL_ERROR")
	}
	if a.owner != "" && a.owner != t.ImUserId {
		a.invalid = true
		return sdk.Credential{}, "", failure("UNAUTHENTICATED")
	}
	a.owner = t.ImUserId
	u, _ := url.Parse(t.ImWssEndpoint)
	return sdk.Credential{UserID: t.ImUserId, Token: t.Token}, "https://" + u.Host, nil
}
func loginExpiry() time.Time { return time.Now().Add(30 * time.Minute) }

func (a *Authentication) SetRegion(region string) { a.Credential.SetLoginRegionID(region) }

func (a *Authentication) ResourceCall(ctx context.Context, kind, region, action, version string, p map[string]string) (map[string]any, error) {
	if ctx == nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	if ctx.Err() != nil {
		return nil, contextError(ctx.Err(), false)
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if ctx.Err() != nil {
		return nil, contextError(ctx.Err(), false)
	}
	if e := a.login(ctx); e != nil {
		return nil, e
	}
	endpoint := a.cfg.SalesEndpoint()
	if kind == "knowledge" {
		endpoint = a.cfg.SkillMgmtEndpoint()
	} else if region != "" {
		for _, r := range region {
			if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
				return nil, failure("INVALID_ARGUMENT")
			}
		}
		endpoint = resourceSalesEndpoint(endpoint, region)
	}
	p["LoginToken"] = a.Credential.LoginToken()
	p["SessionId"] = a.Credential.SessionID()
	p["ClientId"] = a.cfg.ClientID()
	target, endpointErr := url.Parse(endpoint)
	if endpointErr != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") {
		return nil, failure("INVALID_ARGUMENT")
	}
	api := cloudapi.NewAnonymousClient(endpoint, a.cfg.Timeout())
	if ctx.Err() != nil {
		return nil, contextError(ctx.Err(), false)
	}
	raw, e := api.Call(ctx, action, version, p)
	if e != nil {
		if kind == "drive" && action == "DeleteWyDriveFile" || knowledgeDownloadMutation(kind, action) {
			result := resourceDeleteError(e)
			if knowledgeDownloadMutation(kind, action) && a.knowledgeReceiptSecret(result.TraceID) {
				result.TraceID = ""
			}
			return nil, result
		}
		return nil, failure("BUSINESS_REJECTED")
	}
	var body map[string]any
	if decode(raw, &body) != nil || ((kind == "drive" && action == "DeleteWyDriveFile" || knowledgeDownloadMutation(kind, action)) && body == nil) {
		if kind == "drive" && action == "DeleteWyDriveFile" || knowledgeDownloadMutation(kind, action) {
			return nil, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
		return nil, failure("PROTOCOL_ERROR")
	}
	if kind == "knowledge" && action == "AnonymousInitKnowledgeFileDownloadTasks" {
		for _, item := range CloudList(body, "Tasks") {
			if task, ok := item.(map[string]any); ok {
				if id, ok := task["TaskId"].(string); ok && a.knowledgeReceiptSecret(id) {
					return nil, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
				}
			}
		}
	}
	return body, nil
}

// These two task writes share the existing dispatched-write error contract.
// Knowledge queries and all other resource actions keep their existing behavior.
func knowledgeDownloadMutation(kind, action string) bool {
	return kind == "knowledge" && (action == "AnonymousInitKnowledgeFileDownloadTasks" || action == "AnonymousStartKnowledgeFileDownloadTasks")
}

// Consumes this original authentication owner; never copies credentials into
// another cache or exposes a reflected credential as task/trace metadata.
func (a *Authentication) knowledgeReceiptSecret(value string) bool {
	for _, secret := range []string{a.Credential.LoginToken(), a.Credential.SessionID()} {
		if secret != "" && strings.Contains(value, secret) {
			return true
		}
	}
	return false
}

var defaultResourceSalesHost = regexp.MustCompile(`^ecd\.[a-z0-9-]+\.aliyuncs\.com$`)
var resourceDiagnosticID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

// Only the standard regional host follows RegionID; explicit pre/custom URL
// owners retain their scheme, host, path and query. No retry or fallback route.
func resourceSalesEndpoint(configured, region string) string {
	if region == "" {
		return configured
	}
	u, e := url.Parse(configured)
	if e != nil || u.User != nil || !defaultResourceSalesHost.MatchString(u.Hostname()) {
		return configured
	}
	port := u.Port()
	u.Scheme = "https"
	u.Host = "ecd." + region + ".aliyuncs.com"
	if port != "" {
		u.Host += ":" + port
	}
	return u.String()
}

// A failed dispatched resource write is uncertain unless a known request/auth rejection
// is explicitly returned as a structured 4xx response. Confirmed error is not
// an absence/no-side-effects proof and never grants write replay.
func resourceDeleteError(err error) *m.BusinessError {
	result := m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	if errors.Is(err, context.DeadlineExceeded) {
		result.Code = "TIMEOUT"
	} else if errors.Is(err, context.Canceled) {
		result.Code = "CANCELLED"
	}
	var api *m.APIError
	if errors.As(err, &api) {
		if resourceDiagnosticID.MatchString(api.RequestID) {
			result.TraceID = api.RequestID
		}
		rejected := api.Code == "InvalidParameter" || api.Code == "MissingParameter" || api.Code == "Forbidden" || api.Code == "Unauthorized" || api.Code == "NOT_LOGIN"
		if api.StatusCode >= 400 && api.StatusCode < 500 && api.StatusCode != 408 && api.StatusCode != 429 && rejected {
			result.Code = "BUSINESS_REJECTED"
			result.Outcome = "confirmed"
		}
	}
	return result
}
