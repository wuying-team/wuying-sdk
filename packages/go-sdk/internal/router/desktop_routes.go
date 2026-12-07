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

// DesktopRoutes handles routing for desktop-related operations
// (DescribeDesktops, ApproveFotaUpdate).
type DesktopRoutes struct {
	container   interfaces.Container
	authChecker *AuthChecker
	logger      *slog.Logger
}

// NewDesktopRoutes creates a new DesktopRoutes instance.
// NOTE: Kept public for internal container access, not for external use.
func NewDesktopRoutes(c interfaces.Container, ac *AuthChecker, logger *slog.Logger) *DesktopRoutes {
	return &DesktopRoutes{
		container:   c,
		authChecker: ac,
		logger:      logger,
	}
}

// DescribeDesktops queries the list of desktops with optional FOTA upgrade detection.
func (r *DesktopRoutes) DescribeDesktops(ctx context.Context, regionId string, desktopIds []string, queryFotaUpdate bool, protocolType string, maxResults int32, nextToken string) (*model.DesktopList, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapDescribeDesktops, authType); err != nil {
		return nil, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		cfg := r.container.Config()

		if regionId == "" {
			regionId = "cn-shanghai"
		}

		req := &cloudapi.DescribeDesktopsReq{
			RegionId:        regionId,
			ClientId:        cfg.ClientID(),
			LoginToken:      authCodeCred.LoginToken(),
			SessionId:       authCodeCred.SessionID(),
			DesktopIds:      desktopIds,
			QueryFotaUpdate: queryFotaUpdate,
			ProtocolType:    protocolType,
			MaxResults:      maxResults,
			NextToken:       nextToken,
		}

		resp, err := r.container.SalesClientForRegion(regionId).DescribeDesktops(ctx, req)
		if err != nil {
			return nil, err
		}

		desktops := make([]*model.Desktop, len(resp.Desktops))
		for i := range resp.Desktops {
			desktops[i] = convertDesktop(&resp.Desktops[i])
		}
		return &model.DesktopList{
			Desktops:  desktops,
			NextToken: resp.NextToken,
		}, nil
	}

	return nil, errNotImplemented
}

// ApproveFotaUpdate triggers a FOTA upgrade for the specified desktop.
func (r *DesktopRoutes) ApproveFotaUpdate(ctx context.Context, regionId, desktopId, appVersion, uuid, targetStatus string) error {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapApproveFotaUpdate, authType); err != nil {
		return err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		cfg := r.container.Config()

		if regionId == "" {
			regionId = "cn-shanghai"
		}

		_, err := r.container.SalesClientForRegion(regionId).ApproveFotaUpdate(ctx, &cloudapi.ApproveFotaUpdateReq{
			RegionId:     regionId,
			ClientId:     cfg.ClientID(),
			LoginToken:   authCodeCred.LoginToken(),
			SessionId:    authCodeCred.SessionID(),
			DesktopId:    desktopId,
			AppVersion:   appVersion,
			Uuid:         uuid,
			TargetStatus: targetStatus,
		})
		if err != nil {
			return err
		}
		return nil
	}

	return errNotImplemented
}

// GenerateSceneUrl generates a scene URL for the specified desktop.
func (r *DesktopRoutes) GenerateSceneUrl(ctx context.Context, regionId, desktopId, scene, clientOS, clientType, uuid string) (string, string, string, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapGenerateSceneUrl, authType); err != nil {
		return "", "", "", err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return "", "", "", fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		cfg := r.container.Config()

		if regionId == "" {
			regionId = "cn-shanghai"
		}

		resp, err := r.container.SalesClientForRegion(regionId).GenerateSceneUrl(ctx, &cloudapi.GenerateSceneUrlReq{
			RegionId:   regionId,
			ClientId:   cfg.ClientID(),
			LoginToken: authCodeCred.LoginToken(),
			SessionId:  authCodeCred.SessionID(),
			DesktopId:  desktopId,
			Scene:      scene,
			ClientOS:   clientOS,
			ClientType: clientType,
			Uuid:       uuid,
		})
		if err != nil {
			return "", "", "", err
		}
		return resp.RequestId, resp.Url, resp.ExpireTime, nil
	}

	return "", "", "", errNotImplemented
}

// GenerateSceneKey shares the user credential owner and resource-region route.
func (r *DesktopRoutes) GenerateSceneKey(ctx context.Context, region, desktop, scene string) (*model.GenerateSceneKeyResponse, error) {
	credential := r.container.Credential()
	if err := r.authChecker.Check(CapGenerateSceneKey, credential.Type()); err != nil {
		return nil, model.NewBusinessError("FORBIDDEN", "not_started")
	}
	user, ok := credential.(*internalauth.AuthCodeCredential)
	if !ok {
		return nil, model.NewBusinessError("FORBIDDEN", "not_started")
	}
	return r.container.SalesClientForRegion(region).GenerateSceneKey(ctx, region, desktop, scene,
		r.container.Config().ClientID(), user.LoginToken(), user.SessionID(), user.LoginRegionID())
}

// --- Type conversion helpers ---

func convertDesktop(src *cloudapi.DesktopInfoEntry) *model.Desktop {
	d := &model.Desktop{
		DesktopId:   src.DesktopId,
		DesktopName: src.DesktopName,
		Status:      src.DesktopStatus,
	}
	if src.FotaUpdate != nil {
		d.FotaUpdate = &model.FotaUpdate{
			NewDcdVersion:     src.FotaUpdate.NewDcdVersion,
			CurrentAppVersion: src.FotaUpdate.CurrentAppVersion,
			NewAppVersion:     src.FotaUpdate.NewAppVersion,
			ReleaseNote:       src.FotaUpdate.ReleaseNote,
			Size:              src.FotaUpdate.Size,
		}
	}
	return d
}

// ListSceneFeatures returns all advertised scene features in server order.
// This is an internal method not registered as a capability — only called by other services.
func (r *DesktopRoutes) ListSceneFeatures(ctx context.Context, regionId, desktopId string) ([]model.SceneFeatureInfo, error) {
	credential := r.container.Credential()
	authType := credential.Type()

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*internalauth.AuthCodeCredential)
		if !ok {
			return nil, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}

		cfg := r.container.Config()

		if regionId == "" {
			regionId = "cn-shanghai"
		}

		resp, err := r.container.SalesClientForRegion(regionId).DescribeUserResourceFeatures(ctx, &cloudapi.DescribeUserResourceFeaturesReq{
			RegionId:        regionId,
			ClientId:        cfg.ClientID(),
			LoginToken:      authCodeCred.LoginToken(),
			SessionId:       authCodeCred.SessionID(),
			FeatureTypeList: []string{"PortService"},
			Resources: []cloudapi.ResourceItem{
				{
					ResourceType: "Desktop",
					ResourceId:   desktopId,
				},
			},
		})
		if err != nil {
			return nil, err
		}

		features := []model.SceneFeatureInfo{}
		// Keep every advertised feature, in server order.
		for _, data := range resp.Data {
			for _, rf := range data.ResourceFeatures {
				for _, feat := range rf.FeatureList {
					if feat.FeatureId != "" {
						features = append(features, model.SceneFeatureInfo{FeatureID: feat.FeatureId, FeatureName: feat.FeatureName, Icon: feat.Icon})
					}
				}
			}
		}

		return features, nil
	}

	return nil, errNotImplemented
}

func (r *DesktopRoutes) DescribeUserResourceFeatures(ctx context.Context, regionId, desktopId string) (string, error) {
	features, e := r.ListSceneFeatures(ctx, regionId, desktopId)
	if e != nil {
		return "", e
	}
	if len(features) > 0 {
		return features[0].FeatureID, nil
	}
	return "", nil
}
