package model

// AgentStatus represents the online status of an agent (from OpenIM)
type AgentStatus string

const (
	AgentStatusOnline   AgentStatus = "online"  // 在线
	AgentStatusOffline  AgentStatus = "offline" // 离线
	AgentStatusReady    AgentStatus = "ready"
	AgentStatusBuilding AgentStatus = "building"
	AgentStatusError    AgentStatus = "error"
	AgentStatusUnknown  AgentStatus = "unknown"
)

// AgentPlatform represents the platform type of an agent.
type AgentPlatform string

const (
	// AgentPlatformEnterprise represents the enterprise platform.
	AgentPlatformEnterprise AgentPlatform = "ENTERPRISE"
	// AgentPlatformEnterpriseJVS represents the enterprise JVS platform.
	AgentPlatformEnterpriseJVS AgentPlatform = "ENTERPRISE_JVS"
)

// RuntimeResourceInfo contains runtime resource information for an agent.
type RuntimeResourceInfo struct {
	ResourceId      string `json:"resource_id"`
	ResourceStatus  string `json:"resource_status"`
	ResourceName    string `json:"resource_name"`
	LocalDeviceName string `json:"local_device_name"`
}

// AgentFotaUpdate 表示 Agent 可用的 FOTA 升级信息
// 仅在 GetAgentListRequest.QueryFotaUpdate=true 时填充
type AgentFotaUpdate struct {
	// 可升级的目标 FOTA 版本（来自 POP DescribeDesktops 的 NewDcdVersion）
	NewFotaVersion string
	// 当前 FOTA 版本（来自 POP DescribeDesktops 的 CurrentAppVersion）
	CurrentFotaVersion string
}
