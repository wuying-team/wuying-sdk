package service

import (
	"context"
	"errors"
	"log/slog"

	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
)

// DesktopService handles business logic for desktop-related operations.
type DesktopService struct {
	container    interfaces.Container
	retryer      *Retryer
	errorHandler *ErrorHandler
	logger       *slog.Logger
}

// NewDesktopService creates a new DesktopService instance.
func NewDesktopService(c interfaces.Container) *DesktopService {
	cfg := c.Config()
	eh := NewErrorHandler()
	retryer := NewRetryer(cfg.MaxRetries(), cfg.RetryBaseDelay(), cfg.RetryMaxDelay())
	logger := cfg.Logger().With("module", "desktop-service")
	return &DesktopService{
		container:    c,
		retryer:      retryer,
		errorHandler: eh,
		logger:       logger,
	}
}

// DescribeDesktops queries the list of desktops with retry support.
func (s *DesktopService) DescribeDesktops(ctx context.Context, regionId string, desktopIds []string, queryFotaUpdate bool, protocolType string, maxResults int32, nextToken string) (*model.DesktopList, error) {
	var result *model.DesktopList
	err := s.retryer.Do(ctx, func() error {
		var e error
		result, e = s.container.DesktopRoutes().DescribeDesktops(ctx, regionId, desktopIds, queryFotaUpdate, protocolType, maxResults, nextToken)
		if e != nil {
			return s.errorHandler.Classify(e, "DescribeDesktops")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "DescribeDesktops", "error", err)
		return nil, err
	}
	return result, nil
}

// ApproveFotaUpdate dispatches once. The device UUID is not a replay token.
func (s *DesktopService) ApproveFotaUpdate(ctx context.Context, regionId, desktopId, appVersion, uuid, targetStatus string) error {
	err := s.container.DesktopRoutes().ApproveFotaUpdate(ctx, regionId, desktopId, appVersion, uuid, targetStatus)
	if err != nil {
		var business *model.BusinessError
		if !errors.As(err, &business) {
			err = s.errorHandler.Classify(err, "ApproveFotaUpdate")
		}
		s.logger.Debug("operation failed", "op", "ApproveFotaUpdate", "error", err)
		return err
	}
	return nil
}

// GenerateSceneUrl generates a scene URL for the specified desktop with retry support.
func (s *DesktopService) GenerateSceneUrl(ctx context.Context, regionId, desktopId, scene, clientOS, clientType, uuid string) (string, string, string, error) {
	var requestId, url, expireTime string
	err := s.retryer.Do(ctx, func() error {
		var e error
		requestId, url, expireTime, e = s.container.DesktopRoutes().GenerateSceneUrl(ctx, regionId, desktopId, scene, clientOS, clientType, uuid)
		if e != nil {
			return s.errorHandler.Classify(e, "GenerateSceneUrl")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "GenerateSceneUrl", "error", err)
		return "", "", "", err
	}
	return requestId, url, expireTime, nil
}

// GenerateSceneKey must never enter the read retryer: issuance may have succeeded before a failure.
func (s *DesktopService) GenerateSceneKey(ctx context.Context, region, desktop, scene string) (*model.GenerateSceneKeyResponse, error) {
	return s.container.DesktopRoutes().GenerateSceneKey(ctx, region, desktop, scene)
}

// DescribeUserResourceFeatures queries available features for the specified desktop with retry support.
// Returns the first ENABLED FeatureId, or empty string if none found.
func (s *DesktopService) DescribeUserResourceFeatures(ctx context.Context, regionId, desktopId string) (string, error) {
	var featureId string
	err := s.retryer.Do(ctx, func() error {
		var e error
		featureId, e = s.container.DesktopRoutes().DescribeUserResourceFeatures(ctx, regionId, desktopId)
		if e != nil {
			return s.errorHandler.Classify(e, "DescribeUserResourceFeatures")
		}
		return nil
	})
	if err != nil {
		s.logger.Debug("operation failed", "op", "DescribeUserResourceFeatures", "error", err)
		return "", err
	}
	return featureId, nil
}

func (s *DesktopService) ListSceneFeatures(ctx context.Context, region, desktop string) ([]model.SceneFeatureInfo, error) {
	var out []model.SceneFeatureInfo
	e := s.retryer.Do(ctx, func() error {
		if r, ok := s.container.DesktopRoutes().(interface {
			ListSceneFeatures(context.Context, string, string) ([]model.SceneFeatureInfo, error)
		}); ok {
			var e error
			out, e = r.ListSceneFeatures(ctx, region, desktop)
			return e
		}
		id, e := s.container.DesktopRoutes().DescribeUserResourceFeatures(ctx, region, desktop)
		if id != "" {
			out = []model.SceneFeatureInfo{{FeatureID: id}}
		}
		return e
	})
	return out, e
}
