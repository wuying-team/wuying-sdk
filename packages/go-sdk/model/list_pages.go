package model

type ActiveExecutionPage struct {
	Page[ActiveExecution]
	Complete bool `json:"complete"`
}
type WorkspaceList struct {
	Page[Workspace]
	Current           Workspace `json:"current"`
	ParentWorkspaceID string    `json:"parentWorkspaceId,omitempty"`
}
type DraftAttachmentPage struct {
	Page[DraftAttachment]
	DraftRef
	RemoteUpload Capability `json:"remoteUpload"`
}
type WyDrivePage struct {
	RequestID string `json:"requestId"`
	Page[WyDrive]
	TotalSize         int64 `json:"totalSize"`
	UsedSize          int64 `json:"usedSize"`
	CapacityNotEnough bool  `json:"capacityNotEnough"`
}
