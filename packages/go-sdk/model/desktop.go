package model

// ProtocolType 桌面协议类型
//
// 取值范围:
//   - "0" = HDX 协议
//   - "1" = ASP 协议（默认）
//
// 该值用于 DescribeDesktops 接口的 ProtocolType 入参。
type ProtocolType string

const (
	// ProtocolTypeHDX HDX 协议
	ProtocolTypeHDX ProtocolType = "0"
	// ProtocolTypeASP ASP 协议（默认）
	ProtocolTypeASP ProtocolType = "1"
)

// FotaUpdate FOTA 升级信息。
// 当桌面有新版本可用时，由 DescribeDesktops 接口在 QueryFotaUpdate=true 时返回。
type FotaUpdate struct {
	// NewDcdVersion 新的 DCD 版本号。
	NewDcdVersion string `json:"new_dcd_version"`
	// CurrentAppVersion 当前应用版本。
	CurrentAppVersion string `json:"current_app_version"`
	// NewAppVersion 目标应用版本。
	NewAppVersion string `json:"new_app_version"`
	// ReleaseNote 发布说明。
	ReleaseNote string `json:"release_note"`
	// Size 升级包大小（字节）。
	Size int64 `json:"size"`
}

// Desktop 桌面实例。
type Desktop struct {
	// DesktopId 桌面实例 ID。
	DesktopId string `json:"desktop_id"`
	// DesktopName 桌面名称。
	DesktopName string `json:"desktop_name"`
	// Status 桌面状态（来自 DesktopStatus）。
	Status string `json:"status"`
	// FotaUpdate FOTA 升级信息，仅在请求方设置 QueryFotaUpdate=true 且后端返回时存在。
	FotaUpdate *FotaUpdate `json:"fota_update,omitempty"`
}

// DesktopList 桌面列表（支持分页）。
type DesktopList struct {
	// Desktops 桌面列表。
	Desktops []*Desktop `json:"desktops"`
	// NextToken 下一页 Token，空表示没有下一页。
	NextToken string `json:"next_token,omitempty"`
}
