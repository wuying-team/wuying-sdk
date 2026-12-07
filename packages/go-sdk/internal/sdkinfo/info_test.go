package sdkinfo

import (
	"encoding/json"
	"os"
	"runtime"
	"runtime/debug"
	"testing"
)

// 与 IM、Node 使用同一测试数据，不把 SDK 实例 ID 或验签身份放入声明对象。
func TestSharedClientInfoVectors(t *testing.T) {
	raw, err := os.ReadFile("../integrate/agentim/agmessage/testdata/agmsg/client-info-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vectors struct {
		Cases []struct {
			Name  string
			Valid bool
			Value json.RawMessage
		}
	}
	if err = json.Unmarshal(raw, &vectors); err != nil {
		t.Fatal(err)
	}
	for _, item := range vectors.Cases {
		t.Run(item.Name, func(t *testing.T) {
			_, err := Parse(item.Value)
			if (err == nil) != item.Valid {
				t.Fatalf("valid=%v error=%v", item.Valid, err)
			}
		})
	}
}

func TestSDKVersionNeverUsesHostApplicationAndInjectionWins(t *testing.T) {
	info := &debug.BuildInfo{Main: debug.Module{Path: "host/app", Version: "v99.0.0"}, Settings: []debug.BuildSetting{{Key: "vcs.revision", Value: "host-commit"}}}
	if v, b := resolveBuildInfo(info, "devel", "unknown"); v != "devel" || b != "unknown" {
		t.Fatal("host metadata leaked", v, b)
	}
	info.Deps = []*debug.Module{{Path: modulePath, Version: "v0.0.0-20261015000000-0123456789ab"}}
	if v, b := resolveBuildInfo(info, "devel", "unknown"); v != info.Deps[0].Version || b != "0123456789ab" {
		t.Fatal("SDK module not detected", v, b)
	}
	info.Deps[0].Replace = &debug.Module{Path: "../sdk"}
	if v, b := resolveBuildInfo(info, "devel", "unknown"); v != "devel" || b != "unknown" {
		t.Fatal("local replace falsely advertises remote version", v, b)
	}
	if v, b := resolveBuildInfo(info, "v1.2.0", "sdk-build"); v != "v1.2.0" || b != "sdk-build" {
		t.Fatal("release injection lost", v, b)
	}
	info.Deps[0].Replace = nil
	info.Deps[0].Version = "v1.2.0-beta-123"
	if _, b := resolveBuildInfo(info, "devel", "unknown"); b != "unknown" {
		t.Fatal("prerelease parsed as commit", b)
	}
	info.Deps[0].Version = "v1.2.0-aaaaaaaaaaaaaa-0123456789ab"
	if _, b := resolveBuildInfo(info, "devel", "unknown"); b != "unknown" {
		t.Fatal("non-timestamp prerelease parsed as commit", b)
	}
}

func TestAutoInfoAndSourceValidation(t *testing.T) {
	for _, source := range []string{"", "sdk-client", " "} {
		if id, err := ClientID(source); id != "unknown" || err != nil {
			t.Fatal(id, err)
		}
	}
	if _, err := ClientID("fake\nlog"); err == nil {
		t.Fatal("control character accepted")
	}
	info := New("gateway")
	if version != "devel" && info.SDKVersion != version {
		t.Fatal("SDK release version injection ignored", info.SDKVersion)
	}
	if build != "unknown" && info.SDKBuild != build {
		t.Fatal("SDK release build injection ignored", info.SDKBuild)
	}
	if info.ClientID != "gateway" || info.SDKName != "wuying-sdk-go" || info.SDKVersion == "" || info.SDKBuild == "" || info.OS != runtime.GOOS || info.Arch != runtime.GOARCH {
		t.Fatal(info)
	}
	raw, _ := json.Marshal(info)
	if _, err := Parse(raw); err != nil {
		t.Fatal(err)
	}
}
