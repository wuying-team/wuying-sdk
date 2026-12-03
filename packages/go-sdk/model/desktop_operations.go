package model

// DesktopOperationRequest targets explicit desktops only. Fields unsupported by
// the selected operation/authentication mode are rejected instead of ignored.
type DesktopOperationRequest struct {
	RegionID    string
	DesktopIDs  []string
	ClientToken string // User-mode token, ASCII 1..64; empty generates one UUID per call.
	StoppedMode string // Administrator stop only: StopCharging or KeepCharging.
	OSUpdate    *bool  // Stop/reboot only; nil preserves omission.
	ImageID     string // Reset: required for users; empty preserves administrator service defaults.
	OperateType string // Reset only: explicit "replace" replaces the data disk.
}
type DesktopOperationItem struct {
	DesktopID string `json:"desktopId"`
	Code      string `json:"code"`
	Accepted  bool   `json:"accepted"`
}

// DesktopOperationResponse reports request/per-desktop acceptance, not completion.
type DesktopOperationResponse struct {
	RequestID string                 `json:"requestId"`
	Results   []DesktopOperationItem `json:"results,omitempty"`
}
