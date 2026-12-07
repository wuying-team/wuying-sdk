package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/container"
	"github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

type CreditManager struct{ cloud *RuntimeManager }

func NewCreditManager(sc *container.ServiceContainer) *CreditManager {
	return &CreditManager{cloud: NewRuntimeManager(sc, nil, nil, nil)}
}
func (m *CreditManager) readDescribeCreditPackageAgents(ctx context.Context, r *DescribeCreditPackageAgentsRequest, opts ...CallOption) ([]*model.CreditPackageAgent, error) {
	if r == nil || strings.TrimSpace(r.AgentType) == "" || len(r.AgentIds) == 0 {
		return nil, invalid()
	}
	for _, id := range r.AgentIds {
		if strings.TrimSpace(id) == "" {
			return nil, invalid()
		}
	}
	copy := *r
	if !copy.FillAgentSet {
		copy.FillAgent = true
	}
	return m.cloud.readDescribeCreditPackageAgents(ctx, &copy, opts...)
}
func (m *CreditManager) DescribeCreditUsageInfo(ctx context.Context, r *DescribeCreditUsageInfoRequest, opts ...CallOption) (*model.CreditUsageInfo, error) {
	if r == nil || r.UsageType != "User" && r.UsageType != "Agent" {
		return nil, invalid()
	}
	if r.UsageType == "Agent" {
		if len(r.AgentIds) == 0 {
			return nil, invalid()
		}
		for _, id := range r.AgentIds {
			if strings.TrimSpace(id) == "" {
				return nil, invalid()
			}
		}
	}
	return m.cloud.DescribeCreditUsageInfo(ctx, r, opts...)
}
