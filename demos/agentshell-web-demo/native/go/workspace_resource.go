package business

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	m "github.com/aliyun/wuying-sdk-go/model"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

func nativeResourceURL(base string) (*url.URL, error) {
	if !strings.Contains(base, "://") {
		base = "https://" + base
	}
	u, e := url.Parse(base)
	if e != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	if u.Scheme == "wss" {
		u.Scheme = "https"
	}
	ip := net.ParseIP(u.Hostname())
	if u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.Contains(u.Hostname(), ".") || u.Hostname() == "localhost" || ip != nil && (ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()) {
		return nil, failure("PROTOCOL_ERROR")
	}
	return u, nil
}
func (s *Service) nativeWorkspaceResource(ctx context.Context, r m.NativeContractRequest) (any, error) {
	if !validNativeConversation(r) {
		return nil, failure("INVALID_ARGUMENT")
	}
	s.mu.Lock()
	if s.nativeResourceReads >= 8 {
		s.mu.Unlock()
		return nil, failure("CONFLICT")
	}
	s.nativeResourceReads++
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.nativeResourceReads--; s.mu.Unlock() }()
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	binding, e := s.ResolveConversationRead(ctx, m.ConversationReadQuery{ConversationID: r.ConversationID})
	if e != nil {
		return nil, e
	}
	if binding.RuntimeID != r.RuntimeID {
		return nil, failure("FORBIDDEN")
	}
	var resource map[string]any
	for page := 1; page <= 100; page++ {
		raw, e := s.auth.call(ctx, "ListAgentInstances", map[string]string{"AgentPlatform": "ENTERPRISE_AGENTIC_COMPUTER", "PageNumber": fmt.Sprint(page), "PageSize": "100"})
		if e != nil {
			return nil, e
		}
		rows, ok := raw["Data"].([]any)
		if !ok {
			return nil, failure("PROTOCOL_ERROR")
		}
		for _, v := range rows {
			row := obj(v)
			if row["RuntimeId"] == r.RuntimeID {
				if resource != nil {
					return nil, failure("FORBIDDEN")
				}
				resource = row
			}
		}
		if len(rows) < 100 {
			break
		}
		if page == 100 {
			return nil, failure("UNSUPPORTED")
		}
	}
	if resource == nil {
		return nil, failure("FORBIDDEN")
	}
	info := obj(resource["RuntimeResourceInfo"])
	desktop, region := text(info["ResourceId"]), text(resource["RegionId"])
	if desktop == "" || !regexp.MustCompile(`^[a-z0-9-]{1,64}$`).MatchString(region) || info["ResourceStatus"] != nil && info["ResourceStatus"] != "Running" {
		return nil, failure("RUNTIME_OFFLINE")
	}
	s.auth.mu.Lock()
	revisionToken := s.auth.Credential.LoginToken()
	revisionSession := s.auth.Credential.SessionID()
	s.auth.mu.Unlock()
	ticket, e := s.auth.ResourceCall(ctx, "drive", region, "GenerateSceneKey", "2020-10-02", map[string]string{"RegionId": region, "DesktopId": desktop, "Scene": "AgentGateway"})
	if e != nil {
		return nil, e
	}
	u, e := nativeResourceURL(text(ticket["BaseUrl"]))
	if e != nil {
		return nil, e
	}
	key := text(ticket["Key"])
	if key == "" || len(key) > 8192 || strings.ContainsAny(key, "\r\n\x00 ") {
		return nil, failure("PROTOCOL_ERROR")
	}
	p := r.Params
	operation := text(p["operation"])
	method := "GET"
	route := "/files/v1/" + operation
	var body []byte
	if r.Kind == "remotePreview" {
		id := text(p["previewSessionId"])
		if operation == "create" {
			method = "POST"
			payload := map[string]any{"sessionId": r.ConversationID, "mode": "auto", "clientCapabilities": map[string]any{"rangeAsset": true, "webSession": true, "pageSet": false}}
			if p["attachmentId"] != nil {
				route = "/preview/v1/attachment-sessions"
				payload["conversationId"] = r.ConversationID
				payload["attachmentId"] = p["attachmentId"]
			} else {
				route = "/preview/v1/sessions"
				payload["path"] = p["relativePath"]
			}
			body, _ = json.Marshal(payload)
		} else {
			if !regexp.MustCompile(`^[a-fA-F0-9]{32}$`).MatchString(id) {
				return nil, failure("INVALID_ARGUMENT")
			}
			route = "/preview/v1/sessions/" + id
			switch operation {
			case "read":
				route += "/" + text(p["resourcePath"])
			case "touch":
				method = "POST"
				route += "/touch"
			case "manifest":
				route += "/manifest"
			case "release":
				method = "DELETE"
			default:
				return nil, failure("INVALID_ARGUMENT")
			}
		}
	} else if operation != "tree" && operation != "preview" && operation != "search" && operation != "download" {
		return nil, failure("INVALID_ARGUMENT")
	}
	rel, e := url.Parse(route)
	if e != nil || rel.IsAbs() || strings.Contains(rel.Path, "..") || strings.Contains(rel.Path, "\\") {
		return nil, failure("INVALID_ARGUMENT")
	}
	u.Path = strings.TrimRight(u.Path, "/") + rel.Path
	u.RawQuery = rel.RawQuery
	q := u.Query()
	q.Set("sessionId", r.ConversationID)
	for k, v := range obj(p["parameters"]) {
		q.Set(k, fmt.Sprint(v))
	}
	u.RawQuery = q.Encode()
	request, e := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if e != nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	request.Header.Set("Authorization", "Bearer "+key)
	request.Header.Set("Accept", "application/json")
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	rangeValue := obj(p["range"])
	if len(rangeValue) > 0 {
		request.Header.Set("Range", "bytes="+fmt.Sprint(rangeValue["begin"])+"-"+fmt.Sprint(int64Number(rangeValue["end"])-1))
	}
	response, e := (&http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}).Do(request)
	if e != nil {
		return nil, failure("RUNTIME_OFFLINE")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		code := "BUSINESS_REJECTED"
		if response.StatusCode == 401 || response.StatusCode == 403 {
			code = "FORBIDDEN"
		}
		if response.StatusCode == 404 {
			code = "NOT_FOUND"
		}
		return nil, failure(code)
	}
	s.auth.mu.Lock()
	same := !s.auth.invalid && s.auth.Credential.LoginToken() == revisionToken && s.auth.Credential.SessionID() == revisionSession
	s.auth.mu.Unlock()
	if !same {
		return nil, failure("FORBIDDEN")
	}
	if operation == "release" {
		return map[string]any{"released": true}, nil
	}
	raw, e := io.ReadAll(io.LimitReader(response.Body, 16*1024*1024+1))
	if e != nil || len(raw) > 16*1024*1024 {
		return nil, failure("UNSUPPORTED")
	}
	s.auth.mu.Lock()
	same = !s.auth.invalid && s.auth.Credential.LoginToken() == revisionToken && s.auth.Credential.SessionID() == revisionSession
	s.auth.mu.Unlock()
	if !same {
		return nil, failure("FORBIDDEN")
	}
	if operation == "download" || r.Kind == "remotePreview" && operation == "read" {
		headers := map[string]string{}
		for _, name := range []string{"content-type", "content-range", "accept-ranges", "etag", "last-modified", "content-security-policy", "x-preview-source-version", "x-content-type-options", "referrer-policy"} {
			if v := response.Header.Get(name); v != "" {
				headers[name] = v
			}
		}
		value := map[string]any{"bytes": raw, "status": response.StatusCode, "mimeType": response.Header.Get("Content-Type"), "headers": headers}

		if r.Kind == "remotePreview" && text(p["resourcePath"]) == "asset" && headers["x-preview-source-version"] == "" {
			clone := r
			clone.Params = map[string]any{"operation": "manifest", "previewSessionId": p["previewSessionId"]}
			descriptor, e := s.nativeWorkspaceResource(ctx, clone)
			if e != nil {
				return nil, e
			}
			manifest := obj(descriptor)
			value["sourceVersion"] = manifest["sourceVersion"]
			value["sourceVersionEvidence"] = "owner-manifest"
			value["ownerPreviewSessionId"] = manifest["previewSessionId"]
			value["ownerSourceSize"] = manifest["size"]
		}
		if r.Kind == "workspaceFiles" {
			value["fileName"] = text(obj(p["parameters"])["path"])
			value["size"] = len(raw)
		}
		return value, nil
	}
	var value any
	if decode(raw, &value) != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	if r.Kind == "remotePreview" && operation == "touch" && obj(value)["alive"] == true {
		clone := r
		clone.Params = map[string]any{"operation": "manifest", "previewSessionId": p["previewSessionId"]}
		descriptor, e := s.nativeWorkspaceResource(ctx, clone)
		if e != nil {
			return nil, e
		}
		return map[string]any{"alive": true, "descriptor": descriptor}, nil
	}
	return value, nil
}
func validNativeConversation(r m.NativeContractRequest) bool {
	return r.RuntimeID != "" && r.ConversationID != ""
}
func int64Number(v any) int64 {
	switch n := v.(type) {
	case json.Number:
		i, _ := n.Int64()
		return i
	case float64:
		return int64(n)
	case int:
		return int64(n)
	}
	return 0
}
