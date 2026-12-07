package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	"github.com/aliyun/wuying-sdk-go/internal/container"
	"github.com/aliyun/wuying-sdk-go/internal/runtimecommand"
	"github.com/aliyun/wuying-sdk-go/model"
	"runtime"
)

type RuntimeManager struct {
	sc       *container.ServiceContainer
	service  servicePort
	commands *runtimecommand.Service
	check    func() error
}

func NewRuntimeManager(sc *container.ServiceContainer, service *business.Service, commands *runtimecommand.Service, check func() error) *RuntimeManager {
	var port servicePort
	if service != nil {
		port = service
	}
	return &RuntimeManager{sc: sc, service: port, commands: commands, check: check}
}
func (m *RuntimeManager) container(ctx context.Context) (*container.ServiceContainer, error) {
	if ctx == nil {
		return nil, model.NewBusinessError("INVALID_ARGUMENT", "not_started")
	}
	if m.check != nil {
		if e := m.check(); e != nil {
			return nil, e
		}
	}
	if m.sc == nil {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	if e := m.sc.CheckOpen(); e != nil {
		return nil, e
	}
	c := m.sc.Credential()
	if c.IsExpired() {
		if e := c.Refresh(ctx); e != nil {
			return nil, e
		}
	}
	return m.sc, nil
}
func (m *RuntimeManager) readDescribeCreditPackageAgents(ctx context.Context, req *DescribeCreditPackageAgentsRequest, opts ...CallOption) ([]*model.CreditPackageAgent, error) {
	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}
	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	var agentType string
	var agentIds []string
	var fillAgent bool
	if req != nil {
		agentType = req.AgentType
		agentIds = req.AgentIds
		fillAgent = req.FillAgent
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			agents, err := sc.CreditService().DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent)
			o.asyncCallback(agents, err)
		})
		return nil, nil
	}

	return sc.CreditService().DescribeCreditPackageAgents(ctx, agentType, agentIds, fillAgent)
}

// DescribeCreditUsageInfo retrieves credit usage information.
// Supports both sync and async modes via CallOption.
//
// Sync usage:
//
//	info, err := mgr.DescribeCreditUsageInfo(ctx, &manager.DescribeCreditUsageInfoRequest{UsageType: "agent"})
//
// Async usage:
//
//	mgr.DescribeCreditUsageInfo(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    info := result.(*model.CreditUsageInfo)
//	    // handle result or error
//	}))
func (m *RuntimeManager) DescribeCreditUsageInfo(ctx context.Context, req *DescribeCreditUsageInfoRequest, opts ...CallOption) (*model.CreditUsageInfo, error) {
	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}
	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	var modelReq *model.DescribeCreditUsageInfoRequest
	if req != nil {
		modelReq = &model.DescribeCreditUsageInfoRequest{
			UsageType: req.UsageType,
			AgentIds:  req.AgentIds,
			FillAgent: req.FillAgent,
		}
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			info, err := sc.CreditService().DescribeCreditUsageInfo(ctx, modelReq)
			o.asyncCallback(info, err)
		})
		return nil, nil
	}

	return sc.CreditService().DescribeCreditUsageInfo(ctx, modelReq)
}

// --- Desktop Operations ---

// describeDesktopsInternal queries the list of desktops with optional FOTA upgrade detection.
// This is an internal method not exported to external callers.
func (m *RuntimeManager) ApproveFotaUpdate(ctx context.Context, req *ApproveFotaUpdateRequest, opts ...CallOption) error {
	if req == nil || req.ResourceId == "" || req.AppVersion == "" {
		return invalid()
	}
	sc, err := m.container(ctx)
	if err != nil {
		return err
	}

	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() {
			err := sc.DesktopService().ApproveFotaUpdate(ctx, req.RegionId, req.ResourceId, req.AppVersion, req.Uuid, req.TargetStatus)
			o.asyncCallback(nil, err)
		})
		return nil
	}

	return sc.DesktopService().ApproveFotaUpdate(ctx, req.RegionId, req.ResourceId, req.AppVersion, req.Uuid, req.TargetStatus)
}

// GenerateSceneUrl generates a scene URL for the specified desktop.
// Supports both sync and async modes via CallOption.
//
// Sync usage:
//
//	resp, err := mgr.GenerateSceneUrl(ctx, &manager.GenerateSceneUrlRequest{
//	    DesktopId: agent.RuntimeResourceInfo.ResourceId,
//	    Scene:     "app-0a9mg1hbum7mueze1",
//	})
//
// Async usage:
//
//	mgr.GenerateSceneUrl(ctx, req, manager.WithAsync(func(result interface{}, err error) {
//	    resp := result.(*GenerateSceneUrlResponse)
//	    // handle result or error
//	}))
func (m *RuntimeManager) GenerateSceneUrl(ctx context.Context, req *GenerateSceneUrlRequest, opts ...CallOption) (*GenerateSceneUrlResponse, error) {
	if req == nil || req.DesktopId == "" {
		return nil, invalid()
	}
	sc, err := m.container(ctx)
	if err != nil {
		return nil, err
	}

	o := &callOptions{}
	for _, opt := range opts {
		opt(o)
	}

	run := func() (*GenerateSceneUrlResponse, error) {
		features := []model.SceneFeatureInfo{}
		if req.Scene != "" {
			features = append(features, model.SceneFeatureInfo{FeatureID: req.Scene})
		} else if reader, ok := sc.DesktopService().(interface {
			ListSceneFeatures(context.Context, string, string) ([]model.SceneFeatureInfo, error)
		}); ok {
			features, _ = reader.ListSceneFeatures(ctx, req.RegionId, req.DesktopId)
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if len(features) == 0 {
			features = append(features, model.SceneFeatureInfo{})
		}
		out := &GenerateSceneUrlResponse{Items: []model.SceneURLItem{}}
		for _, feature := range features {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			id, url, expiry, e := sc.DesktopService().GenerateSceneUrl(ctx, req.RegionId, req.DesktopId, feature.FeatureID, sceneClientOS(req.ClientOS), sceneClientType(req.ClientType), req.Uuid)
			if e != nil {
				continue
			}
			if url != "" {
				out.Items = append(out.Items, model.SceneURLItem{RequestID: id, URL: url, Feature: feature})
				if out.Url == "" {
					out.RequestId = id
					out.Url = url
					out.ExpireTime = expiry
				}
			}
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return out, nil
	}
	if o.asyncCallback != nil {
		safeGo(o.asyncCallback, func() { value, e := run(); o.asyncCallback(value, e) })
		return nil, nil
	}
	return run()

}

// enrichAgentsFotaUpdate 按 regionId 分组查询 FOTA 升级信息并回填到 Agent。
func sceneClientType(value string) string {
	if value != "" {
		return value
	}
	return "Web"
}
func sceneClientOS(value string) string {
	if value != "" {
		return value
	}
	switch runtime.GOOS {
	case "darwin":
		return "MacOS"
	case "windows":
		return "Windows"
	case "linux":
		return "Linux"
	case "android":
		return "Android"
	case "ios":
		return "iOS"
	}
	return ""
}

func (a *RuntimeManager) readListRuntimes(ctx context.Context) ([]model.Runtime, error) {
	if a == nil || a.service == nil {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}

	result, err := a.service.Runtimes(ctx)
	if err != nil {
		return nil, err
	}
	return result.Data, nil
}

func (a *RuntimeManager) SubscribeRuntimes(ctx context.Context, o model.SubscriptionListener[[]model.Runtime]) (model.Subscription, error) {
	if a == nil || a.service == nil {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}

	return observe(ctx, a.service, a.service.Runtimes, o)
}

func (a *RuntimeManager) GetHostCapabilities(ctx context.Context, r model.RuntimeRef) (model.Snapshot[model.HostCapabilities], error) {
	if a == nil || a.service == nil {
		return model.Snapshot[model.HostCapabilities]{}, model.NewBusinessError("UNSUPPORTED", "not_started")
	}

	if r.RuntimeID == "" {
		return model.Snapshot[model.HostCapabilities]{}, invalid()
	}
	catalog, e := a.service.Agents(ctx, r.RuntimeID)
	if e != nil {
		return model.Snapshot[model.HostCapabilities]{}, e
	}
	no := model.Capability{ReasonCode: "REMOTE_HOST_CAPABILITY_NOT_NEGOTIATED"}
	return model.Snapshot[model.HostCapabilities]{Projection: catalog.Projection, Data: model.HostCapabilities{RuntimeRef: r, WorkspaceQuery: no, WorkspaceCreate: no, WorkspaceSearch: no, Voice: no, Plugins: no, Clipboard: no}}, nil
}

func (m *RuntimeManager) RunCommand(ctx context.Context, r *model.RunCommandRequest, o model.RuntimeCommandListener) (model.RuntimeCommandSubscription, error) {
	if err := m.check(); err != nil {
		return nil, err
	}
	if m.commands == nil {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return m.commands.Run(ctx, r, o)
}
func (m *RuntimeManager) SubscribeCommand(ctx context.Context, r *model.SubscribeCommandRequest, o model.RuntimeCommandListener) (model.RuntimeCommandSubscription, error) {
	if err := m.check(); err != nil {
		return nil, err
	}
	if m.commands == nil {
		return nil, model.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return m.commands.Observe(ctx, r, o)
}
