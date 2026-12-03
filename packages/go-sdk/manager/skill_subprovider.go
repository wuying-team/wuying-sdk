package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/container"
	"github.com/aliyun/wuying-sdk-go/internal/skillparams"
	"github.com/aliyun/wuying-sdk-go/model"
)

func validSubAgentProvider(value *string) bool {
	return value == nil || skillparams.ValidSubAgentProvider(*value)
}
func skillInstalledWithProvider(ctx context.Context, sc *container.ServiceContainer, identity string, r *ListInstalledSkillsRequest) ([]*model.InstalledSkill, error) {
	if r.SubAgentProvider == nil {
		return sc.SkillService().ListInstalledSkills(ctx, identity, r.CategoryID, r.SkillName)
	}
	scoped, ok := sc.SkillService().(interface {
		ListInstalledSkillsWithSubAgentProvider(context.Context, string, string, string, string) ([]*model.InstalledSkill, error)
	})
	if !ok {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return scoped.ListInstalledSkillsWithSubAgentProvider(ctx, identity, r.CategoryID, r.SkillName, *r.SubAgentProvider)
}
func skillEnabledWithProvider(ctx context.Context, sc *container.ServiceContainer, identity string, r *SetSkillEnabledRequest) ([]*model.OperationTask, error) {
	if r.SubAgentProvider == nil {
		return sc.SkillService().SetSkillEnabledAndWait(ctx, identity, r.SkillNames, r.Enabled)
	}
	scoped, ok := sc.SkillService().(interface {
		SetSkillEnabledAndWaitWithSubAgentProvider(context.Context, string, []string, bool, string) ([]*model.OperationTask, error)
	})
	if !ok {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return scoped.SetSkillEnabledAndWaitWithSubAgentProvider(ctx, identity, r.SkillNames, r.Enabled, *r.SubAgentProvider)
}
func skillAuthedWithProvider(ctx context.Context, sc *container.ServiceContainer, r *ListAgentAuthedSkillsRequest) (*model.ListAgentAuthedSkillsResult, error) {
	if r.SubAgentProvider == nil {
		return sc.SkillService().ListAgentAuthedSkills(ctx, r.RuntimeId, r.AgentPlatform, r.AgentProvider)
	}
	scoped, ok := sc.SkillService().(interface {
		ListAgentAuthedSkillsWithSubAgentProvider(context.Context, string, string, string, string) (*model.ListAgentAuthedSkillsResult, error)
	})
	if !ok {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return scoped.ListAgentAuthedSkillsWithSubAgentProvider(ctx, r.RuntimeId, r.AgentPlatform, r.AgentProvider, *r.SubAgentProvider)
}
