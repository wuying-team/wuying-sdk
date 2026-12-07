package interfaces

import (
	"context"

	"github.com/aliyun/wuying-sdk-go/config"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/model"
)

// Container provides access to all shared singletons.
// This is the single dependency each component receives.
type Container interface {
	Config() config.Config
	Credential() model.Credential
	AppstreamClient() *cloudapi.AnonymousClient
	SkillMgmtClient() *cloudapi.AnonymousClient
	SalesClient() *cloudapi.AnonymousClient
	// SalesClientForRegion returns a sales API client for the given regionId.
	// When regionId is empty, returns the default cn-shanghai client.
	SalesClientForRegion(regionId string) *cloudapi.AnonymousClient
	SkillRouter() SkillRouter
	SkillService() SkillService
	CreditRouter() CreditRouter
	CreditService() CreditService
	DesktopRoutes() DesktopRoutes
	DesktopService() DesktopService
	CloudAPIClient() *cloudapi.Client
	CheckOpen() error
}

// SkillRouter defines the routing interface for skill-related operations.
type SkillRouter interface {
	GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error)
	ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error)
	ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error)
	ListCategories(ctx context.Context) ([]*model.SkillCategory, error)
	SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error)
	GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error)
	BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error)
	ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error)
	EntInstallSkills(ctx context.Context, identityId string, skillIDs []string) (*model.EntInstallSkillsResult, error)
	EntUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) (*model.EntUninstallSkillsResult, error)
}

// SkillService defines the service interface for skill-related business logic.
type SkillService interface {
	GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error)
	ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error)
	ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error)
	ListCategories(ctx context.Context) ([]*model.SkillCategory, error)
	SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error)
	SetSkillEnabledAndWait(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]*model.OperationTask, error)
	GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error)
	BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error)
	ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error)
	EntInstallSkills(ctx context.Context, identityId string, skillIDs []string) (*model.EntInstallSkillsResult, error)
	EntInstallSkillsAndWait(ctx context.Context, identityId string, skillIDs []string) ([]*model.OperationTask, error)
	EntUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) (*model.EntUninstallSkillsResult, error)
	EntUninstallSkillsAndWait(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) ([]*model.OperationTask, error)
	Close() error
}

// CreditRouter defines the routing interface for credit-related operations.
type CreditRouter interface {
	DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error)
	DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error)
}

// CreditService defines the service interface for credit-related business logic.
type CreditService interface {
	DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error)
	DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error)
}

// DesktopRoutes defines the routing interface for desktop-related operations.
type DesktopRoutes interface {
	GenerateSceneKey(ctx context.Context, region, desktop, scene string) (*model.GenerateSceneKeyResponse, error)
	DescribeDesktops(ctx context.Context, regionId string, desktopIds []string, queryFotaUpdate bool, protocolType string, maxResults int32, nextToken string) (*model.DesktopList, error)
	ApproveFotaUpdate(ctx context.Context, regionId, desktopId, appVersion, uuid, targetStatus string) error
	GenerateSceneUrl(ctx context.Context, regionId, desktopId, scene, clientOS, clientType, uuid string) (string, string, string, error)
	DescribeUserResourceFeatures(ctx context.Context, regionId, desktopId string) (string, error)
}

// DesktopService defines the service interface for desktop-related business logic.
type DesktopService interface {
	GenerateSceneKey(ctx context.Context, region, desktop, scene string) (*model.GenerateSceneKeyResponse, error)
	DescribeDesktops(ctx context.Context, regionId string, desktopIds []string, queryFotaUpdate bool, protocolType string, maxResults int32, nextToken string) (*model.DesktopList, error)
	ApproveFotaUpdate(ctx context.Context, regionId, desktopId, appVersion, uuid, targetStatus string) error
	GenerateSceneUrl(ctx context.Context, regionId, desktopId, scene, clientOS, clientType, uuid string) (string, string, string, error)
	DescribeUserResourceFeatures(ctx context.Context, regionId, desktopId string) (string, error)
}
