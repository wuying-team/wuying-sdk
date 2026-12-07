package manager

import (
	"github.com/aliyun/wuying-sdk-go/model"
)

// --- Agent Request Types ---

type GetAgentStatusRequest struct {
	AgentID string `json:"agent_id"`
}

// --- Skill Request Types ---

type ListCategoriesRequest struct {
	// No parameters needed
}

type ListSkillsRequest struct {
	SkillIDs     []string `json:"skill_ids,omitempty"`     // Optional: filter by skill IDs
	SupplierType string   `json:"supplier_type,omitempty"` // Optional: filter by supplier type
	SkillChannel string   `json:"skill_channel,omitempty"` // Optional: filter by skill channel
	CategoryId   string   `json:"category_id,omitempty"`   // Optional: filter by category ID
	Filter       string   `json:"filter,omitempty"`        // Optional: fuzzy search filter
	PageSize     int32    `json:"page_size,omitempty"`     // Optional: page size
	PageNumber   int32    `json:"page_number,omitempty"`   // Optional: page number
}

type ListInstalledSkillsRequest struct {
	// SubAgentProvider selects the native skill owner; nil preserves the server default.
	SubAgentProvider *string `json:"sub_agent_provider,omitempty"`
	RuntimeId        string  `json:"runtime_id,omitempty"`  // Agent 的 RuntimeId（优先使用）
	DesktopID        string  `json:"desktop_id,omitempty"`  // Deprecated: 请使用 RuntimeId
	CategoryID       string  `json:"category_id,omitempty"` // Optional: filter by category ID
	SkillName        string  `json:"skill_name,omitempty"`  // Optional: filter by skill name
}

type SetSkillEnabledRequest struct {
	// SubAgentProvider selects the native skill owner; nil preserves the server default.
	SubAgentProvider *string  `json:"sub_agent_provider,omitempty"`
	RuntimeId        string   `json:"runtime_id,omitempty"` // Agent 的 RuntimeId（优先使用）
	DesktopID        string   `json:"desktop_id,omitempty"` // Deprecated: 请使用 RuntimeId
	SkillNames       []string `json:"skill_names"`          // Required: skill names to enable/disable
	Enabled          bool     `json:"enabled"`              // Required: true to enable, false to disable
}

// ListAgentAuthedSkillsRequest is the request for ListAgentAuthedSkills.
type ListAgentAuthedSkillsRequest struct {
	// SubAgentProvider selects the native skill owner; nil preserves the server default.
	SubAgentProvider *string `json:"sub_agent_provider,omitempty"`
	RuntimeId        string  `json:"runtime_id"`               // Required: Agent 的 RuntimeId
	AgentPlatform    string  `json:"agent_platform,omitempty"` // Optional: e.g. "ENTERPRISE", "ENTERPRISE_JVS"
	AgentProvider    string  `json:"agent_provider,omitempty"` // Optional: e.g. "OpenClaw", "JVSClaw"
}

// EntInstallSkillsRequest is the request for EntInstallSkills.
type EntInstallSkillsRequest struct {
	// SubAgentProvider selects the native skill owner; nil preserves the server default.
	SubAgentProvider *string  `json:"sub_agent_provider,omitempty"`
	AgentProvider    string   `json:"agent_provider,omitempty"`
	AgentPlatform    string   `json:"agent_platform,omitempty"`
	RuntimeId        string   `json:"runtime_id"` // Required: Agent 的 RuntimeId
	SkillIDs         []string `json:"skill_ids"`  // Required: skill IDs to install
}

// EntUninstallSkillsRequest is the request for EntUninstallSkills.
type EntUninstallSkillsRequest struct {
	// SubAgentProvider selects the native skill owner; nil preserves the server default.
	SubAgentProvider *string                    `json:"sub_agent_provider,omitempty"`
	AgentProvider    string                     `json:"agent_provider,omitempty"`
	AgentPlatform    string                     `json:"agent_platform,omitempty"`
	RuntimeId        string                     `json:"runtime_id"`  // Required: Agent 的 RuntimeId
	SkillInfos       []model.UninstallSkillInfo `json:"skill_infos"` // Required: skill infos to uninstall
}

// --- Credit Request Types ---

type DescribeCreditPackageAgentsRequest struct {
	// FillAgentSet distinguishes explicit false from the Node default true in CreditManager.
	FillAgentSet bool     `json:"-"`
	AgentType    string   `json:"agent_type,omitempty"` // Optional: agent type filter
	AgentIds     []string `json:"agent_ids,omitempty"`  // Optional: specific agent IDs
	FillAgent    bool     `json:"fill_agent,omitempty"` // Optional: whether to fill agent info
}

type DescribeCreditUsageInfoRequest struct {
	UsageType string   `json:"usage_type,omitempty"` // Optional: usage type filter
	AgentIds  []string `json:"agent_ids,omitempty"`  // Optional: Agent ID 列表，从 Agent 详情获取
	FillAgent bool     `json:"fill_agent,omitempty"` // Optional: whether to fill agent info
}

// --- Model Config Request Types ---

// --- Desktop Request Types ---

// describeDesktopsRequest is the internal request for DescribeDesktops.
type describeDesktopsRequest struct {
	DesktopIds      []string
	QueryFotaUpdate bool
	ProtocolType    string
	MaxResults      int32
	NextToken       string
	RegionId        string
}

// ApproveFotaUpdateRequest is the request for ApproveFotaUpdate.
type ApproveFotaUpdateRequest struct {
	// Agent 运行资源 ID（来自 agent.RuntimeResourceInfo.ResourceId）
	ResourceId string `json:"resource_id"`
	// 目标应用版本（来自 agent.FotaUpdate.NewFotaVersion 或 NewAppVersion）
	AppVersion string `json:"app_version"`
	// 客户端 UUID（可选）
	Uuid string `json:"uuid,omitempty"`
	// 目标状态（可选）
	TargetStatus string `json:"target_status,omitempty"`
	// 区域 ID，默认 cn-shanghai
	RegionId string `json:"region_id,omitempty"`
}

// GenerateSceneUrlRequest is the request for GenerateSceneUrl.
type GenerateSceneUrlRequest struct {
	// 桌面ID（即 Agent 的 ResourceId），必填
	DesktopId string `json:"desktop_id"`
	// 区域 ID，默认 cn-shanghai
	RegionId string `json:"region_id,omitempty"`
	// 场景标识（如 app-0a9mg1hbum7mueze1）
	Scene string `json:"scene,omitempty"`
	// 客户端OS
	ClientOS string `json:"client_os,omitempty"`
	// 客户端类型
	ClientType string `json:"client_type,omitempty"`
	// 客户端UUID
	Uuid string `json:"uuid,omitempty"`
}

// GenerateSceneUrlResponse is the response for GenerateSceneUrl.
type GenerateSceneUrlResponse struct {
	Items      []model.SceneURLItem `json:"items"`
	RequestId  string               `json:"request_id,omitempty"`
	Url        string               `json:"url,omitempty"`
	ExpireTime string               `json:"expire_time,omitempty"`
}

// --- Response Types ---
