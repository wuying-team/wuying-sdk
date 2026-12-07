package cloudapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/aliyun/wuying-sdk-go/internal/skillparams"
	"github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

// wrapAPIError extracts *model.APIError from the error chain and returns it directly.

// wrapDecodeError returns a structured decode error with action context.

// GetSkill calls the anonymous GetSkill API (ecd::2025-07-30).
// It retrieves detailed information about a specific skill.
func (c *AnonymousClient) GetSkill(ctx context.Context, req *GetSkillReq) (*GetSkillResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: GetSkill: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: GetSkill: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.SkillId == "" {
		return nil, fmt.Errorf("appstream: GetSkill: SkillId is required")
	}
	params["SkillId"] = req.SkillId
	if req.SkillChannel != "" {
		params["SkillChannel"] = req.SkillChannel
	}

	body, err := c.doAnonymousRPC(ctx, "GetSkill", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("GetSkill", err)
	}

	var resp GetSkillResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("GetSkill", err)
	}

	return &resp, nil
}

// BatchGetOperationTask calls the anonymous BatchGetOperationTask API (ecd::2025-07-30).
// It retrieves details of multiple skill operation tasks in batch.
func (c *AnonymousClient) BatchGetOperationTask(ctx context.Context, req *BatchGetOperationTaskReq) (*BatchGetOperationTaskResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: BatchGetOperationTask: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: BatchGetOperationTask: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}

	for i, taskId := range req.TaskIds {
		params[fmt.Sprintf("TaskIds.%d", i+1)] = taskId
	}

	body, err := c.doAnonymousRPC(ctx, "BatchGetOperationTask", "2025-07-30", params)
	if err != nil {
		var api *model.APIError
		validIDs := len(req.TaskIds) > 0 && len(req.TaskIds) <= 100
		for _, id := range req.TaskIds {
			if strings.TrimSpace(id) == "" {
				validIDs = false
			}
		}
		// Match Node's exact deployed-metadata read compatibility. These calls
		// observe the original accepted IDs; they never repeat the mutation.
		if !errors.As(err, &api) || api.StatusCode != 400 || api.Code != "Missing.TaskIds" || !validIDs {
			return nil, wrapAPIError("BatchGetOperationTask", err)
		}
		out := &BatchGetOperationTaskResp{}
		seen := make(map[string]bool, len(req.TaskIds))
		for _, id := range req.TaskIds {
			if seen[id] {
				continue
			}
			seen[id] = true
			result, readErr := c.GetOperationTask(ctx, &GetOperationTaskReq{LoginToken: req.LoginToken, SessionId: req.SessionId, LoginRegionId: req.LoginRegionId, TaskId: id})
			if readErr != nil {
				return nil, readErr
			}
			if result == nil || result.OperationTask == nil || result.OperationTask.TaskId != id {
				return nil, fmt.Errorf("appstream: BatchGetOperationTask: operation task identity mismatch")
			}
			out.OperationTasks = append(out.OperationTasks, *result.OperationTask)
		}
		// No synthetic batch RequestId: each actual single read has its own receipt.
		return out, nil
	}

	var resp BatchGetOperationTaskResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("BatchGetOperationTask", err)
	}

	return &resp, nil
}

// GetOperationTask calls the anonymous GetOperationTask API (ecd::2025-07-30).
// It retrieves the status of a skill operation task.
func (c *AnonymousClient) GetOperationTask(ctx context.Context, req *GetOperationTaskReq) (*GetOperationTaskResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: GetOperationTask: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: GetOperationTask: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.TaskId == "" {
		return nil, fmt.Errorf("appstream: GetOperationTask: TaskId is required")
	}
	params["TaskId"] = req.TaskId

	body, err := c.doAnonymousRPC(ctx, "GetOperationTask", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("GetOperationTask", err)
	}

	var resp GetOperationTaskResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("GetOperationTask", err)
	}

	return &resp, nil
}

// ListCategories calls the anonymous ListCategories API (ecd::2025-07-30).
// It lists skill categories available for the authenticated user.
func (c *AnonymousClient) ListCategories(ctx context.Context, req *ListCategoriesReq) (*ListCategoriesResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: ListCategories: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: ListCategories: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}

	body, err := c.doAnonymousRPC(ctx, "ListCategories", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("ListCategories", err)
	}

	var resp ListCategoriesResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("ListCategories", err)
	}

	return &resp, nil
}

// SetSkillEnabled calls the anonymous SetSkillEnabled API (ecd::2025-07-30).
// It enables or disables specified skills for the authenticated user.
func (c *AnonymousClient) SetSkillEnabled(ctx context.Context, req *SetSkillEnabledReq) (*SetSkillEnabledResp, error) {
	params := make(map[string]string)
	if err := appendSubAgentProvider(params, req.SubAgentProvider); err != nil {
		return nil, err
	}

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: SetSkillEnabled: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: SetSkillEnabled: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.DesktopId != "" {
		params["DesktopId"] = req.DesktopId
	}

	for i, name := range req.SkillNames {
		params[fmt.Sprintf("SkillNames.%d", i+1)] = name
	}

	params["Enabled"] = fmt.Sprintf("%t", req.Enabled)

	body, err := c.doAnonymousRPC(ctx, "SetSkillEnabled", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("SetSkillEnabled", err)
	}

	if err := validateSkillMutationTaskGroup(body, true); err != nil {
		return nil, err
	}

	var resp SetSkillEnabledResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("SetSkillEnabled", err)
	}

	return &resp, nil
}

// ListInstalledSkills calls the anonymous ListInstalledSkills API (ecd::2025-07-30).
// It lists skills that have been installed for the authenticated user.
func (c *AnonymousClient) ListInstalledSkills(ctx context.Context, req *ListInstalledSkillsReq) (*ListInstalledSkillsResp, error) {
	params := make(map[string]string)
	if err := appendSubAgentProvider(params, req.SubAgentProvider); err != nil {
		return nil, err
	}

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: ListInstalledSkills: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: ListInstalledSkills: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.DesktopId != "" {
		params["DesktopId"] = req.DesktopId
	}
	if req.CategoryId != "" {
		params["CategoryId"] = req.CategoryId
	}
	if req.SkillName != "" {
		params["SkillName"] = req.SkillName
	}

	body, err := c.doAnonymousRPC(ctx, "ListInstalledSkills", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("ListInstalledSkills", err)
	}

	var resp ListInstalledSkillsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("ListInstalledSkills", err)
	}

	return &resp, nil
}

// ListSkills calls the anonymous ListSkills API (ecd::2025-07-30).
// It lists skills available for the authenticated user.
func (c *AnonymousClient) ListSkills(ctx context.Context, req *ListSkillsReq) (*ListSkillsResp, error) {
	params := make(map[string]string)

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: ListSkills: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: ListSkills: SessionId is required")
	}
	params["SessionId"] = req.SessionId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.PageSize > 0 {
		params["PageSize"] = fmt.Sprintf("%d", req.PageSize)
	}
	if req.PageNumber > 0 {
		params["PageNumber"] = fmt.Sprintf("%d", req.PageNumber)
	}

	for i, id := range req.SkillIds {
		params[fmt.Sprintf("SkillIds.%d", i+1)] = id
	}
	if req.SupplierType != "" {
		params["SupplierType"] = req.SupplierType
	}
	if req.SkillChannel != "" {
		params["SkillChannel"] = req.SkillChannel
	}
	if req.CategoryId != "" {
		params["CategoryId"] = req.CategoryId
	}
	if req.Filter != "" {
		params["Filter"] = req.Filter
	}

	body, err := c.doAnonymousRPC(ctx, "ListSkills", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("ListSkills", err)
	}

	var resp ListSkillsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("ListSkills", err)
	}

	return &resp, nil
}

// ListIdentityAuthedSkills calls the anonymous ListAgentAuthedSkills API (ecd::2025-07-30).
// It queries the list of skills authorized for an agent.
// NOTE: The method name is kept as ListIdentityAuthedSkills for internal consistency,
// but the actual API Action is "ListAgentAuthedSkills".
func (c *AnonymousClient) ListIdentityAuthedSkills(ctx context.Context, req *ListIdentityAuthedSkillsReq) (*ListIdentityAuthedSkillsResp, error) {
	params := make(map[string]string)
	if err := appendSubAgentProvider(params, req.SubAgentProvider); err != nil {
		return nil, err
	}

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: ListAgentAuthedSkills: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: ListAgentAuthedSkills: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.IdentityId == "" {
		return nil, fmt.Errorf("appstream: ListAgentAuthedSkills: IdentityId is required")
	}
	params["IdentityId"] = req.IdentityId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.SkillChannel != "" {
		params["SkillChannel"] = req.SkillChannel
	}
	if req.AgentPlatform != "" {
		params["AgentPlatform"] = req.AgentPlatform
	}
	if req.AgentProvider != "" {
		params["AgentProvider"] = req.AgentProvider
	}
	if req.ClientId != "" {
		params["ClientId"] = req.ClientId
	}
	if req.ClientOS != "" {
		params["ClientOS"] = req.ClientOS
	}
	if req.ClientVersion != "" {
		params["ClientVersion"] = req.ClientVersion
	}

	body, err := c.doAnonymousRPC(ctx, "ListAgentAuthedSkills", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("ListAgentAuthedSkills", err)
	}

	var resp ListIdentityAuthedSkillsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("ListAgentAuthedSkills", err)
	}

	return &resp, nil
}

// EntInstallSkills calls the anonymous EntInstallSkills API (ecd::2025-07-30).
// It installs skills for the enterprise.
func (c *AnonymousClient) EntInstallSkills(ctx context.Context, req *EntInstallSkillsReq) (*EntInstallSkillsResp, error) {
	params := make(map[string]string)
	if err := appendSubAgentProvider(params, req.SubAgentProvider); err != nil {
		return nil, err
	}

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: EntInstallSkills: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: EntInstallSkills: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.IdentityId == "" {
		return nil, fmt.Errorf("appstream: EntInstallSkills: IdentityId is required")
	}
	params["IdentityId"] = req.IdentityId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.AgentProvider != "" {
		params["AgentProvider"] = req.AgentProvider
	}
	if req.AgentPlatform != "" {
		params["AgentPlatform"] = req.AgentPlatform
	}

	for i, id := range req.SkillIds {
		params[fmt.Sprintf("SkillIds.%d", i+1)] = id
	}

	body, err := c.doAnonymousRPC(ctx, "EntInstallSkills", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("EntInstallSkills", err)
	}

	if err := validateSkillMutationTaskGroup(body, false); err != nil {
		return nil, err
	}

	var resp EntInstallSkillsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("EntInstallSkills", err)
	}

	return &resp, nil
}

// EntUninstallSkills calls the anonymous EntUninstallSkills API (ecd::2025-07-30).
// It uninstalls skills for the enterprise.
func (c *AnonymousClient) EntUninstallSkills(ctx context.Context, req *EntUninstallSkillsReq) (*EntUninstallSkillsResp, error) {
	params := make(map[string]string)
	if err := appendSubAgentProvider(params, req.SubAgentProvider); err != nil {
		return nil, err
	}

	if req.LoginToken == "" {
		return nil, fmt.Errorf("appstream: EntUninstallSkills: LoginToken is required")
	}
	params["LoginToken"] = req.LoginToken
	if req.SessionId == "" {
		return nil, fmt.Errorf("appstream: EntUninstallSkills: SessionId is required")
	}
	params["SessionId"] = req.SessionId
	if req.IdentityId == "" {
		return nil, fmt.Errorf("appstream: EntUninstallSkills: IdentityId is required")
	}
	params["IdentityId"] = req.IdentityId

	if req.LoginRegionId != "" {
		params["LoginRegionId"] = req.LoginRegionId
	}
	if req.AgentProvider != "" {
		params["AgentProvider"] = req.AgentProvider
	}
	if req.AgentPlatform != "" {
		params["AgentPlatform"] = req.AgentPlatform
	}

	if len(req.SkillInfos) == 0 {
		return nil, fmt.Errorf("appstream: EntUninstallSkills: SkillInfos is required")
	}
	for i, info := range req.SkillInfos {
		params[fmt.Sprintf("SkillInfos.%d.SkillId", i+1)] = info.SkillId
		if info.SkillName != "" {
			params[fmt.Sprintf("SkillInfos.%d.SkillName", i+1)] = info.SkillName
		}
	}

	body, err := c.doAnonymousRPC(ctx, "EntUninstallSkills", "2025-07-30", params)
	if err != nil {
		return nil, wrapAPIError("EntUninstallSkills", err)
	}

	if err := validateSkillMutationTaskGroup(body, false); err != nil {
		return nil, err
	}

	var resp EntUninstallSkillsResp
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, wrapDecodeError("EntUninstallSkills", err)
	}

	return &resp, nil
}

func appendSubAgentProvider(params map[string]string, provider string) error {
	if provider == "" {
		return nil
	}
	if !skillparams.ValidSubAgentProvider(provider) {
		return fmt.Errorf("wuying: invalid subAgentProvider")
	}
	params["SubAgentProvider"] = provider
	return nil
}
