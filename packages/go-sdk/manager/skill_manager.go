package manager

import (
	"context"

	"github.com/aliyun/wuying-sdk-go/internal/container"
	"github.com/aliyun/wuying-sdk-go/model"
)

// SkillManager provides skill-related APIs.
type SkillManager struct{ sc *container.ServiceContainer }

// ListCategories retrieves the list of skill categories.
// Supports both sync and async modes via CallOption.
//
// Sync usage:
//
//	categories, err := mgr.ListCategories(ctx, nil)
//
// Async usage:
//
//	mgr.ListCategories(ctx, nil, manager.WithAsync(func(result interface{}, err error) {
//	    categories := result.([]*model.SkillCategory)
//	    // handle result or error
//	}))
func (m *SkillManager) readListCategories(ctx context.Context, req *ListCategoriesRequest, opts ...CallOption) ([]*model.SkillCategory, error) {
	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}
	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			categories, err := sc.SkillService().ListCategories(ctx)
			o.asyncCallback(categories, err)
		})
		return nil, nil
	}

	return sc.SkillService().ListCategories(ctx)
}

// listSkills retrieves a list of skills with optional filtering and pagination.
// NOTE: This method is temporarily unexported. Use ListInstalledSkills instead.
func (m *SkillManager) listSkills(ctx context.Context, req *ListSkillsRequest, opts ...CallOption) ([]*model.SkillItem, error) {
	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil {
		req = &ListSkillsRequest{}
	}

	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			skills, err := sc.SkillService().ListSkills(ctx, req.SkillIDs, req.SupplierType, req.SkillChannel, req.CategoryId, req.Filter, req.PageSize, req.PageNumber)
			o.asyncCallback(skills, err)
		})
		return nil, nil
	}

	return sc.SkillService().ListSkills(ctx, req.SkillIDs, req.SupplierType, req.SkillChannel, req.CategoryId, req.Filter, req.PageSize, req.PageNumber)
}

// ListInstalledSkills retrieves the list of installed skills for a specific agent.
// Supports both sync and async modes via CallOption.
//
// Sync usage:
//
//	skills, err := mgr.ListInstalledSkills(ctx, &manager.ListInstalledSkillsRequest{RuntimeId: "runtime-xxx"})
//
// Async usage:
//
//	mgr.ListInstalledSkills(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    skills := result.([]*model.InstalledSkill)
//	    // handle result or error
//	}))
func (m *SkillManager) readListInstalledSkills(ctx context.Context, req *ListInstalledSkillsRequest, opts ...CallOption) ([]*model.InstalledSkill, error) {
	if req == nil || !validSubAgentProvider(req.SubAgentProvider) || (req.RuntimeId == "" && req.DesktopID == "") {
		return nil, invalid()
	}
	frozen := *req
	if req.SubAgentProvider != nil {
		provider := *req.SubAgentProvider
		frozen.SubAgentProvider = &provider
	}
	req = &frozen

	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}

	// 优先使用 RuntimeId，fallback 到 DesktopID
	identityId := req.RuntimeId
	if identityId == "" {
		identityId = req.DesktopID
	}

	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			skills, err := skillInstalledWithProvider(ctx, sc, identityId, req)
			o.asyncCallback(skills, err)
		})
		return nil, nil
	}

	return skillInstalledWithProvider(ctx, sc, identityId, req)
}

// SetSkillEnabled enables or disables the specified skills and waits for all operations to complete.
// It returns the final operation task results after polling.
//
// Sync usage:
//
//	tasks, err := mgr.SetSkillEnabled(ctx, req)
//
// Async usage:
//
//	mgr.SetSkillEnabled(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    tasks := result.([]*model.OperationTask)
//	}))
func (m *SkillManager) SetSkillEnabled(ctx context.Context, req *SetSkillEnabledRequest, opts ...CallOption) ([]*model.OperationTask, error) {
	if req == nil || !validSubAgentProvider(req.SubAgentProvider) || len(req.SkillNames) == 0 {
		return nil, invalid()
	}
	frozen := *req
	if req.SubAgentProvider != nil {
		provider := *req.SubAgentProvider
		frozen.SubAgentProvider = &provider
	}
	req = &frozen

	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}

	asyncCallback := CallOptionsFrom(opts)
	// 优先使用 RuntimeId，fallback 到 DesktopID
	identityId := req.RuntimeId
	if identityId == "" {
		identityId = req.DesktopID
	}

	if asyncCallback != nil {
		safeGo(asyncCallback, func() {
			tasks, err := skillEnabledWithProvider(ctx, sc, identityId, req)
			asyncCallback(tasks, err)
		})
		return nil, nil
	}

	return skillEnabledWithProvider(ctx, sc, identityId, req)
}

// ListAgentAuthedSkills retrieves the list of skills authorized for an agent.
// Supports both sync and async modes via CallOption.
//
// Sync usage:
//
//	result, err := mgr.ListAgentAuthedSkills(ctx, &manager.ListAgentAuthedSkillsRequest{RuntimeId: "runtime-xxx"})
//
// Async usage:
//
//	mgr.ListAgentAuthedSkills(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    res := result.(*model.ListAgentAuthedSkillsResult)
//	    // handle result or error
//	}))
func (m *SkillManager) readListAgentAuthedSkills(ctx context.Context, req *ListAgentAuthedSkillsRequest, opts ...CallOption) (*model.ListAgentAuthedSkillsResult, error) {
	if req == nil || !validSubAgentProvider(req.SubAgentProvider) || req.RuntimeId == "" {
		return nil, invalid()
	}
	frozen := *req
	if req.SubAgentProvider != nil {
		provider := *req.SubAgentProvider
		frozen.SubAgentProvider = &provider
	}
	req = &frozen

	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}
	if req == nil {
		req = &ListAgentAuthedSkillsRequest{}
	}

	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			result, err := skillAuthedWithProvider(ctx, sc, req)
			o.asyncCallback(result, err)
		})
		return nil, nil
	}

	return skillAuthedWithProvider(ctx, sc, req)
}

// EntInstallSkills installs skills for the enterprise and waits for all operations to complete.
// It returns the final operation task results after polling.
//
// Sync usage:
//
//	tasks, err := mgr.EntInstallSkills(ctx, &manager.EntInstallSkillsRequest{SkillIDs: []string{"skill-1", "skill-2"}})
//
// Async usage:
//
//	mgr.EntInstallSkills(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    tasks := result.([]*model.OperationTask)
//	}))
func (m *SkillManager) EntInstallSkills(ctx context.Context, req *EntInstallSkillsRequest, opts ...CallOption) ([]*model.OperationTask, error) {
	if req == nil || !validSubAgentProvider(req.SubAgentProvider) || len(req.SkillIDs) == 0 {
		return nil, invalid()
	}
	frozen := *req
	if req.SubAgentProvider != nil {
		provider := *req.SubAgentProvider
		frozen.SubAgentProvider = &provider
	}
	req = &frozen

	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}

	asyncCallback := CallOptionsFrom(opts)
	if asyncCallback != nil {
		safeGo(asyncCallback, func() {
			tasks, err := skillInstall(ctx, sc, req)
			asyncCallback(tasks, err)
		})
		return nil, nil
	}

	return skillInstall(ctx, sc, req)
}

// EntUninstallSkills uninstalls skills for the enterprise and waits for all operations to complete.
// It returns the final operation task results after polling.
//
// Sync usage:
//
//	tasks, err := mgr.EntUninstallSkills(ctx, &manager.EntUninstallSkillsRequest{
//	    SkillInfos: []model.UninstallSkillInfo{{SkillID: "skill-1", SkillName: "name-1"}},
//	})
//
// Async usage:
//
//	mgr.EntUninstallSkills(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    tasks := result.([]*model.OperationTask)
//	}))
func (m *SkillManager) EntUninstallSkills(ctx context.Context, req *EntUninstallSkillsRequest, opts ...CallOption) ([]*model.OperationTask, error) {
	if req == nil || !validSubAgentProvider(req.SubAgentProvider) || len(req.SkillInfos) == 0 {
		return nil, invalid()
	}
	frozen := *req
	if req.SubAgentProvider != nil {
		provider := *req.SubAgentProvider
		frozen.SubAgentProvider = &provider
	}
	req = &frozen

	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}

	asyncCallback := CallOptionsFrom(opts)
	if asyncCallback != nil {
		safeGo(asyncCallback, func() {
			tasks, err := skillUninstall(ctx, sc, req)
			asyncCallback(tasks, err)
		})
		return nil, nil
	}

	return skillUninstall(ctx, sc, req)
}

func (m *SkillManager) container(ctx context.Context) (*container.ServiceContainer, error) {
	if ctx == nil {
		return nil, invalid()
	}
	if m.sc == nil {
		return nil, model.NewBusinessError("CLIENT_CLOSED", "not_started")
	}
	if err := m.sc.CheckOpen(); err != nil {
		return nil, err
	}
	if m.sc.Credential().IsExpired() {
		if err := m.sc.Credential().Refresh(ctx); err != nil {
			return nil, err
		}
	}
	return m.sc, nil
}
func NewSkillManager(sc *container.ServiceContainer) *SkillManager { return &SkillManager{sc: sc} }

func skillInstall(ctx context.Context, sc *container.ServiceContainer, r *EntInstallSkillsRequest) ([]*model.OperationTask, error) {
	if r.SubAgentProvider != nil {
		scoped, ok := sc.SkillService().(interface {
			EntInstallSkillsScopedAndWaitWithSubAgentProvider(context.Context, string, []string, string, string, string) ([]*model.OperationTask, error)
		})
		if !ok {
			return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
		}
		return scoped.EntInstallSkillsScopedAndWaitWithSubAgentProvider(ctx, r.RuntimeId, r.SkillIDs, r.AgentProvider, r.AgentPlatform, *r.SubAgentProvider)
	}
	if scoped, ok := sc.SkillService().(interface {
		EntInstallSkillsScopedAndWait(context.Context, string, []string, string, string) ([]*model.OperationTask, error)
	}); ok {
		return scoped.EntInstallSkillsScopedAndWait(ctx, r.RuntimeId, r.SkillIDs, r.AgentProvider, r.AgentPlatform)
	}
	if r.AgentProvider != "" || r.AgentPlatform != "" {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return sc.SkillService().EntInstallSkillsAndWait(ctx, r.RuntimeId, r.SkillIDs)
}
func skillUninstall(ctx context.Context, sc *container.ServiceContainer, r *EntUninstallSkillsRequest) ([]*model.OperationTask, error) {
	if r.SubAgentProvider != nil {
		scoped, ok := sc.SkillService().(interface {
			EntUninstallSkillsScopedAndWaitWithSubAgentProvider(context.Context, string, []model.UninstallSkillInfo, string, string, string) ([]*model.OperationTask, error)
		})
		if !ok {
			return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
		}
		return scoped.EntUninstallSkillsScopedAndWaitWithSubAgentProvider(ctx, r.RuntimeId, r.SkillInfos, r.AgentProvider, r.AgentPlatform, *r.SubAgentProvider)
	}
	if scoped, ok := sc.SkillService().(interface {
		EntUninstallSkillsScopedAndWait(context.Context, string, []model.UninstallSkillInfo, string, string) ([]*model.OperationTask, error)
	}); ok {
		return scoped.EntUninstallSkillsScopedAndWait(ctx, r.RuntimeId, r.SkillInfos, r.AgentProvider, r.AgentPlatform)
	}
	if r.AgentProvider != "" || r.AgentPlatform != "" {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return sc.SkillService().EntUninstallSkillsAndWait(ctx, r.RuntimeId, r.SkillInfos)
}
