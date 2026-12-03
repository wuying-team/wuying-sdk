package business

import (
	"context"
	"errors"
	"github.com/aliyun/wuying-sdk-go/config"
	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	m "github.com/aliyun/wuying-sdk-go/model"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestResourceSalesEndpointOnlyChangesDefaultRegionalHost(t *testing.T) {
	for _, x := range []struct{ name, configured, region, want string }{
		{"default", "https://ecd.cn-shanghai.aliyuncs.com", "cn-hangzhou", "https://ecd.cn-hangzhou.aliyuncs.com"},
		{"same-default", "https://ecd.cn-hangzhou.aliyuncs.com/", "cn-hangzhou", "https://ecd.cn-hangzhou.aliyuncs.com/"},
		{"default-with-explicit-path", "https://ecd.cn-shanghai.aliyuncs.com:8443/sales/api?route=original", "cn-hangzhou", "https://ecd.cn-hangzhou.aliyuncs.com:8443/sales/api?route=original"},
		{"pre", "https://ecd-pre.cn-hangzhou.aliyuncs.com/sales/custom", "cn-hangzhou", "https://ecd-pre.cn-hangzhou.aliyuncs.com/sales/custom"},
		{"custom-https", "https://sales.example/a%2Fb?route=original", "cn-hangzhou", "https://sales.example/a%2Fb?route=original"},
		{"custom-loopback", "http://127.0.0.1:45678/sales/custom?route=original", "cn-hangzhou", "http://127.0.0.1:45678/sales/custom?route=original"},
		{"empty-region", "https://ecd.cn-shanghai.aliyuncs.com", "", "https://ecd.cn-shanghai.aliyuncs.com"},
	} {
		t.Run(x.name, func(t *testing.T) {
			if got := resourceSalesEndpoint(x.configured, x.region); got != x.want {
				t.Fatal("configured endpoint changed outside its regional host contract")
			}
		})
	}
}

func TestResourceDeleteCancelledWhileWaitingForAuthenticationOwnerIsNotDispatched(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer server.Close()
	cfg, e := config.MergeToInternal(&config.UserConfig{SalesEndpoint: server.URL, AppStreamEndpoint: server.URL, Logger: config.DiscardLogger})
	if e != nil {
		t.Fatal(e)
	}
	cred := auth.NewAuthCodeCredential("")
	cred.SeedLogin("synthetic-session", "synthetic-user", "synthetic-login", time.Now().Add(time.Hour))
	a := NewAuthentication(cred, cfg)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a.mu.Lock()
	locked := true
	defer func() {
		if locked {
			a.mu.Unlock()
		}
	}()
	done := make(chan error, 1)
	go func() {
		_, e := a.ResourceCall(ctx, "drive", "cn-hangzhou", "DeleteWyDriveFile", "2020-10-02", map[string]string{"WyDriveId": "original-drive", "FileId": "original-file"})
		done <- e
	}()
	found := false
	for end := time.Now().Add(time.Second); time.Now().Before(end); {
		stack := make([]byte, 1<<20)
		n := runtime.Stack(stack, true)
		if strings.Contains(string(stack[:n]), "(*Authentication).ResourceCall") {
			found = true
			break
		}
		runtime.Gosched()
	}
	if !found {
		t.Fatal("did not reach original authentication wait")
	}
	cancel()
	a.mu.Unlock()
	locked = false
	e = <-done
	var b *m.BusinessError
	if !errors.As(e, &b) || b.Code != "CANCELLED" || b.Outcome != "not_started" || calls.Load() != 0 {
		t.Fatal("undispatched cancellation classified as write uncertainty", e, calls.Load())
	}
}
