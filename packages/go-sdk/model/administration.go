package model

import "time"

// CreateDesktopsRequest supports ECD CreateDesktops; zero resource fields select a 4c8g Windows Server 2025 system template.
// Nil billing flags preserve the service defaults; explicit false is transmitted.
type CreateDesktopsRequest struct {
	RegionID       string
	OfficeSiteID   string
	BundleID       string
	PolicyGroupID  string
	DesktopName    string
	Amount         int
	EndUserIDs     []string
	UserAssignMode string
	ChargeType     string
	Period         int
	PeriodUnit     string
	AutoPay        *bool
	AutoRenew      *bool
}

// CreateDesktopsResponse reports acceptance or an order, not readiness or payment.
type CreateDesktopsResponse struct {
	DesktopIDs []string `json:"DesktopId"`
	OrderID    string   `json:"OrderId"`
	RequestID  string   `json:"RequestId"`
	Ready      bool     `json:"ready"`
}

type DesktopCreateOptions struct {
	Wait         bool
	PollInterval time.Duration
}
type WaitDesktopsRequest struct {
	RegionID     string
	DesktopIDs   []string
	PollInterval time.Duration
}
type WaitDesktopsResponse struct {
	DesktopIDs []string
	Ready      bool
}

type GetAuthCodeRequest struct {
	EndUserID      string
	ExternalUserID string
	Policy         string
	AutoCreateUser bool
	TokenType      string
}

type GetAuthCodeResponse struct {
	AuthCode  string
	RequestID string
}

func (r GetAuthCodeResponse) String() string   { return "GetAuthCodeResponse[redacted]" }
func (r GetAuthCodeResponse) GoString() string { return r.String() }
