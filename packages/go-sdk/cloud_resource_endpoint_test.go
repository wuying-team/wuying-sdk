package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/model"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Only allows the configured loopback destination; it never rewrites a URL or host.
// Baseline's unintended official-host request is rejected before any external network.
type endpointNetworkGuard struct {
	base     http.RoundTripper
	host     string
	blocked  atomic.Int32
	lastHost string
}

func (g *endpointNetworkGuard) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != g.host {
		g.blocked.Add(1)
		g.lastHost = r.URL.Host
		return nil, errors.New("test denied non-loopback destination")
	}
	return g.base.RoundTrip(r)
}
func managementOrigin(endpoint string) string {
	u, _ := url.Parse(endpoint)
	return u.Scheme + "://" + u.Host
}
func cloudEndpointClient(t *testing.T, endpoint string) *Client {
	t.Helper()
	c, e := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user"}, &config.UserConfig{AppStreamEndpoint: managementOrigin(endpoint), SalesEndpoint: endpoint, DataPath: filepath.Join(t.TempDir(), "sdk.db"), MaxRetries: 5, Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}
func endpointGuard(t *testing.T, host string) *endpointNetworkGuard {
	t.Helper()
	old := http.DefaultTransport
	base := old.(*http.Transport).Clone()
	base.Proxy = nil
	g := &endpointNetworkGuard{base: base, host: host}
	http.DefaultTransport = g
	t.Cleanup(func() { http.DefaultTransport = old; base.CloseIdleConnections() })
	return g
}
func TestPublicCloudResourceHonorsExplicitEndpointPathWithRegion(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = r.ParseForm()
		if r.URL.Path != "/sales/custom" || r.URL.Query().Get("owner") != "configured" {
			t.Error("explicit endpoint path/query changed")
		}
		if r.Form.Get("RegionId") != "cn-hangzhou" || r.Form.Get("WyDriveId") != "original-drive" || r.Form.Get("ProductType") != "AIAgentProducts" {
			t.Error("original region/drive/product parameters changed")
		}
		if r.Form.Get("LoginToken") == "" || r.Form.Get("SessionId") == "" {
			t.Error("original credential owner not used")
		}
		switch r.Form.Get("Action") {
		case "DescribeWyDriveFiles":
			_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "local-list", "Data": map[string]any{"WyDriveFiles": []any{map[string]any{"FileId": "original-file", "FileType": "FILE"}}, "TotalCount": 1}})
		case "GetDownloadUrl":
			_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "local-download", "Data": map[string]any{"url": "https://synthetic.invalid/original-file", "fileName": "original.txt", "size": 3}})
		case "DeleteWyDriveFile":
			_ = json.NewEncoder(w).Encode(map[string]any{"RequestId": "local-delete"})
		default:
			t.Error("unreviewed action")
		}
	}))
	defer server.Close()
	u, _ := url.Parse(server.URL)
	guard := endpointGuard(t, u.Host)
	c := cloudEndpointClient(t, server.URL+"/sales/custom?owner=configured")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	a, e := c.BuildAgentManager(ctx)
	if e != nil {
		t.Fatal(e)
	}
	page, e := a.DescribeWyDriveFiles(ctx, model.DescribeWyDriveFilesRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive"}, model.ListOptions{Limit: 1})
	if e != nil || len(page.Items) != 1 || page.Items[0].FileID != "original-file" {
		t.Fatal("explicit endpoint ignored", e)
	}
	info, e := a.GetDownloadURL(ctx, model.GetDownloadUrlRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive", FileID: "original-file"})
	if e != nil || info.FileName != "original.txt" {
		t.Fatal(e)
	}
	if e = a.DeleteWyDriveFile(ctx, model.DeleteWyDriveFileRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive", FileID: "original-file"}); e != nil {
		t.Fatal(e)
	}
	if calls.Load() != 3 || guard.blocked.Load() != 0 {
		t.Fatal("unexpected retry or alternate endpoint", calls.Load(), guard.blocked.Load())
	}
}
func TestPublicCloudResourcePreDispatchCancellationAndBadRegionDoNotDispatch(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	g := endpointGuard(t, u.Host)
	c := cloudEndpointClient(t, s.URL)
	a, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	for _, kind := range []string{"cancelled", "invalid-region"} {
		t.Run(kind, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			r := model.DeleteWyDriveFileRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive", FileID: "original-file"}
			want := "CANCELLED"
			if kind == "cancelled" {
				cancel()
			} else {
				r.RegionID = "cn_hangzhou"
				want = "INVALID_ARGUMENT"
			}
			e := a.DeleteWyDriveFile(ctx, r)
			var b *model.BusinessError
			if !errors.As(e, &b) || b.Code != want || b.Outcome != "not_started" {
				t.Fatal(e)
			}
		})
	}
	if calls.Load() != 0 || g.blocked.Load() != 0 {
		t.Fatal("pre-dispatch failure reached transport")
	}
}
func TestPublicCloudDeleteFailureNeverAutomaticallyRetriesOrFallsBack(t *testing.T) {
	for _, kind := range []string{"http503", "rejected400", "dropped-response", "invalid-json", "timeout", "internal400", "redirect", "cancelled", "spoofed-metadata", "null-response"} {
		t.Run(kind, func(t *testing.T) {
			var calls atomic.Int32
			seen := make(chan struct{}, 1)
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				select {
				case seen <- struct{}{}:
				default:
				}
				_ = r.ParseForm()
				if r.Form.Get("Action") != "DeleteWyDriveFile" {
					t.Error("changed operation")
				}
				switch kind {
				case "http503":
					w.WriteHeader(503)
					io.WriteString(w, `{"Code":"ServiceUnavailable","RequestId":"local-original-write","Message":"PRIVATE_SENTINEL"}`)
				case "spoofed-metadata":
					w.WriteHeader(503)
					io.WriteString(w, `{"Code":"InvalidParameter","RequestId":"local-original-write","StatusCode":400,"Action":"NotTheOriginalAction","Endpoint":"https://unapproved.invalid","RawBody":"cHJpdmF0ZQ=="}`)
				case "internal400":
					w.WriteHeader(400)
					io.WriteString(w, `{"Code":"InternalError","RequestId":"local-original-write","Message":"PRIVATE_SENTINEL"}`)
				case "redirect":
					w.Header().Set("Location", "https://unapproved.invalid/no-replay")
					w.WriteHeader(307)
				case "rejected400":
					w.WriteHeader(400)
					io.WriteString(w, `{"Code":"InvalidParameter","RequestId":"local-original-write","Message":"PRIVATE_SENTINEL"}`)
				case "dropped-response":
					conn, _, e := w.(http.Hijacker).Hijack()
					if e == nil {
						_ = conn.Close()
					}
				case "null-response":
					io.WriteString(w, "null")
				case "invalid-json":
					io.WriteString(w, `{"invalid":PRIVATE_SENTINEL`)
				case "cancelled":
					<-r.Context().Done()
				case "timeout":
					<-r.Context().Done()
				}
			}))
			defer s.Close()
			u, _ := url.Parse(s.URL)
			g := endpointGuard(t, u.Host)
			c := cloudEndpointClient(t, s.URL)
			budget := 5 * time.Second
			if kind == "timeout" {
				budget = 150 * time.Millisecond
			}
			ctx, cancel := context.WithTimeout(context.Background(), budget)
			defer cancel()
			if kind == "cancelled" {
				go func() {
					select {
					case <-seen:
						cancel()
					case <-ctx.Done():
					}
				}()
			}
			a, e := c.BuildAgentManager(ctx)
			if e != nil {
				t.Fatal(e)
			}
			e = a.DeleteWyDriveFile(ctx, model.DeleteWyDriveFileRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive", FileID: "original-file"})
			var b *model.BusinessError
			if !errors.As(e, &b) {
				t.Fatal("typed error required", e)
			}
			want := "unknown"
			if kind == "rejected400" {
				want = "confirmed"
			}
			if (kind == "cancelled" && b.Code != "CANCELLED") || (kind == "timeout" && b.Code != "TIMEOUT") {
				t.Fatal("wrong context failure boundary", e)
			}
			if b.Outcome != want || strings.Contains(e.Error(), "PRIVATE_SENTINEL") {
				t.Fatal("wrong post-dispatch outcome or unsafe error", e)
			}
			if calls.Load() != 1 || g.blocked.Load() != 0 {
				t.Fatal("write not sent once to exact endpoint", calls.Load(), g.blocked.Load())
			}
			if (kind == "http503" || kind == "rejected400") && b.TraceID != "local-original-write" {
				t.Fatal("original remote RequestId missing")
			}
		})
	}
}

// Observes the actual public-Client default destination but refuses all external network.
// This is route-selection evidence, never a successful official-service request.
func TestPublicCloudResourceDefaultRegionDestinationIsObservedWithoutNetwork(t *testing.T) {
	g := endpointGuard(t, "no-external-destination-allowed")
	c, e := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user"}, &config.UserConfig{DataPath: filepath.Join(t.TempDir(), "sdk.db"), Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	a, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	_, e = a.DescribeWyDriveFiles(context.Background(), model.DescribeWyDriveFilesRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive"})
	if e == nil || g.blocked.Load() != 1 || g.lastHost != "ecd.cn-hangzhou.aliyuncs.com" {
		t.Fatal("default region routing changed")
	}
}
func TestPublicCloudResourceReadFailureRetainsOriginalClassification(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(503)
		io.WriteString(w, `{"Code":"ServiceUnavailable","RequestId":"local-original-read"}`)
	}))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	g := endpointGuard(t, u.Host)
	c := cloudEndpointClient(t, s.URL)
	a, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	_, e = a.DescribeWyDriveFiles(context.Background(), model.DescribeWyDriveFilesRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive"})
	var b *model.BusinessError
	if !errors.As(e, &b) || b.Code != "BUSINESS_REJECTED" || b.Outcome != "not_started" || calls.Load() != 1 || g.blocked.Load() != 0 {
		t.Fatal("read was reclassified as a write or retried", e)
	}
}

func TestPublicCloudDeleteInvalidConfiguredEndpointIsNotDispatched(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	g := endpointGuard(t, u.Host)
	c, e := NewClient(ClientOptions{LoginToken: "synthetic-login", SessionID: "synthetic-session", EndUserID: "synthetic-user"}, &config.UserConfig{AppStreamEndpoint: s.URL, SalesEndpoint: "://invalid", DataPath: filepath.Join(t.TempDir(), "sdk.db"), Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	a, e := c.BuildAgentManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	e = a.DeleteWyDriveFile(context.Background(), model.DeleteWyDriveFileRequest{RegionID: "cn-hangzhou", WyDriveID: "original-drive", FileID: "original-file"})
	var b *model.BusinessError
	if !errors.As(e, &b) || b.Code != "INVALID_ARGUMENT" || b.Outcome != "not_started" || calls.Load() != 0 || g.blocked.Load() != 0 {
		t.Fatal("invalid endpoint was dispatched or called unknown", e)
	}
}
