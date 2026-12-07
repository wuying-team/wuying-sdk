package wuying

import (
	"context"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestPasswordClientLoginRefreshAndCloud(t *testing.T) {
	var requests []url.Values
	var mu sync.Mutex
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.RawQuery != "" {
			t.Error("credentials must be in POST body")
		}
		_ = r.ParseForm()
		mu.Lock()
		requests = append(requests, r.Form)
		mu.Unlock()
		switch r.Form.Get("Action") {
		case "GetLoginToken":
			fmt.Fprint(w, `{"SessionId":"session","EndUserId":"canonical","LoginToken":"login","NextStage":""}`)
		case "RefreshLoginToken":
			fmt.Fprint(w, `{"LoginToken":"rotated"}`)
		default:
			fmt.Fprint(w, `{"RequestId":"resource"}`)
		}
	}))
	defer server.Close()
	original := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	defer func() { http.DefaultTransport = original }()
	c, err := NewClient(ClientOptions{OrganizationID: "ORG12345", Username: "user", Password: " secret+密码& "}, &config.UserConfig{AppStreamEndpoint: server.URL, SalesEndpoint: server.URL, DataPath: filepath.Join(t.TempDir(), "sdk.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if len(requests) != 0 {
		t.Fatal("construction must be lazy")
	}
	request := &model.DesktopOperationRequest{RegionID: "cn-hangzhou", DesktopIDs: []string{"a"}}
	if _, err := c.Start(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	if err := c.cloud.Credential().Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Stop(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(requests) != 4 {
		t.Fatalf("requests=%d", len(requests))
	}
	p := requests[0]
	if p.Get("Action") != "GetLoginToken" || p.Get("Version") != "2021-02-20" || p.Get("LoginIdentifier") != "ORG12345" || p.Get("Password") != " secret+密码& " || p.Get("CurrentStage") != "ADPassword" || p.Get("ClientId") == "" || p.Has("OfficeSiteId") {
		t.Fatal("incorrect password protocol")
	}
	for _, p := range requests[1:] {
		if p.Has("Password") || p.Has("LoginIdentifier") {
			t.Fatal("password resubmitted")
		}
	}
	if requests[3].Get("LoginToken") != "rotated" {
		t.Fatal("resource did not consume current owner token")
	}
}

func TestPasswordChallengeAndFailureNeverRetry(t *testing.T) {
	for _, reply := range []string{`{"SessionId":"s","EndUserId":"u","LoginToken":"intermediate","NextStage":"MFAVerify"}`, `{"Code":"WrongPassword","Message":"private-password"}`, `{"LoginToken":"incomplete"}`} {
		t.Run(reply, func(t *testing.T) {
			calls := 0
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++; fmt.Fprint(w, reply) }))
			defer server.Close()
			original := http.DefaultTransport
			http.DefaultTransport = server.Client().Transport
			defer func() { http.DefaultTransport = original }()
			c, err := NewClient(ClientOptions{OrganizationID: "org", Username: "user", Password: "private-password"}, &config.UserConfig{AppStreamEndpoint: server.URL, DataPath: filepath.Join(t.TempDir(), "sdk.db")})
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			err = c.cloud.Credential().Refresh(context.Background())
			if err == nil || strings.Contains(err.Error(), "private-password") {
				t.Fatal("unsafe login outcome")
			}
			if strings.Contains(reply, "MFAVerify") {
				var b *model.BusinessError
				if !errors.As(err, &b) || b.Code != "LOGIN_CHALLENGE_REQUIRED" {
					t.Fatalf("challenge lost: %v", err)
				}
			}
			if err = c.cloud.Credential().Refresh(context.Background()); err == nil {
				t.Fatal("retry must fail")
			}
			if calls != 1 {
				t.Fatal("password retried")
			}
		})
	}
}

func TestPasswordClientValidation(t *testing.T) {
	for _, opts := range []ClientOptions{{OrganizationID: "org"}, {OrganizationID: "org", Username: "user", Password: " "}, {OrganizationID: "org", Username: "user", Password: "p", AuthCode: "a"}, {OrganizationID: "org", Username: "user", Password: "p", AccessKeyID: "a", AccessKeySecret: "s"}} {
		if c, e := NewClient(opts, nil); e == nil {
			c.Close()
			t.Fatal("accepted mixed or incomplete login")
		}
	}
	if c, e := NewClient(ClientOptions{OrganizationID: "org", Username: "user", Password: "p"}, &config.UserConfig{AppStreamEndpoint: "http://localhost:1234"}); e == nil {
		c.Close()
		t.Fatal("accepted insecure endpoint")
	}
	if strings.Contains(fmt.Sprintf("%+v", ClientOptions{Password: "secret"}), "secret") {
		t.Fatal("options leak")
	}
}
