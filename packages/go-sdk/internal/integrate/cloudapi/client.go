package cloudapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/aliyun/wuying-sdk-go/internal/trace"
	"github.com/aliyun/wuying-sdk-go/model"
)

// Client is the cloud API POP RPC client.
// It uses Alibaba Cloud POP V1 signature for authentication.
type Client struct {
	endpoint        string
	accessKeyID     string
	accessKeySecret string
	httpClient      *http.Client
	logger          *slog.Logger
}

// NewClient creates a new cloud API client with AK/SK authentication.
// NOTE: This is kept public for example code that demonstrates low-level API usage.
func NewClient(endpoint, accessKeyID, accessKeySecret string, timeout time.Duration) *Client {
	return &Client{
		endpoint:        endpoint,
		accessKeyID:     accessKeyID,
		accessKeySecret: accessKeySecret,
		httpClient:      &http.Client{Timeout: timeout},
	}
}

// SetLogger sets the structured logger for API call tracing.
func (c *Client) SetLogger(l *slog.Logger) { c.logger = l }

// doRPC executes a generic POP RPC API call using POST with form-encoded body.
func (c *Client) doRPC(ctx context.Context, action, version string, params map[string]string) ([]byte, error) {
	allParams := PopCommonParams(c.accessKeyID, action, version)

	for k, v := range params {
		allParams[k] = v
	}

	signature := SignRPC("POST", allParams, c.accessKeySecret)
	allParams["Signature"] = signature

	formData := EncodeParams(allParams)
	bodyReader := strings.NewReader(formData)

	req, err := http.NewRequestWithContext(ctx, "POST", c.endpoint, bodyReader)
	if err != nil {
		return nil, fmt.Errorf("cloudapi: build request: %w", err)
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

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("cloudapi: execute request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("cloudapi: read response: %w", err)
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

func parseAPIError(action, version, endpoint string, body []byte, statusCode int) *model.APIError {
	apiErr := &model.APIError{
		StatusCode: statusCode,
		Action:     action,
		Version:    version,
		Endpoint:   endpoint,
		RawBody:    body,
	}
	// HTTP metadata belongs to this transport, not fields in the remote body.
	var remote struct {
		Code      string `json:"Code"`
		Message   string `json:"Message"`
		RequestID string `json:"RequestId"`
	}
	_ = json.Unmarshal(body, &remote)
	apiErr.Code, apiErr.Message, apiErr.RequestID = remote.Code, remote.Message, remote.RequestID
	return apiErr
}
