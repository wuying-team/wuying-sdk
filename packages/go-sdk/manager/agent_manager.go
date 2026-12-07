package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
)

type AgentManager struct{ service servicePort }

func NewAgentManager(s *business.Service) *AgentManager { return &AgentManager{service: s} }

func (a *AgentManager) readListAgents(ctx context.Context, r m.RuntimeRef) (m.Snapshot[[]m.Agent], error) {
	return a.service.Agents(ctx, r.RuntimeID)
}
func (a *AgentManager) SubscribeAgents(ctx context.Context, r m.RuntimeRef, o m.SubscriptionListener[[]m.Agent]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[[]m.Agent], error) { return a.readListAgents(c, r) }, o)
}
func (a *AgentManager) readListAgentModels(ctx context.Context, r m.AgentRef) (m.Snapshot[[]m.Model], error) {
	if r.AgentID == "" {
		return m.Snapshot[[]m.Model]{}, invalid()
	}
	return a.service.Models(ctx, r)
}
