package model

// CloudFileRef identifies a completed file in the cloud drive of this conversation.
type CloudFileRef struct {
	RegionID           string `json:"regionId"`
	DriveID            string `json:"driveId"`
	FileID             string `json:"fileId"`
	StorageEnvironment string `json:"storageEnvironment,omitempty"`
}

// AttachCloudFileRequest uses one stable UUID and exact scope/file for recovery.
type AttachCloudFileRequest struct {
	ConversationRef
	ClientCommandID string       `json:"clientCommandId"`
	File            CloudFileRef `json:"file"`
}
type Attachment struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name"`
	Mime         string `json:"mime"`
	Size         Int64  `json:"size"`
	Kind         string `json:"kind,omitempty"`
}
