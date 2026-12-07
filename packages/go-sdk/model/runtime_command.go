package model

type RunCommandRequest struct {
	RegionID        string   `json:"regionId"`
	DesktopIDs      []string `json:"desktopIds"`
	Type            string   `json:"type"`
	CommandContent  string   `json:"commandContent"`
	ContentEncoding string   `json:"contentEncoding,omitempty"`
	TimeoutSeconds  int64    `json:"timeoutSeconds,omitempty"`
	EndUserID       string   `json:"endUserId,omitempty"`
	CommandRole     string   `json:"commandRole,omitempty"`
	PollIntervalMs  int64    `json:"pollIntervalMs,omitempty"`
}
type SubscribeCommandRequest struct {
	RegionID       string   `json:"regionId"`
	DesktopIDs     []string `json:"desktopIds"`
	InvokeID       string   `json:"invokeId"`
	PollIntervalMs int64    `json:"pollIntervalMs,omitempty"`
}
type RuntimeCommandReceipt struct {
	RegionID   string   `json:"regionId"`
	DesktopIDs []string `json:"desktopIds"`
	InvokeID   string   `json:"invokeId"`
	RequestID  string   `json:"requestId"`
}

// Output is a replacement snapshot, not an appendable delta. ExitCode is a decimal int64 string.
type CommandDesktopResult struct {
	DesktopID          string `json:"desktopId"`
	Status             string `json:"status"`
	Terminal           bool   `json:"terminal"`
	Success            bool   `json:"success"`
	Output             string `json:"output"`
	OutputTruncated    bool   `json:"outputTruncated"`
	Dropped            int64  `json:"dropped"`
	ExitCode           string `json:"exitCode,omitempty"`
	ErrorCode          string `json:"errorCode,omitempty"`
	ErrorInfo          string `json:"errorInfo,omitempty"`
	ErrorInfoTruncated bool   `json:"errorInfoTruncated,omitempty"`
}
type RuntimeCommandEvent struct {
	Kind         string                 `json:"kind"`
	Receipt      RuntimeCommandReceipt  `json:"receipt"`
	Result       *CommandDesktopResult  `json:"result,omitempty"`
	Results      []CommandDesktopResult `json:"results,omitempty"`
	AllSucceeded bool                   `json:"allSucceeded,omitempty"`
}
type RuntimeCommandListener struct {
	OnEvent func(RuntimeCommandEvent)
	OnError func(error)
}

// Unsubscribe stops local observation only, never the remote command.
type RuntimeCommandSubscription interface {
	Subscription
	Receipt() RuntimeCommandReceipt
}
