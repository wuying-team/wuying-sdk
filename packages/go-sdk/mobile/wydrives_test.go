package mobile

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
)

func TestDescribeWyDrivesHTTPThroughMobile(t *testing.T) {
	for _, tc := range []struct {
		name, response, requestID string
		count                     int
	}{
		{name: "live-empty-string-counts", response: `{"RequestId":"empty-request","WyDrives":[],"TotalSize":"0","UsedSize":"0"}`, requestID: "empty-request"},
		{name: "pop-string-scalars", response: `{"RequestId":"pop-request","Data":{"WyDrives":[{"WyDriveId":"drive","Name":"Files","RegionId":"cn-shanghai","TotalSize":"1024","UsedSize":"128","Deletable":"true","EnableAutoSync":"false"}],"TotalSize":"2048","UsedSize":"256","CapacityNotEnough":"true"}}`, requestID: "pop-request", count: 1},
		{name: "camel-native-scalars", response: `{"requestId":"camel-request","data":{"wyDrives":[{"wyDriveId":"drive","name":"Files","regionId":"cn-shanghai","totalSize":1024,"usedSize":128,"deletable":true,"enableAutoSync":false}],"totalSize":2048,"usedSize":256,"capacityNotEnough":true}}`, requestID: "camel-request", count: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if err := r.ParseForm(); err != nil {
					t.Error(err)
				}
				for field, expected := range map[string]string{"Action": "DescribeWyDrives", "Version": "2025-07-30", "ProductType": "AIAgentProducts", "ClientId": "fixture-client", "LoginToken": "fixture-token", "SessionId": "fixture-session"} {
					if r.Form.Get(field) != expected {
						t.Errorf("unexpected %s", field)
					}
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(tc.response))
			}))
			defer server.Close()
			cfg, _ := json.Marshal(map[string]any{"loginToken": "fixture-token", "sessionId": "fixture-session", "endUserId": "fixture-user", "clientId": "fixture-client", "dataPath": filepath.Join(t.TempDir(), "sdk.db"), "salesEndpoint": server.URL})
			init := NewClient(string(cfg))
			if init.Error != nil {
				t.Fatal(init.Error)
			}
			defer init.Client.Close()
			events := make(events, 2)
			op := init.Client.Start("agent.describeWyDrives", `{"request":{}}`, 10000, events)
			if op.StartError() != nil {
				t.Fatal(op.StartError())
			}
			event := receive(t, events)
			if event["error"] != nil || event["kind"] != "result" || event["terminal"] != true {
				t.Fatalf("unexpected result: %+v", event)
			}
			data, ok := event["data"].(map[string]any)
			if !ok {
				t.Fatalf("result is not an object: %T", event["data"])
			}
			drives, ok := data["items"].([]any)
			if !ok || len(drives) != tc.count || data["requestId"] != tc.requestID {
				t.Fatalf("invalid drive result: %+v", data)
			}
			if tc.count == 0 {
				if data["totalSize"] != float64(0) || data["usedSize"] != float64(0) || data["capacityNotEnough"] != false {
					t.Fatalf("empty result lost numeric defaults: %+v", data)
				}
			} else {
				if data["totalSize"] != float64(2048) || data["usedSize"] != float64(256) || data["capacityNotEnough"] != true {
					t.Fatalf("invalid aggregate scalars: %+v", data)
				}
				drive := drives[0].(map[string]any)
				if drive["wyDriveId"] != "drive" || drive["name"] != "Files" || drive["regionId"] != "cn-shanghai" || drive["totalSize"] != float64(1024) || drive["usedSize"] != float64(128) || drive["deletable"] != true || drive["enableAutoSync"] != false {
					t.Fatalf("invalid drive scalars: %+v", drive)
				}
			}
			if calls.Load() != 1 {
				t.Fatalf("cloud read made %d requests", calls.Load())
			}
		})
	}
}
