package wuying

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/model"
)

func defaultTestBundle(id string) map[string]interface{} {
	return map[string]interface{}{"BundleId": id, "BundleType": "SYSTEM", "OsType": "Windows", "ProtocolType": "ASP", "Platform": "Windows Server 2025", "ImageStatus": "Available", "StockState": "Sufficient", "Language": "zh-CN", "DesktopTypeAttribute": map[string]interface{}{"CpuCount": 4, "MemorySize": 8192, "GpuCount": 0}}
}
func TestDefaultCreatePaginatesAndUsesServerDefaultOffice(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.ParseForm()
		calls++
		switch r.Form.Get("Action") {
		case "DescribeBundles":
			if r.Form.Get("CpuCount") != "4" || r.Form.Get("MemorySize") != "8" {
				t.Error("incorrect shape filters")
			}
			if r.Form.Get("NextToken") == "" {
				row := defaultTestBundle("english")
				row["Language"] = "en-US"
				json.NewEncoder(w).Encode(map[string]interface{}{"Bundles": []interface{}{row}, "NextToken": "next"})
			} else {
				json.NewEncoder(w).Encode(map[string]interface{}{"Bundles": []interface{}{defaultTestBundle("z"), defaultTestBundle("a")}})
			}
		case "CreateDesktops":
			for key, value := range map[string]string{"RegionId": "cn-shanghai", "OfficeSiteId": "default", "BundleId": "a", "Amount": "1", "PolicyGroupId": "system-all-enabled-policy"} {
				if r.Form.Get(key) != value {
					t.Errorf("%s: %q", key, r.Form.Get(key))
				}
			}
			json.NewEncoder(w).Encode(map[string]interface{}{"DesktopId": []string{"desktop"}, "RequestId": "created"})
		default:
			t.Error("unexpected request")
		}
	}))
	defer server.Close()
	client, e := NewClient(ClientOptions{AccessKeyID: "test-ak", AccessKeySecret: "test-sk"}, &config.UserConfig{SalesEndpoint: server.URL})
	if e != nil {
		t.Fatal(e)
	}
	defer client.Close()
	result, e := client.Create(context.Background(), nil)
	if e != nil || len(result.DesktopIDs) != 1 || calls != 3 {
		t.Fatalf("default create result=%v error=%v calls=%d", result, e, calls)
	}
}
func TestDefaultCreateRejectsDifferentOSAndCursorLoops(t *testing.T) {
	for _, mode := range []string{"wrong-os", "loop"} {
		t.Run(mode, func(t *testing.T) {
			writes := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				r.ParseForm()
				if r.Form.Get("Action") == "CreateDesktops" {
					writes++
					t.Error("unexpected resource creation")
				}
				row := defaultTestBundle("old")
				row["Platform"] = "Windows Server 2022"
				row["ImageName"] = "Windows Server 2025"
				reply := map[string]interface{}{"Bundles": []interface{}{row}}
				if mode == "loop" {
					reply["NextToken"] = "repeat"
				}
				json.NewEncoder(w).Encode(reply)
			}))
			defer server.Close()
			client, e := NewClient(ClientOptions{AccessKeyID: "test-ak", AccessKeySecret: "test-sk"}, &config.UserConfig{SalesEndpoint: server.URL})
			if e != nil {
				t.Fatal(e)
			}
			defer client.Close()
			_, e = client.Create(context.Background(), &model.CreateDesktopsRequest{})
			if e == nil || writes != 0 {
				t.Fatal("invalid catalog created a resource")
			}
		})
	}
}
