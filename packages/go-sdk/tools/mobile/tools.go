//go:build tools

// Package tools pins the mobile toolchain independently of the SDK dependency graph.
package tools

import (
 _ "github.com/aliyun/wuying-sdk-go/mobile"
 _ "golang.org/x/mobile/bind"
 _ "golang.org/x/mobile/bind/java"
 _ "golang.org/x/mobile/bind/objc"
)
