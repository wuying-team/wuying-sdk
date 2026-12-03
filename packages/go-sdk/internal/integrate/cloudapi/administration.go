package cloudapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/aliyun/wuying-sdk-go/model"
)

// DoAdministrativeRPC is the bounded, non-retrying signed transport used by the root Client.
// Unlike the legacy low-level helper, failures never expose a remote body or credentials.
func (c *Client) DoAdministrativeRPC(ctx context.Context, action, version string, p map[string]string) ([]byte, error) {
	params := PopCommonParams(c.accessKeyID, action, version)
	for k, v := range p {
		params[k] = v
	}
	params["Signature"] = SignRPC("POST", params, c.accessKeySecret)
	return doResourceOperationRPC(ctx, c.httpClient, c.endpoint, params)
}

// DoResourceOperationRPC consumes user credentials supplied by their existing owner.
// It shares the bounded one-shot transport with signed administrator operations.
func (c *AnonymousClient) DoResourceOperationRPC(ctx context.Context, action, version string, p map[string]string) ([]byte, error) {
	return c.resourceOperationRPC(ctx, action, version, p, nil)
}

// Optional validation belongs to the calling protocol; the bounded, one-shot
// HTTP transport and the default policy for existing callers stay unchanged.
func (c *AnonymousClient) resourceOperationRPC(ctx context.Context, action, version string, p map[string]string, validate func(int, []byte) error) ([]byte, error) {
	params := map[string]string{"Action": action, "Version": version, "Format": "JSON", "SignatureNonce": UUIDv4(), "Timestamp": CurrentTimestamp()}
	for key, value := range p {
		params[key] = value
	}
	return doResourceOperationRPCWithValidation(ctx, c.httpClient, c.endpoint, params, validate)
}
func doResourceOperationRPC(ctx context.Context, httpClient *http.Client, endpoint string, params map[string]string) ([]byte, error) {
	return doResourceOperationRPCWithValidation(ctx, httpClient, endpoint, params, nil)
}
func doResourceOperationRPCWithValidation(ctx context.Context, httpClient *http.Client, endpoint string, params map[string]string, validate func(int, []byte) error) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(EncodeParams(params)))
	if err != nil {
		return nil, model.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	client := *httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return nil, model.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1024*1024+1))
	if err != nil || len(body) > 1024*1024 {
		return nil, model.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	if validate != nil {
		if err := validate(resp.StatusCode, body); err != nil {
			return nil, err
		}
		return body, nil
	}
	var envelope struct {
		Code    string `json:"Code"`
		Success *bool  `json:"Success"`
	}
	if json.Unmarshal(body, &envelope) != nil {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	// An intermediary timeout/server failure may arrive after the write committed.
	if resp.StatusCode >= 500 || resp.StatusCode == 408 || resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return nil, model.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || envelope.Success != nil && !*envelope.Success || envelope.Code != "" && envelope.Code != "Success" && envelope.Code != "200" {
		return nil, model.NewBusinessError("BUSINESS_REJECTED", "confirmed")
	}
	return body, nil
}
