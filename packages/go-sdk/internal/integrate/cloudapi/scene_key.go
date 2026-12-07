package cloudapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/aliyun/wuying-sdk-go/model"
)

var sceneKeyRegion = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}$`)

// ValidateSceneKeyInput checks the resource coordinates before any credential or network work.
func ValidateSceneKeyInput(desktop, region, scene string) bool {
	if strings.TrimSpace(desktop) == "" || !sceneKeyRegion.MatchString(region) || len(utf16.Encode([]rune(scene))) > 128 || strings.TrimSpace(scene) != scene {
		return false
	}
	return strings.IndexFunc(scene, unicode.IsControl) < 0
}

// GenerateSceneKey issues once through the existing bounded resource-operation transport.
// Unknown outcomes are never retried, and raw replies do not enter errors or logs.
func (c *AnonymousClient) GenerateSceneKey(ctx context.Context, region, desktop, scene, clientID, login, session, loginRegion string) (*model.GenerateSceneKeyResponse, error) {
	if ctx == nil || !ValidateSceneKeyInput(desktop, region, scene) || clientID == "" || login == "" {
		return nil, model.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	if ctx.Err() != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return nil, model.NewBusinessError("TIMEOUT", "not_started")
		}
		return nil, model.NewBusinessError("CANCELLED", "not_started")
	}
	if scene == "" {
		scene = "AgentGateway"
	}
	p := map[string]string{"RegionId": region, "DesktopId": desktop, "Scene": scene, "ClientId": clientID, "LoginToken": login}
	if session != "" {
		p["SessionId"] = session
	}
	if loginRegion != "" {
		p["LoginRegionId"] = loginRegion
	}
	raw, err := c.resourceOperationRPC(ctx, "GenerateSceneKey", "2020-10-02", p, func(status int, body []byte) error {
		return validateSceneKeyEnvelope(status, body, login, session)
	})
	if err != nil {
		if ctx.Err() == context.Canceled {
			return nil, model.NewBusinessError("CANCELLED", "unknown")
		}
		if ctx.Err() == context.DeadlineExceeded {
			return nil, model.NewBusinessError("TIMEOUT", "unknown")
		}
		return nil, err
	}
	var reply struct {
		RequestID  string `json:"RequestId"`
		BaseURL    string `json:"BaseUrl"`
		Key        string `json:"Key"`
		ExpireTime string `json:"ExpireTime"`
	}
	bad := func() (*model.GenerateSceneKeyResponse, error) {
		return nil, model.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	if json.Unmarshal(raw, &reply) != nil {
		return bad()
	}
	for _, value := range []string{reply.RequestID, reply.Key} {
		if !validSceneKeyReceipt(value, login, session) {
			return bad()
		}
	}
	base := strings.TrimSpace(reply.BaseURL)
	if base == "" || len(reply.BaseURL) > 8192 || strings.IndexFunc(reply.BaseURL, unicode.IsControl) >= 0 {
		return bad()
	}
	if !strings.Contains(base, "://") {
		base = "https://" + base
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return bad()
	}
	expiry := strings.TrimSpace(reply.ExpireTime)
	if expiry != "" {
		if _, err := time.Parse(time.RFC3339Nano, expiry); err != nil {
			return bad()
		}
	}
	return &model.GenerateSceneKeyResponse{RequestID: reply.RequestID, BaseURL: base, Key: reply.Key, ExpireTime: expiry}, nil
}

func validSceneKeyReceipt(value, login, session string) bool {
	return strings.TrimSpace(value) != "" && len(value) <= 512 && strings.IndexFunc(value, unicode.IsControl) < 0 &&
		(login == "" || !strings.Contains(value, login)) && (session == "" || !strings.Contains(value, session))
}

func validateSceneKeyEnvelope(status int, raw []byte, login, session string) error {
	unknown := func() error { return model.NewBusinessError("OUTCOME_UNKNOWN", "unknown") }
	var envelope map[string]any
	if !utf8.Valid(raw) || json.Unmarshal(raw, &envelope) != nil || envelope == nil {
		return unknown()
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		id, _ := envelope["RequestId"].(string)
		code, _ := envelope["Code"].(string)
		if status >= 400 && status < 500 && status != 408 && status != 429 && validSceneKeyReceipt(id, login, session) {
			if code == "Service.NotSupport" {
				return model.NewBusinessError("UNSUPPORTED", "confirmed")
			}
			switch code {
			case "InvalidParameter", "MissingParameter", "Forbidden", "Unauthorized", "NOT_LOGIN":
				return model.NewBusinessError("BUSINESS_REJECTED", "confirmed")
			}
		}
		return unknown()
	}
	if code, present := envelope["Code"]; present {
		text, ok := code.(string)
		if !ok || text != "" && text != "Success" && text != "200" {
			return unknown()
		}
	}
	if success, present := envelope["Success"]; present && success != true {
		return unknown()
	}
	return nil
}
