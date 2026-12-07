package container

import (
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/aliyun/wuying-sdk-go/config"
	internalauth "github.com/aliyun/wuying-sdk-go/internal/auth"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/internal/router"
	"github.com/aliyun/wuying-sdk-go/internal/service"
	"github.com/aliyun/wuying-sdk-go/model"
)

// tokenAPIAdapter adapts cloudapi.AnonymousClient to internalauth.TokenAPI interface.
type tokenAPIAdapter struct {
	client *cloudapi.AnonymousClient
}

func (a *tokenAPIAdapter) GetStsToken(ctx context.Context, authCode string) (sessionId, endUserId, loginToken string, err error) {
	resp, err := a.client.GetStsToken(ctx, &cloudapi.GetStsTokenReq{AuthCode: authCode})
	if err != nil {
		return "", "", "", err
	}
	if resp.StsTokenModel == nil {
		return "", "", "", fmt.Errorf("get sts token: empty response")
	}
	return resp.StsTokenModel.SessionId, resp.StsTokenModel.EndUserId, resp.StsTokenModel.LoginToken, nil
}

func (a *tokenAPIAdapter) RefreshLoginToken(ctx context.Context, clientId, sessionId, endUserId, loginToken string) (string, error) {
	resp, err := a.client.RefreshLoginToken(ctx, &cloudapi.RefreshLoginTokenReq{
		ClientId:   clientId,
		SessionId:  sessionId,
		EndUserId:  endUserId,
		LoginToken: loginToken,
	})
	if err != nil {
		return "", err
	}
	return resp.LoginToken, nil
}

var _ interfaces.Container = (*ServiceContainer)(nil)

type ServiceContainer struct {
	cfg        config.Config
	credential model.Credential

	appstreamClient *cloudapi.AnonymousClient

	// Skill Management client for Skill APIs (eagerly created).
	skillMgmtClient *cloudapi.AnonymousClient

	// Sales client for Credit/Sales APIs (eagerly created).
	salesClient *cloudapi.AnonymousClient

	// salesClientCache caches per-region sales clients (key: regionId, value: *cloudapi.AnonymousClient).
	salesClientCache sync.Map

	_authChecker *router.AuthChecker
	logger       *slog.Logger

	skillRouterMu   sync.Mutex
	skillRouterInit bool
	skillRouter     *router.SkillRouter

	skillSvcMu   sync.Mutex
	skillSvcInit bool
	skillSvc     *service.SkillService

	creditRouterMu   sync.Mutex
	creditRouterInit bool
	creditRouter     *router.CreditRouter

	creditSvcMu   sync.Mutex
	creditSvcInit bool
	creditSvc     *service.CreditService

	desktopRoutesMu   sync.Mutex
	desktopRoutesInit bool
	desktopRoutes     *router.DesktopRoutes

	desktopSvcMu   sync.Mutex
	desktopSvcInit bool
	desktopSvc     *service.DesktopService

	// CloudAPI client for AK/SK signed API calls (lazy, nil if AK/SK not configured)
	cloudAPIClientMu   sync.Mutex
	cloudAPIClientInit bool
	cloudAPIClient     *cloudapi.Client

	lifecycleMu sync.RWMutex
	closed      bool
}

func newServiceContainer(cfg config.Config, credential model.Credential) (*ServiceContainer, error) {
	sc := &ServiceContainer{
		cfg:             cfg,
		credential:      credential,
		appstreamClient: cloudapi.NewAnonymousClient(cfg.AppStreamEndpoint(), cfg.Timeout()),
		skillMgmtClient: cloudapi.NewAnonymousClient(cfg.SkillMgmtEndpoint(), cfg.Timeout()),
		salesClient:     cloudapi.NewAnonymousClient(cfg.SalesEndpoint(), 10*time.Second),
	}

	cloudapiLogger := cfg.Logger().With("module", "cloudapi")
	sc.appstreamClient.SetLogger(cloudapiLogger)
	sc.skillMgmtClient.SetLogger(cfg.Logger().With("module", "cloudapi-skill-mgmt"))
	sc.salesClient.SetLogger(cfg.Logger().With("module", "cloudapi-sales"))

	if authCodeCred, ok := credential.(*internalauth.AuthCodeCredential); ok {
		adapter := &tokenAPIAdapter{client: sc.appstreamClient}
		if err := internalauth.SetupAuthCodeCredential(authCodeCred, cfg, adapter); err != nil {
			return nil, err
		}
	}

	return sc, nil
}

func (sc *ServiceContainer) Config() config.Config                      { return sc.cfg }
func (sc *ServiceContainer) Credential() model.Credential               { return sc.credential }
func (sc *ServiceContainer) AppstreamClient() *cloudapi.AnonymousClient { return sc.appstreamClient }
func (sc *ServiceContainer) SkillMgmtClient() *cloudapi.AnonymousClient { return sc.skillMgmtClient }
func (sc *ServiceContainer) SalesClient() *cloudapi.AnonymousClient     { return sc.salesClient }

// SalesClientForRegion returns a sales API client for the given regionId.
// Clients are cached per-region. When regionId is empty, defaults to "cn-shanghai".
// Standard ECD endpoints vary by region; custom endpoints stay intact, as in Node.
func (sc *ServiceContainer) SalesClientForRegion(regionId string) *cloudapi.AnonymousClient {
	if regionId == "" {
		regionId = "cn-shanghai"
	}
	if client, ok := sc.salesClientCache.Load(regionId); ok {
		return client.(*cloudapi.AnonymousClient)
	}
	for _, r := range regionId {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
			return cloudapi.NewAnonymousClient("", sc.cfg.Timeout())
		}
	}
	endpoint := sc.cfg.SalesEndpoint()
	if u, err := url.Parse(endpoint); err == nil {
		parts := strings.Split(u.Hostname(), ".")
		if len(parts) == 4 && parts[0] == "ecd" && parts[2] == "aliyuncs" && parts[3] == "com" {
			port := u.Port()
			u.Host = "ecd." + regionId + ".aliyuncs.com"
			if port != "" {
				u.Host += ":" + port
			}
			endpoint = u.String()
		}
	}
	client := cloudapi.NewAnonymousClient(endpoint, 10*time.Second)
	client.SetLogger(sc.cfg.Logger().With("module", "cloudapi-sales", "region", regionId))
	actual, loaded := sc.salesClientCache.LoadOrStore(regionId, client)
	if loaded {
		return actual.(*cloudapi.AnonymousClient)
	}
	return client
}
func (sc *ServiceContainer) authChecker() *router.AuthChecker {
	if sc._authChecker == nil {
		sc._authChecker = router.NewAuthChecker()
	}
	return sc._authChecker
}

func (sc *ServiceContainer) routeLogger() *slog.Logger {
	if sc.logger == nil {
		sc.logger = sc.cfg.Logger().With("module", "router")
	}
	return sc.logger
}

// SkillRouter returns the skill router instance (lazy initialization).
func (sc *ServiceContainer) SkillRouter() interfaces.SkillRouter {
	sc.skillRouterMu.Lock()
	defer sc.skillRouterMu.Unlock()
	if !sc.skillRouterInit {
		sc.skillRouter = router.NewSkillRouter(sc)
		sc.skillRouterInit = true
	}
	return sc.skillRouter
}

// SkillService returns the skill service instance (lazy initialization).
func (sc *ServiceContainer) SkillService() interfaces.SkillService {
	sc.skillSvcMu.Lock()
	defer sc.skillSvcMu.Unlock()
	if !sc.skillSvcInit {
		sc.skillSvc = service.NewSkillService(sc)
		sc.skillSvcInit = true
	}
	return sc.skillSvc
}

// CreditRouter returns the credit router instance (lazy initialization).
func (sc *ServiceContainer) CreditRouter() interfaces.CreditRouter {
	sc.creditRouterMu.Lock()
	defer sc.creditRouterMu.Unlock()
	if !sc.creditRouterInit {
		sc.creditRouter = router.NewCreditRouter(sc)
		sc.creditRouterInit = true
	}
	return sc.creditRouter
}

// CreditService returns the credit service instance (lazy initialization).
func (sc *ServiceContainer) CreditService() interfaces.CreditService {
	sc.creditSvcMu.Lock()
	defer sc.creditSvcMu.Unlock()
	if !sc.creditSvcInit {
		sc.creditSvc = service.NewCreditService(sc)
		sc.creditSvcInit = true
	}
	return sc.creditSvc
}

// CloudAPIClient returns the AK/SK signed cloud API client (lazy initialization).
// Returns nil if AccessKeyID/AccessKeySecret are not configured.
func (sc *ServiceContainer) CloudAPIClient() *cloudapi.Client {
	sc.cloudAPIClientMu.Lock()
	defer sc.cloudAPIClientMu.Unlock()
	if !sc.cloudAPIClientInit {
		akID := sc.cfg.AccessKeyID()
		akSecret := sc.cfg.AccessKeySecret()
		if akID != "" && akSecret != "" {
			sc.cloudAPIClient = cloudapi.NewClient(sc.cfg.AppStreamEndpoint(), akID, akSecret, sc.cfg.Timeout())
			sc.cloudAPIClient.SetLogger(sc.cfg.Logger().With("module", "cloudapi-aksk"))
		}
		sc.cloudAPIClientInit = true
	}
	return sc.cloudAPIClient
}

// DesktopRoutes returns the desktop routes instance (lazy initialization).
func (sc *ServiceContainer) DesktopRoutes() interfaces.DesktopRoutes {
	sc.desktopRoutesMu.Lock()
	defer sc.desktopRoutesMu.Unlock()
	if !sc.desktopRoutesInit {
		sc.desktopRoutes = router.NewDesktopRoutes(sc, sc.authChecker(), sc.routeLogger())
		sc.desktopRoutesInit = true
	}
	return sc.desktopRoutes
}

// DesktopService returns the desktop service instance (lazy initialization).
func (sc *ServiceContainer) DesktopService() interfaces.DesktopService {
	sc.desktopSvcMu.Lock()
	defer sc.desktopSvcMu.Unlock()
	if !sc.desktopSvcInit {
		sc.desktopSvc = service.NewDesktopService(sc)
		sc.desktopSvcInit = true
	}
	return sc.desktopSvc
}

// CheckOpen fences managers retained after their Client closes.
func (sc *ServiceContainer) CheckOpen() error {
	sc.lifecycleMu.RLock()
	defer sc.lifecycleMu.RUnlock()
	if sc.closed {
		return model.NewBusinessError("CLIENT_CLOSED", "not_started")
	}
	return nil
}
func (sc *ServiceContainer) Close() error {
	sc.lifecycleMu.Lock()
	if sc.closed {
		sc.lifecycleMu.Unlock()
		return nil
	}
	sc.closed = true
	sc.lifecycleMu.Unlock()
	sc.skillSvcMu.Lock()
	if sc.skillSvc != nil {
		sc.skillSvc.Close()
	}
	sc.skillSvcMu.Unlock()
	if c, ok := sc.credential.(*internalauth.AuthCodeCredential); ok {
		c.StopAutoRefresh()
	}
	return nil
}

// New creates an instance-owned cloud container; no global state is reused.
func New(cfg config.Config, credential model.Credential) (*ServiceContainer, error) {
	return newServiceContainer(cfg, credential)
}
