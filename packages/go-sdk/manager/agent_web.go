package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
)

func (a *AgentManager) readListExperts(ctx context.Context, r m.ExpertQuery) (m.Snapshot[[]m.Expert], error) {
	if r.RuntimeID == "" || r.PrimaryAgentID == "" {
		return m.Snapshot[[]m.Expert]{}, invalid()
	}
	return remoteSnapshot[[]m.Expert](ctx, a.service, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "experts", map[string]any{"primaryAgentId": r.PrimaryAgentID})
}

func (a *AgentManager) GetAgentModelCatalog(ctx context.Context, r m.ModelCatalogQuery) (m.Snapshot[m.AgentModelCatalog], error) {
	if r.RuntimeID == "" || r.AgentID == "" || !consistency(r.Consistency) {
		return m.Snapshot[m.AgentModelCatalog]{}, invalid()
	}
	if r.Consistency == "refresh" {
		s, e := remoteSnapshot[map[string]any](ctx, a.service, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "modelCatalog", map[string]any{"agentId": r.AgentID})
		if e != nil {
			return m.Snapshot[m.AgentModelCatalog]{}, e
		}
		v, e := business.ModelCatalog(s.Data)
		return m.Snapshot[m.AgentModelCatalog]{Projection: s.Projection, Data: v}, e
	}
	s, e := a.readListAgentModels(ctx, r.AgentRef)
	if e != nil {
		return m.Snapshot[m.AgentModelCatalog]{}, e
	}
	v := m.AgentModelCatalog{Models: s.Data}
	defaults := []string{}
	for _, x := range s.Data {
		if x.IsDefault != nil && *x.IsDefault {
			defaults = append(defaults, x.ModelID)
		}
	}
	if len(defaults) == 1 {
		v.DefaultModelID = defaults[0]
	}
	return m.Snapshot[m.AgentModelCatalog]{Projection: s.Projection, Data: v}, nil
}
