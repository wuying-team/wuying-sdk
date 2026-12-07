package service

import (
	"context"
	"log/slog"

	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
)

// CreditService handles business logic for credit-related operations.
type CreditService struct {
	container    interfaces.Container
	retryer      *Retryer
	errorHandler *ErrorHandler
	logger       *slog.Logger
}

// NewCreditService creates a new CreditService instance.
func NewCreditService(c interfaces.Container) *CreditService {
	cfg := c.Config()
	eh := NewErrorHandler()
	retryer := NewRetryer(cfg.MaxRetries(), cfg.RetryBaseDelay(), cfg.RetryMaxDelay())
	logger := cfg.Logger().With("module", "credit-service")
	return &CreditService{
		container:    c,
		retryer:      retryer,
		errorHandler: eh,
		logger:       logger,
	}
}

// DescribeCreditPackageAgents returns the list of agents bound to a credit package with retry support.
func (s *CreditService) DescribeCreditPackageAgents(ctx context.Context, agentType string, agentIds []string, fillAgent bool) ([]*model.CreditPackageAgent, error) {
	var agents []*model.CreditPackageAgent
	err := s.retryer.Do(ctx, func() error {
		var e error
		agents, e = s.container.CreditRouter().DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent)
		if e != nil {
			return s.errorHandler.Classify(e, "DescribeCreditPackageAgents")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "DescribeCreditPackageAgents", "error", err)
		return nil, err
	}
	return agents, nil
}

// DescribeCreditUsageInfo returns credit usage information with retry support.
func (s *CreditService) DescribeCreditUsageInfo(ctx context.Context, req *model.DescribeCreditUsageInfoRequest) (*model.CreditUsageInfo, error) {
	var info *model.CreditUsageInfo
	err := s.retryer.Do(ctx, func() error {
		var e error
		info, e = s.container.CreditRouter().DescribeCreditUsageInfo(ctx, req)
		if e != nil {
			return s.errorHandler.Classify(e, "DescribeCreditUsageInfo")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "DescribeCreditUsageInfo", "error", err)
		return nil, err
	}
	return info, nil
}
