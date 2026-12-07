package router

import (
	"context"
	"fmt"
	auth "github.com/aliyun/wuying-sdk-go/internal/auth"
	"github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
	"github.com/aliyun/wuying-sdk-go/internal/interfaces"
	"github.com/aliyun/wuying-sdk-go/model"
	"time"
)

type CloudAgentRoutes struct {
	container   interfaces.Container
	authChecker *AuthChecker
}

func NewCloudAgentRoutes(c interfaces.Container) *CloudAgentRoutes {
	return &CloudAgentRoutes{container: c, authChecker: NewAuthChecker()}
}
func (r *CloudAgentRoutes) GetAgentList(ctx context.Context, pageNum, pageSize int, keyword, agentPlatform string) ([]*runtimeInstance, int, error) {
	credential := r.container.Credential()
	authType := credential.Type()
	if err := r.authChecker.Check(CapGetAgentList, authType); err != nil {
		return nil, 0, err
	}

	if authType == model.AuthTypeAuthCode {
		authCodeCred, ok := credential.(*auth.AuthCodeCredential)
		if !ok {
			return nil, 0, fmt.Errorf("wuying: credential type mismatch: expected AuthCodeCredential")
		}
		cfg := r.container.Config()
		req := &cloudapi.ListAgentInstancesReq{
			LoginToken:      authCodeCred.LoginToken(),
			SessionId:       authCodeCred.SessionID(),
			LoginRegionId:   authCodeCred.LoginRegionID(),
			ClientId:        cfg.ClientID(),
			RuntimeTypeList: []string{"CloudDesktop"},
			AgentPlatform:   agentPlatform,
		}
		// Auto-inject current end user id as AuthUsers so the result is filtered
		// to agents authorized to the currently logged-in user.
		if endUserID := authCodeCred.EndUserID(); endUserID != "" {
			req.AuthUsers = []string{endUserID}
		}
		if keyword != "" {
			req.AgentInstanceName = keyword
		}
		resp, err := r.container.AppstreamClient().ListAgentInstances(ctx, req)
		if err != nil {
			return nil, 0, err
		}
		agents := make([]*runtimeInstance, len(resp.Data))
		for i, a := range resp.Data {
			agent := &runtimeInstance{
				ID:                a.AgentInstanceId,
				Status:            cloudAgentStatus(a.AgentInstanceStatus),
				OnlineStatus:      model.AgentStatusOffline,
				CreatedAt:         time.Now().UTC(),
				Name:              a.AgentInstanceName,
				Type:              a.AgentProvider,
				AvatarUrl:         a.AvatarUrl,
				Description:       a.Description,
				RuntimeID:         a.RuntimeId,
				RuntimeType:       a.RuntimeType,
				RegionID:          a.RegionId,
				OsType:            a.OsType,
				IMID:              a.AgentImId,
				SimplePersonaType: a.SimplePersonaType,
				SimpleModelType:   a.SimpleModelType,
				AgentPlatform:     a.AgentPlatform,
			}
			if a.AgentInstanceStatus == "Running" {
				agent.OnlineStatus = model.AgentStatusOnline
			}
			if a.RuntimeResourceInfo != nil {
				agent.RuntimeResourceInfo = &model.RuntimeResourceInfo{
					ResourceId:      a.RuntimeResourceInfo.ResourceId,
					ResourceStatus:  a.RuntimeResourceInfo.ResourceStatus,
					ResourceName:    a.RuntimeResourceInfo.ResourceName,
					LocalDeviceName: a.RuntimeResourceInfo.LocalDeviceName,
				}
			}
			agents[i] = agent
		}
		return agents, resp.TotalCount, nil
	}

	return nil, 0, errNotImplemented
}

func cloudAgentStatus(status string) model.AgentStatus {
	switch status {
	case "Running":
		return model.AgentStatusReady
	case "Building", "Creating", "Starting":
		return model.AgentStatusBuilding
	case "Error", "Failed":
		return model.AgentStatusError
	default:
		return model.AgentStatusUnknown
	}
}

// Internal cloud transport payload; public Agent is the business-domain model.
type runtimeInstance struct {
	// OnlineStatus is a cloud API projection, never an IM presence subscription.
	OnlineStatus model.AgentStatus `json:"online_status,omitempty"`
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Type         string            `json:"type"`
	SessionID    string            `json:"session_id,omitempty"`
	Metadata     map[string]string `json:"metadata,omitempty"`
	CreatedAt    time.Time         `json:"created_at"`

	// Fields populated from ListAgentInstance API
	AvatarUrl         string `json:"avatar_url,omitempty"`
	Description       string `json:"description,omitempty"`
	RuntimeID         string `json:"runtime_id,omitempty"`
	RuntimeType       string `json:"runtime_type,omitempty"`
	RegionID          string `json:"region_id,omitempty"`
	OsType            string `json:"os_type,omitempty"`
	IMID              string `json:"im_id,omitempty"`
	SimplePersonaType string `json:"simple_persona_type,omitempty"`
	SimpleModelType   string `json:"simple_model_type,omitempty"`
	AgentPlatform     string `json:"agent_platform,omitempty"` // ENTERPRISE / JVS / ENTERPRISE_JVS

	// RuntimeResourceInfo describes the runtime/desktop resource backing this agent.
	RuntimeResourceInfo *model.RuntimeResourceInfo `json:"runtime_resource_info,omitempty"`

	// FOTA 升级信息（仅 QueryFotaUpdate=true 时填充）
	FotaUpdate *model.AgentFotaUpdate `json:"fota_update,omitempty"`

	// OpenIM online status (populated by subscribing to user status)
	Status model.AgentStatus `json:"status,omitempty"`
}
