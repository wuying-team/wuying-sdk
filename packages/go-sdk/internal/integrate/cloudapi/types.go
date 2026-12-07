package cloudapi

// GetAuthCodeReq is the request for the GetAuthCode API.
type GetAuthCodeReq struct {
	// EndUserId is the end user ID to generate auth code for.
	EndUserId string
	// ExternalUserId is an optional external user identifier.
	ExternalUserId string
	// Policy is an optional authorization policy (JSON string).
	Policy string
	// AutoCreateUser specifies whether to auto-create the user if not exists.
	AutoCreateUser bool
	// TokenType specifies the type of token to return. Use "LoginToken" to get LoginToken in GetStsToken.
	TokenType string
}

// GetAuthCodeResp is the response from the GetAuthCode API.
type GetAuthCodeResp struct {
	RequestId string     `json:"RequestId"`
	AuthModel *AuthModel `json:"AuthModel"`
}

// AuthModel contains the generated auth code information.
type AuthModel struct {
	AuthCode   string `json:"AuthCode"`
	EndUserId  string `json:"EndUserId"`
	ExpireTime string `json:"ExpireTime"`
}

// GetStsTokenReq is the request for the GetStsToken API.
type GetStsTokenReq struct {
	// AuthCode is the auth code obtained from GetAuthCode. (required)
	AuthCode string
	// ClientId is an optional client identifier.
	ClientId string
	// ClientOS is an optional client OS identifier.
	ClientOS string
	// ClientVersion is an optional client version.
	ClientVersion string
	// ClientIp is an optional client IP.
	ClientIp string
	// Uuid is an optional device UUID.
	Uuid string
}

// GetStsTokenResp is the response from the GetStsToken API.
type GetStsTokenResp struct {
	RequestId     string         `json:"RequestId"`
	StsTokenModel *StsTokenModel `json:"StsTokenModel"`
}

// StsTokenModel contains the STS token and login information.
type StsTokenModel struct {
	SessionId     string `json:"SessionId"`
	StsToken      string `json:"StsToken"`
	TenantId      int64  `json:"TenantId"`
	LoginToken    string `json:"LoginToken"`
	EndUserId     string `json:"EndUserId"`
	ProfileRegion string `json:"ProfileRegion"`
}

// RefreshLoginTokenReq is the request for the RefreshLoginToken API.
type RefreshLoginTokenReq struct {
	// ClientId is the client identifier. (required)
	ClientId string
	// SessionId is the session ID from GetStsToken. (required)
	SessionId string
	// EndUserId is the end user ID from GetStsToken. (required)
	EndUserId string
	// LoginToken is the login token from GetStsToken. (required)
	LoginToken string
	// OfficeSiteId is an optional office site ID.
	OfficeSiteId string
	// LoginIdentifier is an optional login identifier.
	LoginIdentifier string
	// ClientType is an optional client type.
	ClientType string
	// Uuid is an optional device UUID.
	Uuid string
	// ProfileRegion is an optional profile region.
	ProfileRegion string
}

// RefreshLoginTokenResp is the response from the RefreshLoginToken API.
type RefreshLoginTokenResp struct {
	RequestId  string `json:"RequestId"`
	LoginToken string `json:"LoginToken"`
}

// ConsumerUserGetExtTokenReq is the request for the ConsumerUserGetExtToken API.
type ConsumerUserGetExtTokenReq struct {
	LoginRegionId string // Optional login region from the shared credential.
	// SessionId is the session ID from GetStsToken. (required)
	SessionId string
	// LoginToken is the login token from GetStsToken or RefreshLoginToken. (required)
	LoginToken string
	// Uuid is an optional device UUID.
	Uuid string
	// ClientId is an optional client identifier.
	ClientId string
	// ClientType is an optional client type.
	ClientType string
	// PlatformId is an optional platform ID.
	PlatformId int32
}

// TokenInfo contains the IM token and endpoint information.
type TokenInfo struct {
	Token         string `json:"Token"`
	ExpireSeconds int64  `json:"ExpireSeconds"`
	ImApiEndpoint string `json:"ImApiEndpoint"`
	ImWssEndpoint string `json:"ImWssEndpoint"`
	ImUserId      string `json:"ImUserId"`
}

// ConsumerUserGetExtTokenResp is the response from the ConsumerUserGetExtToken API.
type ConsumerUserGetExtTokenResp struct {
	RequestId string     `json:"RequestId"`
	TokenInfo *TokenInfo `json:"TokenInfo"`
}

// DescribeWuyingSdkConfigReq is the request for the DescribeWuyingSdkConfig API.
type DescribeWuyingSdkConfigReq struct {
	// ClientId is the client identifier. (required)
	ClientId string
	// SessionId is the session ID from GetStsToken.
	SessionId string
	// LoginToken is the login token from GetStsToken or RefreshLoginToken. (required)
	LoginToken string
	// ClientType is an optional client type.
	ClientType string
	// ClientVersion is an optional client version.
	ClientVersion string
	// Uuid is an optional device UUID.
	Uuid string
	// AppStreamType is an optional app stream type.
	AppStreamType string
}

// DescribeWuyingSdkConfigResp is the response from the DescribeWuyingSdkConfig API.
type DescribeWuyingSdkConfigResp struct {
	RequestId string `json:"RequestId"`
	// Data contains the IM server endpoint configuration.
	Data *WuyingSdkConfigData `json:"Data"`
}

// WuyingSdkConfigData contains the IM server endpoint configuration.
type WuyingSdkConfigData struct {
	// ImServerHttpPoint is the HTTP API endpoint for IM server.
	ImServerHttpPoint string `json:"ImServerHttpPoint"`
	// ImServerWssPoint is the WebSocket endpoint for IM server.
	ImServerWssPoint string `json:"ImServerWssPoint"`
}

// ListAgentInstancesReq is the request for the ListAgentInstances API (appstream-center::2021-09-03).
type ListAgentInstancesReq struct {
	LoginToken          string
	SessionId           string
	LoginRegionId       string
	ClientId            string
	ClientOS            string
	ClientVersion       string
	ClientChannel       string
	Uuid                string
	AgentInstanceIdList []string
	AgentInstanceName   string
	AgentProviderList   []string
	OsTypeList          []string
	RuntimeTypeList     []string
	AgentPlatform       string   // Optional: agent platform filter, e.g. "ENTERPRISE", "ENTERPRISE_JVS"
	AuthUsers           []string // Optional: filter agents authorized to these end user IDs (serialized as AuthUsers.1, AuthUsers.2 ...)
}

// CreateAgentIMGroupReq is the request for the CreateAgentIMGroup API (appstream-center::2021-09-03, Anonymous).
type CreateAgentIMGroupReq struct {
	MemberUserIDs      []string
	AdminUserIDs       []string
	OwnerUserID        string
	GroupInfo          string // JSON string
	RegionId           string // Optional, defaults to cn-shanghai
	SessionToken       string
	SessionId          string
	LoginToken         string
	SendWelcomeMessage bool // If true, the server sends a welcome message after creation
}

// CreateAgentIMGroupResp is the response from the CreateAgentIMGroup API.
type CreateAgentIMGroupResp struct {
	RequestId string            `json:"RequestId"`
	Data      *AgentIMGroupData `json:"Data"`
}

// AgentIMGroupData contains the created IM group information.
type AgentIMGroupData struct {
	GroupID    string `json:"GroupID"`
	GroupName  string `json:"GroupName"`
	CreateTime string `json:"CreateTime"`
}

// DismissAgentIMGroupReq is the request for the DismissAgentIMGroup API (appstream-center::2021-09-03, Anonymous).
type DismissAgentIMGroupReq struct {
	GroupId       string
	LoginToken    string
	SessionId     string
	SessionToken  string
	OperatorUid   string
	LoginRegionId string
}

// DismissAgentIMGroupResp is the response from the DismissAgentIMGroup API.
type DismissAgentIMGroupResp struct {
	RequestId string `json:"RequestId"`
	Data      bool   `json:"Data"`
}

// ListAgentInstancesResp is the response from the ListAgentInstances API.
type ListAgentInstancesResp struct {
	RequestId  string              `json:"RequestId"`
	TotalCount int                 `json:"TotalCount"`
	Data       []AgentInstanceItem `json:"Data"`
}

// BatchGetOperationTaskReq is the request for the BatchGetOperationTask API (ecd::2025-07-30, Anonymous).
type BatchGetOperationTaskReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
	TaskIds       []string
}

// BatchGetOperationTaskResp is the response from the BatchGetOperationTask API.
type BatchGetOperationTaskResp struct {
	RequestId      string          `json:"RequestId"`
	OperationTasks []OperationTask `json:"OperationTasks"`
}

// GetOperationTaskReq is the request for the GetOperationTask API (ecd::2025-07-30, Anonymous).
type GetOperationTaskReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
	TaskId        string
}

// GetOperationTaskResp is the response from the GetOperationTask API.
type GetOperationTaskResp struct {
	RequestId     string         `json:"RequestId"`
	OperationTask *OperationTask `json:"OperationTask"`
}

// OperationTask contains the skill operation task information.
type OperationTask struct {
	TaskId          string `json:"TaskId"`
	SkillId         string `json:"SkillId"`
	OperationType   string `json:"OperationType"`
	OperationStatus string `json:"OperationStatus"`
	ErrorMsg        string `json:"ErrorMsg"`
	GmtComplete     string `json:"GmtComplete"`
	SkillName       string `json:"SkillName"`
}

// ListCategoriesReq is the request for the ListCategories API (ecd::2025-07-30, Anonymous).
type ListCategoriesReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
}

// ListCategoriesResp is the response from the ListCategories API.
type ListCategoriesResp struct {
	RequestId  string         `json:"RequestId"`
	Categories []CategoryItem `json:"Categories"`
}

// CategoryItem represents a single category in the ListCategories response.
type CategoryItem struct {
	CategoryId   string `json:"CategoryId"`
	CategoryName string `json:"CategoryName"`
}

// SetSkillEnabledReq is the request for the SetSkillEnabled API (ecd::2025-07-30, Anonymous).
type SetSkillEnabledReq struct {
	SubAgentProvider string
	LoginToken       string
	SessionId        string
	LoginRegionId    string
	DesktopId        string
	SkillNames       []string
	Enabled          bool
}

// SetSkillEnabledResp is the response from the SetSkillEnabled API.
type SetSkillEnabledResp struct {
	RequestId string               `json:"RequestId"`
	Data      *SetSkillEnabledData `json:"Data"`
}

// SetSkillEnabledData contains the task IDs from the SetSkillEnabled response.
type SetSkillEnabledData struct {
	TaskIds []string `json:"TaskIds"`
}

// ListInstalledSkillsReq is the request for the ListInstalledSkills API (ecd::2025-07-30, Anonymous).
type ListInstalledSkillsReq struct {
	SubAgentProvider string
	LoginToken       string
	SessionId        string
	LoginRegionId    string
	DesktopId        string
	CategoryId       string
	SkillName        string
}

// ListInstalledSkillsResp is the response from the ListInstalledSkills API.
type ListInstalledSkillsResp struct {
	RequestId       string               `json:"RequestId"`
	InstalledSkills []InstalledSkillItem `json:"InstalledSkills"`
}

// InstalledSkillItem represents a single installed skill in the ListInstalledSkills response.
type InstalledSkillItem struct {
	SkillId         string              `json:"SkillId"`
	SkillName       string              `json:"SkillName"`
	Slug            string              `json:"Slug"`
	Version         string              `json:"Version"`
	DisplayName     string              `json:"DisplayName"`
	Description     string              `json:"Description"`
	SkillSummary    string              `json:"SkillSummary"`
	SkillIcon       string              `json:"SkillIcon"`
	SkillIconUrl    string              `json:"SkillIconUrl"`
	CategoryId      string              `json:"CategoryId"`
	CategoryName    string              `json:"CategoryName"`
	UserEnabled     bool                `json:"UserEnabled"`
	AdminEnabled    bool                `json:"AdminEnabled"`
	GmtInstalled    string              `json:"GmtInstalled"`
	OperationStatus string              `json:"OperationStatus"`
	OperationType   string              `json:"OperationType"`
	SupplierType    string              `json:"SupplierType"`
	Author          string              `json:"Author"`
	SourceMarket    string              `json:"SourceMarket"`
	SourceLink      string              `json:"SourceLink"`
	GmtCreated      string              `json:"GmtCreated"`
	Tags            []InstalledSkillTag `json:"Tags"`
	SupportOSList   []InstalledSkillTag `json:"SupportOSList"`
	TaskId          string              `json:"TaskId"`
	AutoInstall     bool                `json:"AutoInstall"`
}

// InstalledSkillTag represents a tag item in installed skill information.
type InstalledSkillTag struct {
	TagId    string `json:"TagId"`
	TagValue string `json:"TagValue"`
}

// GetSkillReq is the request for the GetSkill API (ecd::2025-07-30, Anonymous).
type GetSkillReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
	SkillId       string
	SkillChannel  string
}

// GetSkillResp is the response from the GetSkill API.
type GetSkillResp struct {
	RequestId string     `json:"RequestId"`
	Skill     *SkillInfo `json:"Skill"`
}

// SkillInfo contains the detailed skill information.
type SkillInfo struct {
	SkillId        string     `json:"SkillId"`
	DefaultVersion string     `json:"DefaultVersion"`
	Slug           string     `json:"Slug"`
	Description    string     `json:"Description"`
	SkillName      string     `json:"SkillName"`
	DisplayName    string     `json:"DisplayName"`
	SkillIconUrl   string     `json:"SkillIconUrl"`
	CategoryName   string     `json:"CategoryName"`
	Tags           []SkillTag `json:"Tags"`
	SupportOSList  []SkillTag `json:"SupportOSList"`
	SupplierType   string     `json:"SupplierType"`
	SourceMarket   string     `json:"SourceMarket"`
}

// ListSkillsReq is the request for the ListSkills API (ecd::2025-07-30, Anonymous).
type ListSkillsReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
	SkillIds      []string
	PageSize      int32
	PageNumber    int32
	SupplierType  string
	SkillChannel  string
	CategoryId    string
	Filter        string
}

// ListSkillsResp is the response from the ListSkills API.
type ListSkillsResp struct {
	RequestId string      `json:"RequestId"`
	Skills    []SkillItem `json:"Skills"`
}

// SkillItem represents a single skill in the ListSkills response.
type SkillItem struct {
	SkillId        string     `json:"SkillId"`
	SkillName      string     `json:"SkillName"`
	Slug           string     `json:"Slug"`
	SkillIconUrl   string     `json:"SkillIconUrl"`
	DisplayName    string     `json:"DisplayName"`
	CategoryName   string     `json:"CategoryName"`
	Tags           []SkillTag `json:"Tags"`
	SupportOSList  []SkillTag `json:"SupportOSList"`
	DefaultVersion string     `json:"DefaultVersion"`
	Description    string     `json:"Description"`
	SupplierType   string     `json:"SupplierType"`
	SourceMarket   string     `json:"SourceMarket"`
	Enable         string     `json:"Enable"`
}

// SkillTag represents a tag item in skill information.
type SkillTag struct {
	TagId    string `json:"TagId"`
	TagValue string `json:"TagValue"`
	TagType  string `json:"TagType"`
}

// AgentInstanceItem represents a single agent instance in the ListAgentInstances response.
type AgentInstanceItem struct {
	AliUid              int64                     `json:"AliUid"`
	AgentInstanceId     string                    `json:"AgentInstanceId"`
	AgentProvider       string                    `json:"AgentProvider"`
	AgentInstanceName   string                    `json:"AgentInstanceName"`
	AgentInstanceStatus string                    `json:"AgentInstanceStatus"`
	AvatarUrl           string                    `json:"AvatarUrl"`
	Description         string                    `json:"Description"`
	RuntimeId           string                    `json:"RuntimeId"`
	RuntimeType         string                    `json:"RuntimeType"`
	RegionId            string                    `json:"RegionId"`
	OsType              string                    `json:"OsType"`
	AgentImId           string                    `json:"AgentImId"`
	SimplePersonaType   string                    `json:"SimplePersonaType"`
	SimpleModelType     string                    `json:"SimpleModelType"`
	AgentPlatform       string                    `json:"AgentPlatform"`
	RuntimeResourceInfo *RuntimeResourceInfoEntry `json:"RuntimeResourceInfo,omitempty"`
}

// RuntimeResourceInfoEntry contains runtime resource information for an agent instance.
type RuntimeResourceInfoEntry struct {
	ResourceId      string `json:"ResourceId"`
	ResourceStatus  string `json:"ResourceStatus"`
	ResourceName    string `json:"ResourceName"`
	LocalDeviceName string `json:"LocalDeviceName"`
}

// ===== Credit API Types =====

// DescribeCreditPackageAgentsReq is the request for the AnonymousDescribeCreditPackageAgents API (ecd::2020-10-02, Anonymous).
type DescribeCreditPackageAgentsReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
	AgentType     string   // Optional: agent type filter
	AgentIds      []string // Optional: specific agent IDs, max 100
	FillAgent     bool     // Optional: whether to fill agent info in response
}

// DescribeCreditPackageAgentsResp is the response from the AnonymousDescribeCreditPackageAgents API.
type DescribeCreditPackageAgentsResp struct {
	RequestId string                   `json:"RequestId"`
	Agents    []CreditPackageAgentItem `json:"Agents"`
}

// CreditPackageAgentItem represents an agent bound to a credit package.
type CreditPackageAgentItem struct {
	AgentId     string `json:"AgentId"`
	UsedCredit  string `json:"UsedCredit"`
	TotalCredit string `json:"TotalCredit"`
	ExpiredTime string `json:"ExpiredTime"`
}

// DescribeCreditUsageInfoReq is the request for the AnonymousDescribeCreditUsageInfo API (ecd::2020-10-02, Anonymous).
type DescribeCreditUsageInfoReq struct {
	LoginToken    string
	SessionId     string
	LoginRegionId string
	UsageType     string   // Optional: usage type filter
	InstanceIds   []string // Optional: specific instance IDs, max 100
	FillInstance  bool     // Optional: whether to fill instance info in response
}

// DescribeCreditUsageInfoResp is the response from the AnonymousDescribeCreditUsageInfo API.
type DescribeCreditUsageInfoResp struct {
	RequestId     string                `json:"RequestId"`
	UsageInfoList []CreditUsageInfoItem `json:"UsageInfoList"`
}

// CreditUsageInfoItem represents a single usage info entry in the DescribeCreditUsageInfo response.
type CreditUsageInfoItem struct {
	UsageInfoKey string          `json:"UsageInfoKey"`
	UsageInfo    CreditUsageData `json:"UsageInfo"`
}

// CreditTrendItem represents a single data point in the credit usage trend list (User usage mode).
type CreditTrendItem struct {
	UsedCredit int64  `json:"UsedCredit"`
	TimePoint  string `json:"TimePoint"`
}

// CreditUsageData contains the credit usage details.
// Fields differ depending on the UsageType requested (Agent vs User).
// PeriodTotalCredit / PeriodUsedCredit 为 POP 返回原始值（待路由层除以 100000 换算成积分）。
type CreditUsageData struct {
	// Common fields
	TotalUsedCredit int64 `json:"TotalUsedCredit"`
	DayUsedCredit   int64 `json:"DayUsedCredit"`
	WeekUsedCredit  int64 `json:"WeekUsedCredit"`

	// 周期内额度与已用量（原始值，需除以 100000 换算）
	PeriodTotalCredit int64 `json:"PeriodTotalCredit"`
	PeriodUsedCredit  int64 `json:"PeriodUsedCredit"`

	// Agent mode only
	TotalCredit int64 `json:"TotalCredit"`
	WarnPercent int32 `json:"WarnPercent"`

	// User mode only
	CurrentRemainCredit int64             `json:"CurrentRemainCredit"`
	CurrentInstanceId   string            `json:"CurrentInstanceId"`
	RemainCredit        int64             `json:"RemainCredit"`
	CurrentTotalCredit  int64             `json:"CurrentTotalCredit"`
	CurrentUsedCredit   int64             `json:"CurrentUsedCredit"`
	CreditTrendList     []CreditTrendItem `json:"CreditTrendList"`
}

// ===== Skill Extension API Types =====

// ListIdentityAuthedSkillsReq is the request for the ListAgentAuthedSkills API (ecd::2025-07-30, Anonymous).
type ListIdentityAuthedSkillsReq struct {
	SubAgentProvider string
	LoginToken       string
	SessionId        string
	LoginRegionId    string
	IdentityId       string // Required: desktop ID
	SkillChannel     string // Optional
	AgentPlatform    string // Optional
	AgentProvider    string // Optional
	ClientId         string // Optional
	ClientOS         string // Optional
	ClientVersion    string // Optional
}

// ListIdentityAuthedSkillsResp is the response from the ListAgentAuthedSkills API.
type ListIdentityAuthedSkillsResp struct {
	RequestId  string            `json:"RequestId"`
	Skills     []AuthedSkillItem `json:"Skills"`
	TotalCount int32             `json:"TotalCount"`
}

// AuthedSkillItem represents a single authorized skill in the ListAgentAuthedSkills response.
type AuthedSkillItem struct {
	SkillId            string     `json:"SkillId"`
	AutoInstall        bool       `json:"AutoInstall"`
	Channel            string     `json:"Channel"`
	SkillName          string     `json:"SkillName"`
	Slug               string     `json:"Slug"`
	DisplayName        string     `json:"DisplayName"`
	Description        string     `json:"Description"`
	SkillIcon          string     `json:"SkillIcon"`
	SkillIconUrl       string     `json:"SkillIconUrl"`
	SkillSummary       string     `json:"SkillSummary"`
	CategoryId         string     `json:"CategoryId"`
	CategoryName       string     `json:"CategoryName"`
	CategoryIcon       string     `json:"CategoryIcon"`
	SupplierType       string     `json:"SupplierType"`
	Author             string     `json:"Author"`
	SourceMarket       string     `json:"SourceMarket"`
	SourceLink         string     `json:"SourceLink"`
	GmtCreated         string     `json:"GmtCreated"`
	Version            string     `json:"Version"`
	AdminEnabled       bool       `json:"AdminEnabled"`
	SupportOSList      []string   `json:"SupportOSList"`
	IdentityResourceId string     `json:"IdentityResourceId"`
	Installed          bool       `json:"Installed"`
	UserEnabled        bool       `json:"UserEnabled"`
	GmtInstalled       string     `json:"GmtInstalled"`
	TaskId             string     `json:"TaskId"`
	OperationStatus    string     `json:"OperationStatus"`
	OperationType      string     `json:"OperationType"`
	TriggerWords       []string   `json:"TriggerWords"`
	Tags               []SkillTag `json:"Tags"`
}

// EntInstallSkillsReq is the request for the EntInstallSkills API (ecd::2025-07-30, Anonymous).
type EntInstallSkillsReq struct {
	SubAgentProvider string
	LoginToken       string
	SessionId        string
	LoginRegionId    string
	IdentityId       string // Required: desktop ID
	SkillIds         []string
	AgentProvider    string // Optional
	AgentPlatform    string // Optional
}

// EntInstallSkillsResp is the response from the EntInstallSkills API.
type EntInstallSkillsResp struct {
	RequestId       string             `json:"RequestId"`
	OperationTasks  []EntOperationTask `json:"OperationTasks"`
	SkippedSkillIds []string           `json:"SkippedSkillIds"`
}

// EntOperationTask represents an operation task in EntInstallSkills/EntUninstallSkills response.
type EntOperationTask struct {
	SkillId string `json:"SkillId"`
	TaskId  string `json:"TaskId"`
}

// UninstallSkillInfo contains skill identification for uninstall operations.
type UninstallSkillInfo struct {
	SkillId   string
	SkillName string
}

// EntUninstallSkillsReq is the request for the EntUninstallSkills API (ecd::2025-07-30, Anonymous).
type EntUninstallSkillsReq struct {
	SubAgentProvider string
	LoginToken       string
	SessionId        string
	LoginRegionId    string
	IdentityId       string               // Required: desktop ID
	SkillInfos       []UninstallSkillInfo // Changed from SkillIds []string
	AgentProvider    string               // Optional
	AgentPlatform    string               // Optional
}

// EntUninstallSkillsResp is the response from the EntUninstallSkills API.
type EntUninstallSkillsResp struct {
	RequestId       string             `json:"RequestId"`
	OperationTasks  []EntOperationTask `json:"OperationTasks"`
	SkippedSkillIds []string           `json:"SkippedSkillIds"`
}

// ===== Desktop API Types (ecd::2020-10-02) =====

// DescribeDesktopsReq is the request for the DescribeDesktops API (ecd::2020-10-02).
// Parameters are encoded as query string (repeatList convention for DesktopId).
type DescribeDesktopsReq struct {
	RegionId        string   // Required, default "cn-shanghai"
	ClientId        string   // Required
	LoginToken      string   // Optional
	SessionId       string   // Optional
	DesktopIds      []string // Optional, max 100, encoded as DesktopId.N (repeatList)
	QueryFotaUpdate bool     // Optional
	ProtocolType    string   // Optional, "0"=HDX, "1"=ASP, default "1"
	MaxResults      int32    // Optional
	NextToken       string   // Optional
}

// DescribeDesktopsResp is the response from the DescribeDesktops API.
type DescribeDesktopsResp struct {
	RequestId string             `json:"RequestId"`
	NextToken string             `json:"NextToken"`
	Desktops  []DesktopInfoEntry `json:"Desktops"`
}

// DesktopInfoEntry represents a single desktop entry in the DescribeDesktops response.
type DesktopInfoEntry struct {
	DesktopId     string             `json:"DesktopId"`
	DesktopName   string             `json:"DesktopName"`
	DesktopStatus string             `json:"DesktopStatus"`
	FotaUpdate    *FotaUpdateDetails `json:"FotaUpdate"`
}

// FotaUpdateDetails contains FOTA upgrade detail info returned by DescribeDesktops.
type FotaUpdateDetails struct {
	NewDcdVersion     string `json:"NewDcdVersion"`
	CurrentAppVersion string `json:"CurrentAppVersion"`
	NewAppVersion     string `json:"NewAppVersion"`
	ReleaseNote       string `json:"ReleaseNote"`
	Size              int64  `json:"Size"`
}

// ApproveFotaUpdateReq is the request for the ApproveFotaUpdate API (ecd::2020-10-02).
// Parameters are encoded as query string.
type ApproveFotaUpdateReq struct {
	RegionId     string // Required, default "cn-shanghai"
	ClientId     string // Required
	LoginToken   string // Required
	SessionId    string // Optional
	DesktopId    string // Optional
	AppVersion   string // Required
	Uuid         string // Optional, backend name: clientUuid
	TargetStatus string // Optional
}

// ApproveFotaUpdateResp is the response from the ApproveFotaUpdate API.
type ApproveFotaUpdateResp struct {
	RequestId string `json:"RequestId"`
}

// GenerateSceneUrlReq is the request for the GenerateSceneUrl API (ecd::2020-10-02).
// Parameters are encoded as query string.
type GenerateSceneUrlReq struct {
	RegionId   string // Required, default "cn-shanghai"
	ClientId   string // Required
	LoginToken string // Required
	SessionId  string // Optional
	DesktopId  string // Required
	Scene      string // Optional
	ClientOS   string // Optional
	ClientType string // Optional
	Uuid       string // Optional
}

// GenerateSceneUrlResp is the response from the GenerateSceneUrl API.
type GenerateSceneUrlResp struct {
	RequestId  string `json:"RequestId"`
	Url        string `json:"Url"`
	ExpireTime string `json:"ExpireTime"`
}

// DescribeUserResourceFeaturesReq is the request for the DescribeUserResourceFeatures API (ecd::2020-10-02, Anonymous).
// Used internally to query available features (scenes) for a desktop resource.
type DescribeUserResourceFeaturesReq struct {
	RegionId        string
	ClientId        string
	LoginToken      string
	SessionId       string
	FeatureTypeList []string       // Fixed: ["PORT_SERVICE"]
	Resources       []ResourceItem // Resources to query
}

// ResourceItem represents a resource entry in the DescribeUserResourceFeatures request.
type ResourceItem struct {
	ResourceType string // "DESKTOP"
	ResourceId   string // desktopId
}

// DescribeUserResourceFeaturesResp is the response from the DescribeUserResourceFeatures API.
type DescribeUserResourceFeaturesResp struct {
	RequestId string                `json:"RequestId"`
	Success   bool                  `json:"Success"`
	Count     int                   `json:"Count"`
	Data      []ResourceFeatureData `json:"Data"`
}

// ResourceFeatureData represents feature data for a single resource.
type ResourceFeatureData struct {
	ResourceId       string            `json:"ResourceId"`
	ResourceType     string            `json:"ResourceType"`
	ResourceFeatures []ResourceFeature `json:"ResourceFeatures"`
}

// ResourceFeature represents a feature type group within a resource.
type ResourceFeature struct {
	FeatureType string        `json:"FeatureType"`
	FeatureList []FeatureItem `json:"FeatureList"`
}

// FeatureItem represents a single feature entry.
type FeatureItem struct {
	Icon          string `json:"Icon"`
	FeatureId     string `json:"FeatureId"`
	FeatureName   string `json:"FeatureName"`
	FeatureScene  string `json:"FeatureScene"`
	FeatureGroup  string `json:"FeatureGroup"`
	FeatureStatus string `json:"FeatureStatus"`
}
