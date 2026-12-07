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

// creditPeriodUnit 为 POP 周期类积分字段（PeriodTotalCredit / PeriodUsedCredit）的换算系数。
// API 原始值除以该系数得到实际积分。
const creditPeriodUnit = 100000.0

// CreditRouter handles routing for credit-related operations.
type CreditRouter struct {
	container   interfaces.Container
	authChecker *AuthChecker
	logger      *slog.Logger
}

// NewCreditRouter creates a new CreditRouter instance.
// NOTE: Kept public for internal container access, not for external use.
func NewCreditRouter(c interfaces.Container) *CreditRouter {
	return &CreditRouter{
		container:   c,
		authChecker: NewAuthChecker(),
		logger:      c.Config().Logger().With("module", "credit-router"),
	}
}

// DescribeCreditPackageAgents returns the list of agents bound to a credit package.
func (r *CreditRouter) DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapDescribeCreditPackageAgents, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		resp, err := r.container.SalesClient().AnonymousDescribeCreditPackageAgents(ctx, &cloudapi.DescribeCreditPackageAgentsReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: "",
			AgentType:     agentType,
			AgentIds:      agentIds,
			FillAgent:     fillAgent,
		})
		if err != nil {
			return nil, err
		}

		agents := make([]*model.CreditPackageAgent, len(resp.Agents))
		for i := range resp.Agents {
			agents[i] = convertCreditPackageAgent(&resp.Agents[i])
		}
		return agents, nil
	}

	return nil, errNotImplemented
}

// DescribeCreditUsageInfo returns credit usage information.
func (r *CreditRouter) DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapDescribeCreditUsageInfo, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		var usageType string
		var agentIds []string
		var fillAgent bool
		if req != nil {
			usageType = req.UsageType
			agentIds = req.AgentIds
			fillAgent = req.FillAgent
		}

		// User 模式：不传 InstanceIds 和 FillInstance
		// Agent 模式：透传 InstanceIds（来自 AgentIds）和 FillInstance（来自 FillAgent）
		apiReq := &cloudapi.DescribeCreditUsageInfoReq{
			LoginToken:    authCodeCred.LoginToken(),
			SessionId:     authCodeCred.SessionID(),
			LoginRegionId: "",
			UsageType:     usageType,
		}
		if usageType != "User" {
			apiReq.InstanceIds = agentIds
			apiReq.FillInstance = fillAgent
		}

		resp, err := r.container.SalesClient().AnonymousDescribeCreditUsageInfo(ctx, apiReq)
		if err != nil {
			return nil, err
		}

		usageInfoList := make([]model.CreditUsageInfoItem, len(resp.UsageInfoList))
		for i, item := range resp.UsageInfoList {
			var trendList []model.CreditTrendItem
			if len(item.UsageInfo.CreditTrendList) > 0 {
				trendList = make([]model.CreditTrendItem, len(item.UsageInfo.CreditTrendList))
				for j, t := range item.UsageInfo.CreditTrendList {
					trendList[j] = model.CreditTrendItem{
						UsedCredit: t.UsedCredit,
						TimePoint:  t.TimePoint,
					}
				}
			}
			usageInfoList[i] = model.CreditUsageInfoItem{
				UsageInfoKey: item.UsageInfoKey,
				UsageInfo: model.CreditUsageData{
					TotalUsedCredit:     item.UsageInfo.TotalUsedCredit,
					DayUsedCredit:       item.UsageInfo.DayUsedCredit,
					WeekUsedCredit:      item.UsageInfo.WeekUsedCredit,
					PeriodTotalCredit:   float64(item.UsageInfo.PeriodTotalCredit) / creditPeriodUnit,
					PeriodUsedCredit:    float64(item.UsageInfo.PeriodUsedCredit) / creditPeriodUnit,
					TotalCredit:         item.UsageInfo.TotalCredit,
					WarnPercent:         item.UsageInfo.WarnPercent,
					CurrentRemainCredit: item.UsageInfo.CurrentRemainCredit,
					CurrentInstanceId:   item.UsageInfo.CurrentInstanceId,
					RemainCredit:        item.UsageInfo.RemainCredit,
					CurrentTotalCredit:  item.UsageInfo.CurrentTotalCredit,
					CurrentUsedCredit:   item.UsageInfo.CurrentUsedCredit,
					CreditTrendList:     trendList,
				},
			}
		}
		return &model.CreditUsageInfo{
			UsageInfoList: usageInfoList,
		}, nil
	}

	return nil, errNotImplemented
}

// --- Type conversion helpers ---

func convertCreditPackageAgent(src *cloudapi.CreditPackageAgentItem) *model.CreditPackageAgent {
	return &model.CreditPackageAgent{
		AgentId:     src.AgentId,
		UsedCredit:  src.UsedCredit,
		TotalCredit: src.TotalCredit,
		ExpiredTime: src.ExpiredTime,
	}
}
