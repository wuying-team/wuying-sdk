package router

import (
	"context"
	"fmt"
	"log/slog"

	internalauth "github.com/aliyun/wuying-sdk-go/internal/auth"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
)

// SkillRouter handles routing for skill-related operations.
type SkillRouter struct {
	container   interfaces.Container
	authChecker *AuthChecker
	logger      *slog.Logger
}

// NewSkillRouter creates a new SkillRouter instance.
// NOTE: Kept public for internal container access, not for external use.
func NewSkillRouter(c interfaces.Container) *SkillRouter {
	return &SkillRouter{
		container:   c,
		authChecker: NewAuthChecker(),
		logger:      c.Config().Logger().With("module", "skill-router"),
	}
}

// GetSkill returns detailed information about a specific skill.
func (r *SkillRouter) GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapGetSkill, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().GetSkill(ctx, &cloudapi.GetSkillReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: authCodeCred.LoginRegionID(),
			SkillId:       skillID,
			SkillChannel:  skillChannel,
		})
		if err != nil {
			return nil, err
		}

		if resp.Skill == nil {
			return nil, nil
		}

		return convertSkillInfo(resp.Skill), nil
	}

	return nil, errNotImplemented
}

// ListSkills returns a list of skills matching the given criteria.
func (r *SkillRouter) ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapListSkills, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().ListSkills(ctx, &cloudapi.ListSkillsReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: authCodeCred.LoginRegionID(),
			SkillIds:      skillIDs,
			PageSize:      pageSize,
			PageNumber:    pageNumber,
			SupplierType:  supplierType,
			SkillChannel:  skillChannel,
			CategoryId:    categoryId,
			Filter:        filter,
		})
		if err != nil {
			return nil, err
		}

		items := make([]*model.SkillItem, len(resp.Skills))
		for i := range resp.Skills {
			items[i] = convertSkillItem(&resp.Skills[i])
		}
		return items, nil
	}

	return nil, errNotImplemented
}

// ListInstalledSkills returns a list of installed skills.
func (r *SkillRouter) ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error) {
	return r.ListInstalledSkillsWithSubAgentProvider(ctx, identityId, categoryID, skillName, "")
}

func (r *SkillRouter) ListInstalledSkillsWithSubAgentProvider(ctx context.Context, identityId, categoryID, skillName string, subAgentProvider string) ([]*model.InstalledSkill, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapListInstalledSkills, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().ListInstalledSkills(ctx, &cloudapi.ListInstalledSkillsReq{
			SubAgentProvider: subAgentProvider,
			LoginToken:       authCodeCred.LoginToken(),
			SessionId:        authCodeCred.SessionID(),
			LoginRegionId:    authCodeCred.LoginRegionID(),
			DesktopId:        identityId,
			CategoryId:       categoryID,
			SkillName:        skillName,
		})
		if err != nil {
			return nil, err
		}

		items := make([]*model.InstalledSkill, len(resp.InstalledSkills))
		for i := range resp.InstalledSkills {
			items[i] = convertInstalledSkill(&resp.InstalledSkills[i])
		}
		return items, nil
	}

	return nil, errNotImplemented
}

// ListCategories returns all available skill categories.
func (r *SkillRouter) ListCategories(ctx context.Context) ([]*model.SkillCategory, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapListCategories, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().ListCategories(ctx, &cloudapi.ListCategoriesReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: authCodeCred.LoginRegionID(),
		})
		if err != nil {
			return nil, err
		}

		categories := make([]*model.SkillCategory, len(resp.Categories))
		for i, c := range resp.Categories {
			categories[i] = &model.SkillCategory{
				CategoryId:   c.CategoryId,
				CategoryName: c.CategoryName,
			}
		}
		return categories, nil
	}

	return nil, errNotImplemented
}

// SetSkillEnabled enables or disables skills and returns the operation task IDs.
func (r *SkillRouter) SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error) {
	return r.SetSkillEnabledWithSubAgentProvider(ctx, identityId, skillNames, enabled, "")
}

func (r *SkillRouter) SetSkillEnabledWithSubAgentProvider(ctx context.Context, identityId string, skillNames []string, enabled bool, subAgentProvider string) ([]string, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapSetSkillEnabled, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().SetSkillEnabled(ctx, &cloudapi.SetSkillEnabledReq{
			SubAgentProvider: subAgentProvider,
			LoginToken:       authCodeCred.LoginToken(),
			SessionId:        authCodeCred.SessionID(),
			LoginRegionId:    authCodeCred.LoginRegionID(),
			DesktopId:        identityId,
			SkillNames:       skillNames,
			Enabled:          enabled,
		})
		if err != nil {
			return nil, err
		}

		if resp.Data == nil {
			return nil, nil
		}
		return resp.Data.TaskIds, nil
	}

	return nil, errNotImplemented
}

// GetOperationTask returns the status of a skill operation task.
func (r *SkillRouter) GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapGetOperationTask, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().GetOperationTask(ctx, &cloudapi.GetOperationTaskReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: authCodeCred.LoginRegionID(),
			TaskId:        taskID,
		})
		if err != nil {
			return nil, err
		}

		if resp.OperationTask == nil {
			return nil, nil
		}
		return convertOperationTask(resp.OperationTask), nil
	}

	return nil, errNotImplemented
}

// BatchGetOperationTask returns the status of multiple skill operation tasks.
func (r *SkillRouter) BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapBatchGetOperationTask, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().BatchGetOperationTask(ctx, &cloudapi.BatchGetOperationTaskReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: authCodeCred.LoginRegionID(),
			TaskIds:       taskIDs,
		})
		if err != nil {
			return nil, err
		}

		tasks := make([]*model.OperationTask, len(resp.OperationTasks))
		for i := range resp.OperationTasks {
			tasks[i] = convertOperationTask(&resp.OperationTasks[i])
		}
		return tasks, nil
	}

	return nil, errNotImplemented
}

// --- Type conversion helpers ---

func convertSkillInfo(src *cloudapi.SkillInfo) *model.SkillInfo {
	return &model.SkillInfo{
		SkillId:        src.SkillId,
		DefaultVersion: src.DefaultVersion,
		Slug:           src.Slug,
		Description:    src.Description,
		SkillName:      src.SkillName,
		DisplayName:    src.DisplayName,
		SkillIconUrl:   src.SkillIconUrl,
		CategoryName:   src.CategoryName,
		Tags:           convertSkillTags(src.Tags),
		SupportOSList:  convertSkillTags(src.SupportOSList),
		SupplierType:   src.SupplierType,
		SourceMarket:   src.SourceMarket,
	}
}

func convertSkillTags(src []cloudapi.SkillTag) []model.SkillTag {
	if src == nil {
		return nil
	}
	tags := make([]model.SkillTag, len(src))
	for i, t := range src {
		tags[i] = model.SkillTag{
			TagId:    t.TagId,
			TagValue: t.TagValue,
			TagType:  t.TagType,
		}
	}
	return tags
}

func convertSkillItem(src *cloudapi.SkillItem) *model.SkillItem {
	return &model.SkillItem{
		SkillId:        src.SkillId,
		SkillName:      src.SkillName,
		Slug:           src.Slug,
		SkillIconUrl:   src.SkillIconUrl,
		DisplayName:    src.DisplayName,
		CategoryName:   src.CategoryName,
		Tags:           convertSkillTags(src.Tags),
		SupportOSList:  convertSkillTags(src.SupportOSList),
		DefaultVersion: src.DefaultVersion,
		Description:    src.Description,
		SupplierType:   src.SupplierType,
		SourceMarket:   src.SourceMarket,
		Enable:         src.Enable,
	}
}

func convertInstalledSkill(src *cloudapi.InstalledSkillItem) *model.InstalledSkill {
	return &model.InstalledSkill{
		SkillId:         src.SkillId,
		SkillName:       src.SkillName,
		Slug:            src.Slug,
		Version:         src.Version,
		DisplayName:     src.DisplayName,
		Description:     src.Description,
		SkillSummary:    src.SkillSummary,
		SkillIcon:       src.SkillIcon,
		SkillIconUrl:    src.SkillIconUrl,
		CategoryId:      src.CategoryId,
		CategoryName:    src.CategoryName,
		UserEnabled:     src.UserEnabled,
		AdminEnabled:    src.AdminEnabled,
		GmtInstalled:    src.GmtInstalled,
		OperationStatus: src.OperationStatus,
		OperationType:   src.OperationType,
		SupplierType:    src.SupplierType,
		Author:          src.Author,
		SourceMarket:    src.SourceMarket,
		SourceLink:      src.SourceLink,
		GmtCreated:      src.GmtCreated,
		Tags:            convertInstalledSkillTags(src.Tags),
		SupportOSList:   convertInstalledSkillTags(src.SupportOSList),
		TaskId:          src.TaskId,
		AutoInstall:     src.AutoInstall,
	}
}

func convertInstalledSkillTags(src []cloudapi.InstalledSkillTag) []model.SkillTag {
	if src == nil {
		return nil
	}
	tags := make([]model.SkillTag, len(src))
	for i, t := range src {
		tags[i] = model.SkillTag{
			TagId:    t.TagId,
			TagValue: t.TagValue,
		}
	}
	return tags
}

func convertOperationTask(src *cloudapi.OperationTask) *model.OperationTask {
	return &model.OperationTask{
		TaskId:          src.TaskId,
		SkillId:         src.SkillId,
		OperationType:   src.OperationType,
		OperationStatus: src.OperationStatus,
		ErrorMsg:        src.ErrorMsg,
		GmtComplete:     src.GmtComplete,
		SkillName:       src.SkillName,
	}
}

// ListAgentAuthedSkills returns the list of skills authorized for an agent.
func (r *SkillRouter) ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error) {
	return r.ListAgentAuthedSkillsWithSubAgentProvider(ctx, identityId, agentPlatform, agentProvider, "")
}

func (r *SkillRouter) ListAgentAuthedSkillsWithSubAgentProvider(ctx context.Context, identityId string, agentPlatform string, agentProvider string, subAgentProvider string) (*model.ListAgentAuthedSkillsResult, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapListAgentAuthedSkills, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().ListIdentityAuthedSkills(ctx, &cloudapi.ListIdentityAuthedSkillsReq{
			SubAgentProvider: subAgentProvider,
			LoginToken:       authCodeCred.LoginToken(),
			SessionId:        authCodeCred.SessionID(),
			LoginRegionId:    authCodeCred.LoginRegionID(),
			IdentityId:       identityId,
			AgentPlatform:    agentPlatform,
			AgentProvider:    agentProvider,
		})
		if err != nil {
			return nil, err
		}

		skills := make([]*model.AgentAuthedSkill, len(resp.Skills))
		for i := range resp.Skills {
			skills[i] = convertAuthedSkillItem(&resp.Skills[i])
		}
		return &model.ListAgentAuthedSkillsResult{
			Skills:     skills,
			TotalCount: resp.TotalCount,
		}, nil
	}

	return nil, errNotImplemented
}

// EntInstallSkills installs skills for the enterprise.
func (r *SkillRouter) EntInstallSkillsScoped(ctx context.Context, identityId string, skillIDs []string, provider, platform string) (*model.EntInstallSkillsResult, error) {
	return r.EntInstallSkillsScopedWithSubAgentProvider(ctx, identityId, skillIDs, provider, platform, "")
}

func (r *SkillRouter) EntInstallSkillsScopedWithSubAgentProvider(ctx context.Context, identityId string, skillIDs []string, provider, platform string, subAgentProvider string) (*model.EntInstallSkillsResult, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapEntInstallSkills, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SkillMgmtClient().EntInstallSkills(ctx, &cloudapi.EntInstallSkillsReq{
			SubAgentProvider: subAgentProvider,
			LoginToken:       authCodeCred.LoginToken(),
			SessionId:        authCodeCred.SessionID(),
			LoginRegionId:    authCodeCred.LoginRegionID(),
			IdentityId:       identityId, AgentProvider: provider, AgentPlatform: platform,
			SkillIds: skillIDs,
		})
		if err != nil {
			return nil, err
		}

		return convertEntInstallResult(resp), nil
	}

	return nil, errNotImplemented
}

// EntUninstallSkills uninstalls skills for the enterprise.
func (r *SkillRouter) EntUninstallSkillsScoped(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo, provider, platform string) (*model.EntUninstallSkillsResult, error) {
	return r.EntUninstallSkillsScopedWithSubAgentProvider(ctx, identityId, skillInfos, provider, platform, "")
}

func (r *SkillRouter) EntUninstallSkillsScopedWithSubAgentProvider(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo, provider, platform string, subAgentProvider string) (*model.EntUninstallSkillsResult, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapEntUninstallSkills, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		cloudapiInfos := make([]cloudapi.UninstallSkillInfo, len(skillInfos))
		for i, info := range skillInfos {
			cloudapiInfos[i] = cloudapi.UninstallSkillInfo{
				SkillId:   info.SkillID,
				SkillName: info.SkillName,
			}
		}

		resp, err := r.container.SkillMgmtClient().EntUninstallSkills(ctx, &cloudapi.EntUninstallSkillsReq{
			SubAgentProvider: subAgentProvider,
			LoginToken:       authCodeCred.LoginToken(),
			SessionId:        authCodeCred.SessionID(),
			LoginRegionId:    authCodeCred.LoginRegionID(),
			IdentityId:       identityId, AgentProvider: provider, AgentPlatform: platform,
			SkillInfos: cloudapiInfos,
		})
		if err != nil {
			return nil, err
		}

		return convertEntUninstallResult(resp), nil
	}

	return nil, errNotImplemented
}

func convertEntInstallResult(resp *cloudapi.EntInstallSkillsResp) *model.EntInstallSkillsResult {
	result := &model.EntInstallSkillsResult{
		SkippedSkillIds: resp.SkippedSkillIds,
	}
	for _, t := range resp.OperationTasks {
		result.OperationTasks = append(result.OperationTasks, model.EntOperationTask{
			SkillId: t.SkillId,
			TaskId:  t.TaskId,
		})
	}
	return result
}

func convertEntUninstallResult(resp *cloudapi.EntUninstallSkillsResp) *model.EntUninstallSkillsResult {
	result := &model.EntUninstallSkillsResult{
		SkippedSkillIds: resp.SkippedSkillIds,
	}
	for _, t := range resp.OperationTasks {
		result.OperationTasks = append(result.OperationTasks, model.EntOperationTask{
			SkillId: t.SkillId,
			TaskId:  t.TaskId,
		})
	}
	return result
}

func convertAuthedSkillItem(src *cloudapi.AuthedSkillItem) *model.AgentAuthedSkill {
	return &model.AgentAuthedSkill{
		SkillId:            src.SkillId,
		AutoInstall:        src.AutoInstall,
		Channel:            src.Channel,
		SkillName:          src.SkillName,
		Slug:               src.Slug,
		DisplayName:        src.DisplayName,
		Description:        src.Description,
		SkillIcon:          src.SkillIcon,
		SkillIconUrl:       src.SkillIconUrl,
		SkillSummary:       src.SkillSummary,
		CategoryId:         src.CategoryId,
		CategoryName:       src.CategoryName,
		CategoryIcon:       src.CategoryIcon,
		SupplierType:       src.SupplierType,
		Author:             src.Author,
		SourceMarket:       src.SourceMarket,
		SourceLink:         src.SourceLink,
		GmtCreated:         src.GmtCreated,
		Version:            src.Version,
		AdminEnabled:       src.AdminEnabled,
		SupportOSList:      src.SupportOSList,
		IdentityResourceId: src.IdentityResourceId,
		Installed:          src.Installed,
		UserEnabled:        src.UserEnabled,
		GmtInstalled:       src.GmtInstalled,
		TaskId:             src.TaskId,
		OperationStatus:    src.OperationStatus,
		OperationType:      src.OperationType,
		TriggerWords:       src.TriggerWords,
		Tags:               convertSkillTags(src.Tags),
	}
}

func (r *SkillRouter) EntInstallSkills(ctx context.Context, identityId string, skillIDs []string) (*model.EntInstallSkillsResult, error) {
	return r.EntInstallSkillsScoped(ctx, identityId, skillIDs, "", "")
}

func (r *SkillRouter) EntUninstallSkills(ctx context.Context, identityId string, skillInfos []model.UninstallSkillInfo) (*model.EntUninstallSkillsResult, error) {
	return r.EntUninstallSkillsScoped(ctx, identityId, skillInfos, "", "")
}
