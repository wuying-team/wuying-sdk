package wuying

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aliyun/wuying-sdk-go/manager"
	"github.com/aliyun/wuying-sdk-go/model"
)

func fotaRequest() *manager.ApproveFotaUpdateRequest {
	return &manager.ApproveFotaUpdateRequest{RegionId: "cn-hangzhou", ResourceId: "owned-desktop", AppVersion: "offered-app", Uuid: "original-client-device"}
}

// Exercise the real public manager with retries enabled: an approval has no replay key.
func TestPublicFotaApprovalOneDispatchAndOutcome(t *testing.T) {
	for _, kind := range []string{"success", "opaque-receipt", "legal-replacement-character", "raw-invalid-utf8", "503", "408", "429", "invalid", "invalid-no-receipt", "internal400", "logical-error", "bad-json", "null", "missing-receipt", "secret-receipt", "control-receipt", "drop", "redirect307", "redirect308", "timeout"} {
		t.Run(kind, func(t *testing.T) {
			var calls, redirected atomic.Int32
			target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				redirected.Add(1)
				io.WriteString(w, `{"RequestId":"redirected"}`)
			}))
			defer target.Close()
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				_ = r.ParseForm()
				if r.Method != "POST" || r.Form.Get("Action") != "ApproveFotaUpdate" || r.Form.Get("Version") != "2020-10-02" || r.Form.Get("DesktopId") != "owned-desktop" || r.Form.Get("AppVersion") != "offered-app" || r.Form.Get("clientUuid") != "original-client-device" || r.Form.Get("RegionId") != "cn-hangzhou" {
					t.Error("original approval parameters changed")
				}
				switch kind {
				case "503", "408", "429", "invalid", "internal400":
					status, code := 503, "InternalError"
					if kind == "429" {
						status, code = 429, "Throttling"
					}
					if kind == "408" {
						status, code = 408, "RequestTimeout"
					}
					if kind == "invalid" {
						status, code = 400, "InvalidParameter"
					}
					if kind == "internal400" {
						status = 400
					}
					w.WriteHeader(status)
					fmt.Fprintf(w, `{"Code":%q,"RequestId":"original-rejection","Message":"PRIVATE_FOTA_BODY"}`, code)
				case "invalid-no-receipt":
					w.WriteHeader(400)
					io.WriteString(w, `{"Code":"InvalidParameter"}`)
				case "logical-error":
					io.WriteString(w, `{"Code":"InternalError","RequestId":"logical-failure"}`)
				case "bad-json":
					io.WriteString(w, "PRIVATE_FOTA_BODY")
				case "null":
					io.WriteString(w, "null")
				case "missing-receipt":
					io.WriteString(w, `{}`)
				case "secret-receipt":
					io.WriteString(w, `{"RequestId":"synthetic-login"}`)
				case "control-receipt":
					io.WriteString(w, `{"RequestId":"original-\u0001-receipt"}`)
				case "raw-invalid-utf8":
					_, _ = w.Write(append(append([]byte(`{"RequestId":"original-`), 0xff), []byte(`"}`)...))
				case "legal-replacement-character":
					io.WriteString(w, "{\"RequestId\":\"original-\uFFFD\"}")
				case "drop":
					conn, _, e := w.(http.Hijacker).Hijack()
					if e != nil {
						t.Error(e)
						return
					}
					_ = conn.Close()
				case "redirect307", "redirect308":
					status := 307
					if kind == "redirect308" {
						status = 308
					}
					http.Redirect(w, r, target.URL, status)
				case "timeout":
					<-r.Context().Done()
				case "opaque-receipt":
					io.WriteString(w, `{"RequestId":"请求标识-原调用"}`)
				default:
					io.WriteString(w, `{"Code":"Success","RequestId":"original-approval"}`)
				}
			}))
			defer server.Close()
			u, _ := url.Parse(server.URL)
			guard := endpointGuard(t, u.Host)
			client := cloudEndpointClient(t, server.URL)
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			defer cancel()
			m, e := client.BuildRuntimeManager(ctx)
			if e != nil {
				t.Fatal(e)
			}
			if kind == "timeout" {
				var short context.CancelFunc
				ctx, short = context.WithTimeout(ctx, 200*time.Millisecond)
				defer short()
			}
			e = m.ApproveFotaUpdate(ctx, fotaRequest())
			if calls.Load() != 1 || redirected.Load() != 0 || guard.blocked.Load() != 0 {
				t.Fatalf("approval replay: original=%d redirected=%d guardBlocked=%d", calls.Load(), redirected.Load(), guard.blocked.Load())
			}
			if kind == "success" || kind == "opaque-receipt" || kind == "legal-replacement-character" {
				if e != nil {
					t.Fatal(e)
				}
			} else {
				var failure *model.BusinessError
				if !errors.As(e, &failure) {
					t.Fatalf("typed original outcome required; got %T", e)
				}
				want := "unknown"
				if kind == "invalid" {
					want = "confirmed"
				}
				if failure.Outcome != want {
					t.Fatalf("outcome=%s want=%s", failure.Outcome, want)
				}
				if strings.Contains(e.Error(), "PRIVATE_FOTA_BODY") || strings.Contains(e.Error(), "synthetic-login") {
					t.Fatal("private error content escaped")
				}
			}
		})
	}
}

func TestPublicFotaApprovalPreDispatchAndAsync(t *testing.T) {
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(503)
		io.WriteString(w, `{"Code":"InternalError","RequestId":"async-original"}`)
	}))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	endpointGuard(t, u.Host)
	c := cloudEndpointClient(t, s.URL)
	m, e := c.BuildRuntimeManager(context.Background())
	if e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	var failure *model.BusinessError
	if e = m.ApproveFotaUpdate(ctx, fotaRequest()); !errors.As(e, &failure) || failure.Outcome != "not_started" {
		t.Fatalf("cancelled original precheck: %T", e)
	}
	if calls.Load() != 0 {
		t.Fatal("cancelled approval dispatched")
	}
	if e = m.ApproveFotaUpdate(context.Background(), &manager.ApproveFotaUpdateRequest{}); !errors.As(e, &failure) || failure.Outcome != "not_started" {
		t.Fatal("invalid original request")
	}
	result := make(chan error, 1)
	if e = m.ApproveFotaUpdate(context.Background(), fotaRequest(), manager.WithAsync(func(_ interface{}, err error) { result <- err })); e != nil {
		t.Fatal(e)
	}
	select {
	case e = <-result:
		if !errors.As(e, &failure) || failure.Outcome != "unknown" {
			t.Fatalf("async original outcome: %T", e)
		}
	case <-time.After(6 * time.Second):
		t.Fatal("callback did not settle")
	}
	if calls.Load() != 1 {
		t.Fatal("async approval replay", calls.Load())
	}
}
