package model

import (
	"context"
	"net/http"
)

// AuthType represents the type of authentication.
type AuthType int

const (
	AuthTypeAuthCode AuthType = 1 // AuthCode 鉴权
)

// String returns the string representation of the AuthType.
func (t AuthType) String() string {
	switch t {
	case AuthTypeAuthCode:
		return "AuthCode"
	default:
		return "Unknown"
	}
}

// PermissionLevel represents the permission level of a credential.
type PermissionLevel int

const (
	PermissionUser PermissionLevel = 2 // 用户级权限
)

// Credential is the interface that all authentication methods must implement.
type Credential interface {
	Type() AuthType
	PermissionLevel() PermissionLevel
	SignRequest(req *http.Request) error
	IsExpired() bool
	Refresh(ctx context.Context) error
}
