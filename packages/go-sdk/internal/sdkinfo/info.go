// Package sdkinfo 生成连接级 SDK 标识，不能作为用户身份或接入方授权证明。
package sdkinfo

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"runtime"
	"runtime/debug"
	"strings"
)

// 发行构建可由 SDK 构建流水线以 -ldflags -X 注入；业务调用方不填写版本。
// 无模块版本的源码/本地 replace 明确标为 devel，不能误用宿主应用版本。
var version = "devel"
var build = "unknown"

const modulePath = "github.com/aliyun/wuying-sdk-go"

type Info struct {
	ClientID   string `json:"clientId"`
	SDKName    string `json:"sdkName"`
	SDKVersion string `json:"sdkVersion"`
	SDKBuild   string `json:"sdkBuild"`
	OS         string `json:"os,omitempty"`
	Arch       string `json:"arch,omitempty"`
}

// ClientID 复用产品接入标识；通用历史默认值 sdk-client 不冒充已识别的业务方。
func ClientID(value string) (string, error) {
	if strings.TrimSpace(value) == "" || value == "sdk-client" {
		return "unknown", nil
	}
	if !valid(value) {
		return "", errors.New("clientId requires 1..128 visible ASCII bytes")
	}
	return value, nil
}

func New(clientID string) Info {
	id, _ := ClientID(clientID)
	v, b := version, build
	if info, ok := debug.ReadBuildInfo(); ok {
		v, b = resolveBuildInfo(info, v, b)
	}
	if !valid(v) {
		v = "devel"
	}
	if !valid(b) {
		b = "unknown"
	}
	return Info{id, "wuying-sdk-go", v, b, runtime.GOOS, runtime.GOARCH}
}

// resolveBuildInfo 只检查 SDK 自己；发行流水线注入的信息优先于宿主依赖信息。
func resolveBuildInfo(info *debug.BuildInfo, v, b string) (string, string) {
	injectedBuild := b != "unknown"
	modules := append([]*debug.Module{&info.Main}, info.Deps...)
	for _, m := range modules {
		if m.Path != modulePath {
			continue
		}
		if m.Replace != nil {
			m = m.Replace
		}
		if m.Version != "" && m.Version != "(devel)" {
			if v == "devel" {
				v = m.Version
			}
			parts := strings.Split(m.Version, "-")
			if !injectedBuild && len(parts) >= 3 && len(parts[len(parts)-2]) == 14 && strings.Trim(parts[len(parts)-2], "0123456789") == "" {
				last := parts[len(parts)-1]
				if len(last) == 12 && strings.Trim(last, "0123456789abcdef") == "" {
					b = last
				}
			}
		}
		// 主模块 VCS 只能在主模块本身就是 SDK 时使用，不能读 AG/移动 App 的提交号。
		if !injectedBuild && info.Main.Path == modulePath {
			for _, setting := range info.Settings {
				if setting.Key == "vcs.revision" {
					b = setting.Value
				}
			}
			for _, setting := range info.Settings {
				if setting.Key == "vcs.modified" && setting.Value == "true" && b != "unknown" {
					b += "-dirty"
				}
			}
		}
		break
	}
	return v, b
}

// Parse 只在握手调用。字段名精确匹配，避免 encoding/json 的大小写兼容导致声明被影子字段覆盖。
// 外层严格 JSON 解码器负责重复键；错误不包含原始值或凭据。
func Parse(raw []byte) (Info, error) {
	var fields map[string]json.RawMessage
	d := json.NewDecoder(bytes.NewReader(raw))
	if err := d.Decode(&fields); err != nil || fields == nil {
		return Info{}, errors.New("clientInfo must be an object")
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return Info{}, errors.New("invalid clientInfo trailing content")
	}
	var info Info
	for name, rawValue := range fields {
		var destination *string
		switch name {
		case "clientId":
			destination = &info.ClientID
		case "sdkName":
			destination = &info.SDKName
		case "sdkVersion":
			destination = &info.SDKVersion
		case "sdkBuild":
			destination = &info.SDKBuild
		case "os":
			destination = &info.OS
		case "arch":
			destination = &info.Arch
		default:
			return Info{}, errors.New("unknown clientInfo field")
		}
		if json.Unmarshal(rawValue, destination) != nil || !valid(*destination) {
			return Info{}, errors.New("clientInfo fields require 1..128 visible ASCII bytes")
		}
	}
	for _, name := range []string{"clientId", "sdkName", "sdkVersion", "sdkBuild"} {
		if _, exists := fields[name]; !exists {
			return Info{}, errors.New("missing clientInfo field")
		}
	}
	if info.OS == "" {
		info.OS = "unknown"
	}
	if info.Arch == "" {
		info.Arch = "unknown"
	}
	return info, nil
}

func valid(value string) bool {
	if len(value) < 1 || len(value) > 128 {
		return false
	}
	for i := range value {
		if value[i] < '!' || value[i] > '~' {
			return false
		}
	}
	return true
}
