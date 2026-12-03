package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/trace"
	"github.com/aliyun/wuying-sdk-go/model"
)

// AnonymousClient is a cloud API client for anonymous APIs (no AK/SK signing).
// Used for APIs like GetStsToken that don't require authentication.
type AnonymousClient struct {
	endpoint   string
	httpClient *http.Client
	logger     *slog.Logger
}

// NewAnonymousClient creates a new anonymous cloud API client.
// NOTE: This is kept public for example code that demonstrates low-level API usage.
func NewAnonymousClient(endpoint string, timeout time.Duration) *AnonymousClient {
	return &AnonymousClient{
		endpoint:   endpoint,
		httpClient: &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}
}

// SetLogger sets the structured logger for API call tracing.
func (c *AnonymousClient) SetLogger(l *slog.Logger) { c.logger = l }

// doAnonymousRPC executes a POP RPC API call without AK/SK signing.
func (c *AnonymousClient) doAnonymousRPC(ctx context.Context, action, version string, params map[string]string) ([]byte, error) {
	fota := action == "ApproveFotaUpdate"
	if fota && (ctx == nil || ctx.Err() != nil) {
		return nil, fotaTransportFailure(ctx, false)
	}
	allParams := map[string]string{
		"Action":           action,
		"Version":          version,
		"Format":           "JSON",
		"SignatureMethod":  "HMAC-SHA1",
		"SignatureVersion": "1.0",
		"SignatureNonce":   UUIDv4(),
		"Timestamp":        CurrentTimestamp(),
	}

	for k, v := range params {
		allParams[k] = v
	}

	formData := EncodeParams(allParams)
	bodyReader := strings.NewReader(formData)

	req, err := http.NewRequestWithContext(ctx, "POST", c.endpoint, bodyReader)
	if err != nil {
		if fota {
			return nil, model.NewBusinessError("INVALID_ARGUMENT", "not_started")
		}
		return nil, fmt.Errorf("cloudapi: build anonymous request: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "wuying-sdk-go/0.1.0")
	if tid := trace.FromContext(ctx); tid != "" {
		req.Header.Set("X-Trace-Id", tid)
	}

	if c.logger != nil {
		c.logger.Info("api call", "action", action, "version", version, "endpoint", c.endpoint)
	}

	if fota && ctx.Err() != nil {
		return nil, fotaTransportFailure(ctx, false)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		if fota {
			return nil, fotaTransportFailure(ctx, true)
		}
		return nil, fmt.Errorf("cloudapi: execute anonymous request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxReadBody+1))
	if err != nil {
		if fota {
			return nil, fotaTransportFailure(ctx, true)
		}
		return nil, fmt.Errorf("cloudapi: read response: %w", err)
	}
	if fota {
		if err := validateFotaReply(body, resp.StatusCode, params); err != nil {
			return nil, err
		}
		return body, nil
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		apiErr := parseAPIError(action, version, c.endpoint, body, resp.StatusCode)
		if c.logger != nil {
			if resp.StatusCode >= 500 {
				c.logger.Error("api error", "action", action, "status", resp.StatusCode, "code", apiErr.Code, "message", apiErr.Message, "request_id", apiErr.RequestID)
			} else {
				c.logger.Warn("api error", "action", action, "status", resp.StatusCode, "code", apiErr.Code, "message", apiErr.Message, "request_id", apiErr.RequestID)
			}
		}
		return nil, apiErr
	}

	if c.logger != nil {
		var respData map[string]interface{}
		requestID := ""
		if err := json.Unmarshal(body, &respData); err == nil {
			if rid, ok := respData["RequestId"].(string); ok {
				requestID = rid
			}
		}
		c.logger.Info("api success", "action", action, "status", resp.StatusCode, "size", len(body), "request_id", requestID)
	}

	return body, nil
}

func (c *AnonymousClient) Call(ctx context.Context, action, version string, params map[string]string) ([]byte, error) {
	return c.doAnonymousRPC(ctx, action, version, params)
}

// CallRuntimeData keeps routing fields in the query and credentials in the body,
// matching the current JS RuntimeData POP transport.
func (c *AnonymousClient) CallRuntimeData(ctx context.Context, query, credentials map[string]string) ([]byte, error) {
	target, err := url.Parse(c.endpoint)
	if err != nil {
		return nil, err
	}
	q := target.Query()
	q.Set("Action", "GetRuntimeData")
	q.Set("Version", "2021-09-03")
	q.Set("Format", "JSON")
	q.Set("Timestamp", CurrentTimestamp())
	q.Set("SignatureNonce", UUIDv4())
	for k, v := range query {
		q.Set(k, v)
	}
	target.RawQuery = q.Encode()
	form := url.Values{}
	for k, v := range credentials {
		form.Set(k, v)
	}
	req, err := http.NewRequestWithContext(ctx, "POST", target.String(), strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("runtime request failed: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxReadBody+1))
	if err != nil {
		return nil, fmt.Errorf("runtime response read failed: %w", err)
	}
	if len(raw) > maxReadBody {
		return nil, readProtocolError()
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, parseAPIError("GetRuntimeData", "2021-09-03", c.endpoint, raw, resp.StatusCode)
	}
	if err := validateReadBody("GetRuntimeData", "2021-09-03", c.endpoint, raw, resp.StatusCode); err != nil {
		return nil, err
	}

	return raw, nil
}
