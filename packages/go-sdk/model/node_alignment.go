package model

// Read locators do not grant Runtime execution authority.
type ConversationReadQuery struct {
	ConversationID string `json:"conversationId"`
	RuntimeID      string `json:"runtimeId,omitempty"`
}
type ConversationReadBinding struct {
	ConversationReadQuery
	GroupID              string `json:"groupId"`
	ControllerUserID     string `json:"controllerUserId"`
	MembershipGeneration uint64 `json:"membershipGeneration"`
	JoinedAfterSeq       Int64  `json:"joinedAfterSeq,omitempty"`
	Name                 string `json:"name,omitempty"`
}
type ConversationHistoryQuery struct {
	ConversationReadQuery
	GroupID string `json:"groupId,omitempty"`
	Cursor  string `json:"cursor,omitempty"`
	Limit   int    `json:"limit,omitempty"`
}
type ConversationHistory struct {
	Page[Message]
	Conversation  *Conversation         `json:"conversation,omitempty"`
	Members       []Member              `json:"members"`
	TurnItems     []Item                `json:"turnItems"`
	Turns         []Turn                `json:"turns"`
	Activities    []ExecutionActivity   `json:"activities"`
	Presentations []MessagePresentation `json:"presentations"`
}
type ConversationStorageContext struct {
	ConversationRef
	SchemaVersion      int    `json:"schemaVersion"`
	State              string `json:"state"`
	ProductType        string `json:"productType,omitempty"`
	DriveType          string `json:"driveType,omitempty"`
	IMGroupID          string `json:"imGroupId,omitempty"`
	StorageEnvironment string `json:"storageEnvironment,omitempty"`
	Reason             string `json:"reason,omitempty"`
}
type ConversationAttachmentTarget struct {
	ConversationStorageContext
	StorageConversationID string `json:"storageConversationId"`
	GroupPlatform         string `json:"groupPlatform"`
}
type MessageFileSelection struct {
	MessageID string `json:"messageId"`
	Cursor    string `json:"cursor,omitempty"`
}
type MessageFilesQuery struct {
	ConversationRef
	Messages []MessageFileSelection `json:"messages"`
}
type MessageCloudFile struct {
	RefID        string `json:"refId"`
	SourceKind   string `json:"sourceKind"`
	AttachmentID string `json:"attachmentId,omitempty"`
	Name         string `json:"name"`
	Size         Int64  `json:"size,omitempty"`
	State        string `json:"state"`
	Reason       string `json:"reason,omitempty"`
	GroupID      string `json:"groupId,omitempty"`
	RegionID     string `json:"regionId,omitempty"`
	DriveID      string `json:"driveId,omitempty"`
	FileID       string `json:"fileId,omitempty"`
}
type MessageFilesPage struct {
	MessageID        string             `json:"messageId"`
	Files            []MessageCloudFile `json:"files"`
	ResourceRevision string             `json:"resourceRevision"`
	Coverage         string             `json:"coverage"`
	NextCursor       string             `json:"nextCursor,omitempty"`
}
type MessageFilesResult struct {
	ConversationRef
	SchemaVersion int                `json:"schemaVersion"`
	Messages      []MessageFilesPage `json:"messages"`
}
type ExpertDirectory struct {
	RuntimeRef
	PrimaryAgentID string   `json:"primaryAgentId"`
	Experts        []Expert `json:"experts"`
	Complete       bool     `json:"complete"`
}
type QuestionResponseRef struct {
	ConversationRef
	InteractionID       string `json:"interactionId"`
	OwnerConversationID string `json:"ownerConversationId"`
	TurnID              string `json:"turnId"`
	ExpectedVersion     string `json:"expectedVersion"`
	ClientCommandID     string `json:"clientCommandId"`
}
type LiveProgress struct {
	Generation string `json:"generation"`
	Revision   Int64  `json:"revision"`
}
type LiveProcessItem struct {
	ProcessID            string           `json:"processId"`
	LiveProgress         *LiveProgress    `json:"liveProgress,omitempty"`
	SourceConversationID string           `json:"sourceConversationId"`
	RunID                string           `json:"runId,omitempty"`
	TurnID               string           `json:"turnId,omitempty"`
	Scope                string           `json:"scope"`
	MessageID            string           `json:"messageId,omitempty"`
	MemberID             string           `json:"memberId,omitempty"`
	CanonicalItemID      string           `json:"canonicalItemId,omitempty"`
	CanonicalRevision    Int64            `json:"canonicalRevision,omitempty"`
	LegacyActivityID     string           `json:"legacyActivityId,omitempty"`
	ToolCallID           string           `json:"toolCallId,omitempty"`
	Order                Int64            `json:"order"`
	OrderDomain          string           `json:"orderDomain"`
	Revision             Int64            `json:"revision"`
	State                string           `json:"state"`
	Kind                 string           `json:"kind"`
	Payload              ProcessPayload   `json:"payload"`
	Timing               *ExecutionTiming `json:"timing,omitempty"`
	Coverage             Coverage         `json:"coverage"`
}
type LiveProcessDiagnostics struct {
	Received   int  `json:"received"`
	Accepted   int  `json:"accepted"`
	Duplicates int  `json:"duplicates"`
	Rejected   int  `json:"rejected"`
	Gaps       int  `json:"gaps"`
	Reasoning  int  `json:"reasoning"`
	Tools      int  `json:"tools"`
	Recoveries int  `json:"recoveries"`
	Limited    bool `json:"limited"`
}
type LiveProcessSnapshot struct {
	ConversationRef
	SchemaVersion string                 `json:"schemaVersion"`
	LiveProgress  *LiveProgress          `json:"liveProgress,omitempty"`
	Revision      Int64                  `json:"revision"`
	Items         []LiveProcessItem      `json:"items"`
	Coverage      Coverage               `json:"coverage"`
	Diagnostics   LiveProcessDiagnostics `json:"diagnostics"`
}
