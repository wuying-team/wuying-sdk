package wuying

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

func TestAdministrativeCreateWaitAndUserClient(t *testing.T) {
	var mu sync.Mutex
	creates, reads := 0, 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		action := r.Form.Get("Action")
		if action == "CreateDesktops" || action == "DescribeDesktops" || action == "GetAuthCode" {
			p := map[string]string{}
			for k, v := range r.Form {
				if k != "Signature" {
					p[k] = v[0]
				}
			}
			if r.Form.Get("Signature") != cloudapi.SignRPC("POST", p, "fixture-sk") || r.Form.Get("AccessKeyId") != "fixture-ak" || r.Form.Has("LoginToken") {
				t.Error("invalid administrative signature/mode")
			}
		}
		var value interface{}
		switch action {
		case "CreateDesktops":
			mu.Lock()
			creates++
			mu.Unlock()
			if r.Form.Get("EndUserId.1") != "alice" || r.Form.Get("AutoPay") != "false" {
				t.Error("incorrect desktop parameters")
			}
			value = map[string]interface{}{"DesktopId": []string{"ecd-a"}, "RequestId": "create-r"}
		case "DescribeDesktops":
			mu.Lock()
			reads++
			n := reads
			mu.Unlock()
			status := "Creating"
			if n > 1 {
				status = "Running"
			}
			value = map[string]interface{}{"Desktops": []map[string]string{{"DesktopId": "ecd-a", "DesktopStatus": status}}}
		case "GetAuthCode":
			if r.Form.Get("TokenType") != "LoginToken" {
				t.Error("missing login token type")
			}
			value = map[string]interface{}{"AuthModel": map[string]string{"AuthCode": "one-use"}}
		case "GetStsToken":
			value = map[string]interface{}{"StsTokenModel": map[string]string{"SessionId": "s", "EndUserId": "alice", "LoginToken": "login"}}
		case "RefreshLoginToken":
			value = map[string]string{"LoginToken": "renewed"}
		case "ListAgentInstances":
			value = map[string]interface{}{"Data": []interface{}{}, "TotalCount": 0}
		case "ConsumerUserGetExtToken":
			// The user Client may prepare its independent IM link concurrently.
			// This test covers resource administration, not IM readiness.
			if r.Form.Get("AccessKeyId") != "" {
				t.Error("administrator credentials entered user IM authentication")
			}
			w.WriteHeader(http.StatusForbidden)
			value = map[string]interface{}{"Code": "TestImDisabled"}
		default:
			t.Errorf("unexpected action %s", action)
		}
		_ = json.NewEncoder(w).Encode(value)
	}))
	defer server.Close()
	path := filepath.Join(t.TempDir(), "unused.db")
	cfg := &config.UserConfig{AppStreamEndpoint: server.URL, SalesEndpoint: server.URL, DataPath: path, Logger: config.DiscardLogger}
	admin, err := NewClient(ClientOptions{AccessKeyID: "fixture-ak", AccessKeySecret: "fixture-sk"}, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	if _, err = os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("administrator opened a user database")
	}
	if _, err = admin.BuildAgentManager(context.Background()); err == nil {
		t.Fatal("administrator entered user manager")
	}
	f := false
	created, err := admin.Create(context.Background(), &model.CreateDesktopsRequest{RegionID: "cn-shanghai", OfficeSiteID: "office", BundleID: "bundle", EndUserIDs: []string{"alice"}, AutoPay: &f}, model.DesktopCreateOptions{Wait: true, PollInterval: 10 * time.Millisecond})
	if err != nil || !created.Ready || len(created.DesktopIDs) != 1 {
		t.Fatalf("create/wait: %+v %v", created, err)
	}
	code, err := admin.GetAuthCode(context.Background(), &model.GetAuthCodeRequest{EndUserID: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	user, err := NewClient(ClientOptions{AuthCode: code.AuthCode}, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer user.Close()
	manager, err := user.BuildRuntimeManager(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = manager.ListRuntimes(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err = admin.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = user.BuildAgentManager(context.Background()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if creates != 1 || reads != 2 {
		t.Fatalf("creates=%d reads=%d", creates, reads)
	}
}

func TestAdministrativeFailuresAndWaitCleanup(t *testing.T) {
	for _, o := range []ClientOptions{{AccessKeyID: "a"}, {AccessKeyID: "a", AccessKeySecret: "s", AuthCode: "user"}, {AccessKeyID: " ", AccessKeySecret: "s"}} {
		if _, err := NewClient(o, nil); err == nil {
			t.Fatal("invalid mode accepted")
		}
	}
	if s := fmt.Sprintf("%+v %#v", ClientOptions{AccessKeyID: "secret-a", AccessKeySecret: "secret-s"}, ClientOptions{AccessKeyID: "secret-a", AccessKeySecret: "secret-s"}); s != "ClientOptions[redacted] ClientOptions[redacted]" {
		t.Fatal("options disclosure")
	}
	var mu sync.Mutex
	status := "Creating"
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		s := status
		calls++
		mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"Desktops": []map[string]string{{"DesktopId": "ecd-a", "DesktopStatus": s}}})
	}))
	defer server.Close()
	admin, err := NewClient(ClientOptions{AccessKeyID: "a", AccessKeySecret: "s"}, &config.UserConfig{AppStreamEndpoint: server.URL, SalesEndpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	r := &model.WaitDesktopsRequest{RegionID: "cn-shanghai", DesktopIDs: []string{"ecd-a"}, PollInterval: 10 * time.Millisecond}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	if _, err = admin.Wait(ctx, r); err == nil {
		t.Fatal("creating was ready")
	}
	mu.Lock()
	status = "Error"
	mu.Unlock()
	if _, err = admin.Wait(context.Background(), r); err == nil {
		t.Fatal("failed was ready")
	}
	mu.Lock()
	status = "Creating"
	mu.Unlock()
	finished := make(chan error, 1)
	go func() { _, e := admin.Wait(context.Background(), r); finished <- e }()
	time.Sleep(20 * time.Millisecond)
	_ = admin.Close()
	select {
	case err = <-finished:
		if err == nil {
			t.Fatal("closed wait succeeded")
		}
	case <-time.After(time.Second):
		t.Fatal("wait leaked")
	}
	admin.administration.events.mu.Lock()
	defer admin.administration.events.mu.Unlock()
	if len(admin.administration.events.listeners) != 0 {
		t.Fatal("subscriptions leaked")
	}
}

func TestResourceEventWakeAndAtomicFailure(t *testing.T) {
	var mu sync.Mutex
	reads := 0
	firstRead := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		reads++
		n := reads
		mu.Unlock()
		if n == 1 {
			close(firstRead)
		}
		status := "Running"
		if n == 1 {
			status = "Creating"
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"Desktops": []map[string]string{{"DesktopId": "a", "DesktopStatus": status}}})
	}))
	defer server.Close()
	admin, err := NewClient(ClientOptions{AccessKeyID: "a", AccessKeySecret: "s"}, &config.UserConfig{AppStreamEndpoint: server.URL, SalesEndpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		_, e := admin.Wait(ctx, &model.WaitDesktopsRequest{RegionID: "cn-shanghai", DesktopIDs: []string{"a"}, PollInterval: time.Minute})
		finished <- e
	}()
	<-firstRead
	if _, err = admin.Wait(ctx, &model.WaitDesktopsRequest{RegionID: "cn-shanghai", DesktopIDs: []string{"a"}}); err != nil {
		t.Fatal(err)
	}
	if err = <-finished; err != nil {
		t.Fatalf("event did not wake waiter: %v", err)
	}

	var rounds int
	server2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rounds++
		rows := []map[string]string{{"DesktopId": "a", "DesktopStatus": "Running"}, {"DesktopId": "b", "DesktopStatus": "Creating"}}
		if rounds > 1 {
			rows = []map[string]string{{"DesktopId": "b", "DesktopStatus": "Running"}, {"DesktopId": "a", "DesktopStatus": "Error"}}
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"Desktops": rows})
	}))
	defer server2.Close()
	second, err := NewClient(ClientOptions{AccessKeyID: "a", AccessKeySecret: "s"}, &config.UserConfig{AppStreamEndpoint: server2.URL, SalesEndpoint: server2.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	_, err = second.Wait(ctx, &model.WaitDesktopsRequest{RegionID: "cn-shanghai", DesktopIDs: []string{"a", "b"}, PollInterval: 10 * time.Millisecond})
	var failure *model.BusinessError
	if !errors.As(err, &failure) || failure.Code != "BUSINESS_REJECTED" {
		t.Fatalf("failure lost: %v", err)
	}
}

func TestAdministrativeOrderAndIntermediaryFailure(t *testing.T) {
	var mu sync.Mutex
	count := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		count++
		n := count
		mu.Unlock()
		if n == 1 {
			fmt.Fprint(w, `{"OrderId":"order","RequestId":"r"}`)
			return
		}
		w.WriteHeader(http.StatusGatewayTimeout)
		fmt.Fprint(w, `{"Code":"GatewayTimeout","Message":"secret"}`)
	}))
	defer server.Close()
	admin, err := NewClient(ClientOptions{AccessKeyID: "a", AccessKeySecret: "s"}, &config.UserConfig{AppStreamEndpoint: server.URL, SalesEndpoint: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	r := &model.CreateDesktopsRequest{RegionID: "cn-shanghai", OfficeSiteID: "office", BundleID: "bundle"}
	out, err := admin.Create(context.Background(), r)
	if err != nil || out.OrderID != "order" || out.DesktopIDs == nil {
		t.Fatalf("order lost: %+v %v", out, err)
	}
	_, err = admin.Create(context.Background(), r)
	var failure *model.BusinessError
	mu.Lock()
	defer mu.Unlock()
	if !errors.As(err, &failure) || failure.Outcome != "unknown" || count != 2 {
		t.Fatalf("incorrect outcome/retry: %v count=%d", err, count)
	}
}
