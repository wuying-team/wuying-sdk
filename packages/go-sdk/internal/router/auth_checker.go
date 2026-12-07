package router

import (
	sdkerr "github.com/aliyun/wuying-sdk-go/internal/errors"
	"github.com/aliyun/wuying-sdk-go/model"
)

// Capability represents an SDK capability that can be routed.
type Capability string

const (
	CapGetAgentList   Capability = "GetAgentList"
	CapGetAgentStatus Capability = "GetAgentStatus"
	CapCreateSession  Capability = "CreateSession"
	CapSendMessage    Capability = "SendMessage"
	CapGetHistory     Capability = "GetSessionHistoryMessageList"
	CapSubscribeEvent Capability = "SubscribeEvent"

	// Skill capabilities
	CapGetSkill              Capability = "GetSkill"
	CapListSkills            Capability = "ListSkills"
	CapListInstalledSkills   Capability = "ListInstalledSkills"
	CapListCategories        Capability = "ListCategories"
	CapSetSkillEnabled       Capability = "SetSkillEnabled"
	CapGetOperationTask      Capability = "GetOperationTask"
	CapBatchGetOperationTask Capability = "BatchGetOperationTask"

	// Skill extension capabilities
	CapListAgentAuthedSkills Capability = "ListAgentAuthedSkills"
	CapEntInstallSkills      Capability = "EntInstallSkills"
	CapEntUninstallSkills    Capability = "EntUninstallSkills"

	// Credit capabilities
	CapDescribeCreditPackageAgents Capability = "DescribeCreditPackageAgents"
	CapDescribeCreditUsageInfo     Capability = "DescribeCreditUsageInfo"

	// Model config capabilities

	// Agent instance update capability

	// Desktop capabilities
	CapDescribeDesktops  Capability = "DescribeDesktops"
	CapApproveFotaUpdate Capability = "ApproveFotaUpdate"
	CapGenerateSceneUrl  Capability = "GenerateSceneUrl"
	CapGenerateSceneKey  Capability = "GenerateSceneKey"
)

// AuthChecker validates whether a given auth type is allowed to invoke a capability.
type AuthChecker struct {
	permissionMatrix map[Capability][]model.AuthType
}

// NewAuthChecker creates a new AuthChecker with the default permission matrix.
// NOTE: Kept public for internal container access, not for external use.
func NewAuthChecker() *AuthChecker {
	return &AuthChecker{
		permissionMatrix: map[Capability][]model.AuthType{
			CapGetAgentList:   {model.AuthTypeAuthCode},
			CapGetAgentStatus: {model.AuthTypeAuthCode},
			CapCreateSession:  {model.AuthTypeAuthCode},
			CapSendMessage:    {model.AuthTypeAuthCode},
			CapGetHistory:     {model.AuthTypeAuthCode},
			CapSubscribeEvent: {model.AuthTypeAuthCode},

			// Skill permissions
			CapGetSkill:              {model.AuthTypeAuthCode},
			CapListSkills:            {model.AuthTypeAuthCode},
			CapListInstalledSkills:   {model.AuthTypeAuthCode},
			CapListCategories:        {model.AuthTypeAuthCode},
			CapSetSkillEnabled:       {model.AuthTypeAuthCode},
			CapGetOperationTask:      {model.AuthTypeAuthCode},
			CapBatchGetOperationTask: {model.AuthTypeAuthCode},

			// Skill extension permissions
			CapListAgentAuthedSkills: {model.AuthTypeAuthCode},
			CapEntInstallSkills:      {model.AuthTypeAuthCode},
			CapEntUninstallSkills:    {model.AuthTypeAuthCode},

			// Credit permissions
			CapDescribeCreditPackageAgents: {model.AuthTypeAuthCode},
			CapDescribeCreditUsageInfo:     {model.AuthTypeAuthCode},

			// Model config permissions

			// Agent instance update permission

			// Desktop permissions
			CapDescribeDesktops:  {model.AuthTypeAuthCode},
			CapApproveFotaUpdate: {model.AuthTypeAuthCode},
			CapGenerateSceneUrl:  {model.AuthTypeAuthCode},
			CapGenerateSceneKey:  {model.AuthTypeAuthCode},
		},
	}
}

// Check validates that the given auth type is allowed for the capability.
func (c *AuthChecker) Check(cap Capability, authType model.AuthType) error {
	allowed, ok := c.permissionMatrix[cap]
	if !ok {
		return &model.SDKError{
			Code:    sdkerr.ErrCodeInternal.Code(),
			CodeStr: sdkerr.ErrCodeInternal.Message(),
			Message: "wuying: unknown capability: " + string(cap),
		}
	}
	for _, a := range allowed {
		if a == authType {
			return nil
		}
	}
	return &model.SDKError{
		Code:    sdkerr.ErrCodePermissionDenied.Code(),
		CodeStr: sdkerr.ErrCodePermissionDenied.Message(),
		Message: "wuying: permission denied: " + string(cap) + " requires " + authType.String(),
	}
}
