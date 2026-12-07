package model

// These DTOs share the JS business wire schema; IDs remain opaque strings.
type AgentPresentation struct {
	ProductID     string `json:"productId,omitempty"`
	InstanceLabel string `json:"instanceLabel,omitempty"`
	Description   string `json:"description,omitempty"`
	IconURL       string `json:"iconUrl,omitempty"`
	SubAgentID    string `json:"subAgentId,omitempty"`
	Source        string `json:"source"`
}
type ConversationPresentation struct {
	ProductID        string `json:"productId,omitempty"`
	EnvironmentID    string `json:"environmentId,omitempty"`
	EnvironmentName  string `json:"environmentName,omitempty"`
	Kind             string `json:"kind"`
	VisibleInSidebar bool   `json:"visibleInSidebar"`
	PinOrder         string `json:"pinOrder,omitempty"`
	PinnedAt         string `json:"pinnedAt,omitempty"`
}
type Coverage struct {
	State      string `json:"state"`
	ReasonCode string `json:"reasonCode,omitempty"`
}
type ExecutionTiming struct {
	StartedAt  string `json:"startedAt,omitempty"`
	FinishedAt string `json:"finishedAt,omitempty"`
	DurationMS string `json:"durationMs,omitempty"`
}
type ResponsibilityPatch struct {
	Mode string `json:"mode"`
	Text string `json:"text,omitempty"`
}
type MemberConfiguration struct {
	Responsibility struct {
		Source string `json:"source"`
		Text   string `json:"text,omitempty"`
	} `json:"responsibility"`
	Desired     MemberSettings  `json:"desired"`
	Applied     *MemberSettings `json:"applied,omitempty"`
	Application string          `json:"application"`
}
type MemberSettings struct {
	ModelID        string               `json:"modelId,omitempty"`
	Responsibility *ResponsibilityPatch `json:"responsibility,omitempty"`
}
type MemberCapabilities struct {
	EditName           Capability `json:"editName"`
	EditModel          Capability `json:"editModel"`
	EditResponsibility Capability `json:"editResponsibility"`
	Remove             Capability `json:"remove"`
}
type WorkspaceDisplay struct {
	DisplayPath string `json:"displayPath"`
	CopyPath    string `json:"copyPath,omitempty"`
	Platform    string `json:"platform"`
}
type ConversationHeaderMetadata struct {
	Workspace *WorkspaceDisplay `json:"workspace,omitempty"`
	Actions   HeaderActions     `json:"actions"`
}
type HeaderActions struct {
	Pin           Capability `json:"pin"`
	Rename        Capability `json:"rename"`
	Archive       Capability `json:"archive"`
	CopyWorkspace Capability `json:"copyWorkspace"`
}
type MemberCandidate struct {
	AgentRef
	Add                Capability `json:"add"`
	MultipleIdentities Capability `json:"multipleIdentities"`
	Configurable       struct {
		DisplayName    Capability `json:"displayName"`
		Model          Capability `json:"model"`
		Responsibility Capability `json:"responsibility"`
	} `json:"configurable"`
}
type MemberSnapshot struct {
	Members    []Member `json:"members"`
	Complete   bool     `json:"complete"`
	KnownTotal *int     `json:"knownTotal,omitempty"`
}
type MemberSnapshotQuery struct {
	ConversationRef
	Consistency string `json:"consistency,omitempty"`
}
type PinnedRequest struct {
	ConversationRef
	Pinned bool `json:"pinned"`
}
type MutationOptions struct {
	MutationID string `json:"mutationId"`
}

type CommandReceiptRef struct {
	RuntimeRef
	ClientCommandID string `json:"clientCommandId"`
	ConversationID  string `json:"conversationId,omitempty"`
}
type CommandReceipt struct {
	CommandReceiptRef
	State         string `json:"state"`
	Result        any    `json:"result,omitempty"`
	ErrorCode     string `json:"errorCode,omitempty"`
	FailureEffect string `json:"failureEffect,omitempty"`
	TraceID       string `json:"traceId,omitempty"`
}
type CreatedConversation struct {
	ConversationRef
	CoordinatorMemberID string          `json:"coordinatorMemberId,omitempty"`
	MemberMappings      []MemberMapping `json:"memberMappings,omitempty"`
	MappingState        string          `json:"mappingState,omitempty"`
}
type MemberMapping struct {
	ClientMemberKey string `json:"clientMemberKey"`
	MemberID        string `json:"memberId"`
}
type InputPart struct {
	Kind         string `json:"kind"`
	Text         string `json:"text,omitempty"`
	MemberID     string `json:"memberId,omitempty"`
	AttachmentID string `json:"attachmentId,omitempty"`
}
type MemberMention struct {
	MemberID string `json:"memberId"`
}
type SidebarFilter struct {
	RuntimeID  string `json:"runtimeId,omitempty"`
	TitleQuery string `json:"titleQuery,omitempty"`
	Archive    string `json:"archive,omitempty"`
	Pin        string `json:"pin,omitempty"`
	Category   string `json:"category,omitempty"`
}
type ConversationGroupQuery struct {
	SidebarFilter
	Dimension           string   `json:"dimension"`
	GroupSearch         string   `json:"groupSearch,omitempty"`
	SpecialLabelMatches []string `json:"specialLabelMatches,omitempty"`
	Limit               int      `json:"limit,omitempty"`
	Cursor              string   `json:"cursor,omitempty"`
}
type SidebarGroupRef struct {
	Dimension string `json:"dimension"`
	GroupKey  string `json:"groupKey"`
}
type SidebarRowsQuery struct {
	Order string `json:"order,omitempty"`
	SidebarFilter
	Group  *SidebarGroupRef `json:"group,omitempty"`
	Limit  int              `json:"limit,omitempty"`
	Cursor string           `json:"cursor,omitempty"`
}
type SidebarGroup struct {
	EnvironmentID   string `json:"environmentId,omitempty"`
	EnvironmentType string `json:"environmentType,omitempty"`
	GroupKey        string `json:"groupKey"`
	Kind            string `json:"kind"`
	DisplayName     string `json:"displayName,omitempty"`
	Count           *int   `json:"count"`
	CountAccuracy   string `json:"countAccuracy"`
	LastActivityAt  string `json:"lastActivityAt"`
	ProductID       string `json:"productId,omitempty"`
	RuntimeID       string `json:"runtimeId,omitempty"`
}
type ActiveExecution struct {
	ConversationRef
	ExecutionID         string     `json:"executionId"`
	OwnerConversationID string     `json:"ownerConversationId"`
	TurnID              string     `json:"turnId"`
	MemberID            string     `json:"memberId,omitempty"`
	Role                string     `json:"role"`
	State               string     `json:"state"`
	Cancel              Capability `json:"cancel"`
	Revision            string     `json:"revision"`
}
type ActiveExecutionSnapshot struct {
	Executions []ActiveExecution `json:"executions"`
	Complete   bool              `json:"complete"`
}
type CancelExecutionRequest struct {
	ConversationRef
	ExecutionID     string `json:"executionId"`
	ExpectedVersion string `json:"expectedVersion"`
}
type SteerRequest struct {
	TurnRef
	Text            string `json:"text"`
	ClientCommandID string `json:"clientCommandId"`
}
type SteerResult struct {
	State     string `json:"state"`
	TurnID    string `json:"turnId"`
	MessageID string `json:"messageId"`
}
type ComposerQuery struct {
	ConversationRef
	MemberID string `json:"memberId,omitempty"`
}
type ComposerCapabilities struct {
	ConversationRef
	AgentID       string                `json:"agentId,omitempty"`
	MemberID      string                `json:"memberId,omitempty"`
	Capabilities  map[string]Capability `json:"capabilities"`
	ConfigOptions []ComposerOption      `json:"configOptions"`
	Attachments   struct {
		MaxFileBytes string   `json:"maxFileBytes"`
		MaxCount     *int     `json:"maxCount,omitempty"`
		MimeTypes    []string `json:"mimeTypes,omitempty"`
		Coverage     Coverage `json:"coverage"`
	} `json:"attachments"`
	Revision string `json:"revision"`
}
type Choice struct {
	Value string `json:"value"`
	Label string `json:"label"`
}
type ComposerOption struct {
	OptionID string   `json:"optionId"`
	Name     string   `json:"name"`
	Type     string   `json:"type"`
	Value    string   `json:"value,omitempty"`
	Options  []Choice `json:"options,omitempty"`
}
type ThinkingConfig struct {
	Supported    bool     `json:"supported"`
	Required     *bool    `json:"required,omitempty"`
	DefaultValue string   `json:"defaultValue,omitempty"`
	Options      []Choice `json:"options"`
}
type AgentModelCatalog struct {
	Models         []Model `json:"models"`
	DefaultModelID string  `json:"defaultModelId,omitempty"`
}
type ModelCatalogQuery struct {
	AgentRef
	Consistency string `json:"consistency,omitempty"`
}
type ExpertQuery struct {
	RuntimeRef
	PrimaryAgentID string `json:"primaryAgentId"`
}
type Expert struct {
	AgentRef
	ExpertID       string `json:"expertId"`
	Name           string `json:"name"`
	Description    string `json:"description,omitempty"`
	PrimaryAgentID string `json:"primaryAgentId"`
	Status         string `json:"status"`
	Capabilities   struct {
		PrivateChat Capability `json:"privateChat"`
		GroupMember Capability `json:"groupMember"`
	} `json:"capabilities"`
}
type HostCapabilities struct {
	RuntimeRef
	WorkspaceQuery  Capability `json:"workspaceQuery"`
	WorkspaceCreate Capability `json:"workspaceCreate"`
	WorkspaceSearch Capability `json:"workspaceSearch"`
	Voice           Capability `json:"voice"`
	Plugins         Capability `json:"plugins"`
	Clipboard       Capability `json:"clipboard"`
}
type Workspace struct {
	WorkspaceID   string `json:"workspaceId"`
	Name          string `json:"name"`
	DisplayPath   string `json:"displayPath"`
	EnvironmentID string `json:"environmentId,omitempty"`
}
type WorkspaceQuery struct {
	RuntimeRef
	ParentWorkspaceID string `json:"parentWorkspaceId,omitempty"`
}
type CreateWorkspaceRequest struct {
	RuntimeRef
	Name string `json:"name"`
}
type WorkspacePage struct {
	Current           Workspace   `json:"current"`
	ParentWorkspaceID string      `json:"parentWorkspaceId,omitempty"`
	Entries           []Workspace `json:"entries"`
	Truncated         bool        `json:"truncated"`
}
type DraftRef struct {
	RuntimeRef
	DraftID string `json:"draftId"`
}
type StageDraftAttachmentRequest struct {
	DraftRef
	Data     []byte `json:"-"`
	Name     string `json:"name"`
	Mime     string `json:"mime,omitempty"`
	UploadID string `json:"uploadId"`
}
type DraftAttachmentRequest struct {
	DraftRef
	ConversationID string   `json:"conversationId,omitempty"`
	AttachmentIDs  []string `json:"attachmentIds"`
}
type DraftPreviewRequest struct {
	DraftRef
	AttachmentID string `json:"attachmentId"`
}
type CommittedAttachment struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name,omitempty"`
	Mime         string `json:"mime,omitempty"`
	Size         string `json:"size,omitempty"`
	Kind         string `json:"kind"`
}
type DraftAttachment struct {
	DraftRef
	CommittedAttachment
	CreatedAt string `json:"createdAt"`
}
type DraftSnapshot struct {
	DraftRef
	Items        []DraftAttachment `json:"items"`
	RemoteUpload Capability        `json:"remoteUpload"`
}
type AttachmentPreview struct {
	AttachmentID      string `json:"attachmentId"`
	Kind              string `json:"kind"`
	Mime              string `json:"mime,omitempty"`
	Title             string `json:"title,omitempty"`
	Text              string `json:"text,omitempty"`
	DataURL           string `json:"dataUrl,omitempty"`
	UnavailableReason string `json:"unavailableReason,omitempty"`
}
type ProcessPayload struct {
	textPresent   bool
	Kind          string  `json:"kind"`
	Text          string  `json:"text,omitempty"`
	Name          string  `json:"name,omitempty"`
	Input         any     `json:"input,omitempty"`
	Output        any     `json:"output,omitempty"`
	Error         any     `json:"error,omitempty"`
	Truncated     bool    `json:"truncated,omitempty"`
	Blocks        []Block `json:"blocks,omitempty"`
	InteractionID string  `json:"interactionId,omitempty"`
}
type PresentationItem struct {
	ItemID     string           `json:"itemId"`
	MessageID  string           `json:"messageId"`
	TurnID     string           `json:"turnId"`
	MemberID   string           `json:"memberId,omitempty"`
	ToolCallID string           `json:"toolCallId,omitempty"`
	Order      string           `json:"order"`
	Revision   string           `json:"revision"`
	State      string           `json:"state"`
	Kind       string           `json:"kind"`
	Payload    ProcessPayload   `json:"payload"`
	Timing     *ExecutionTiming `json:"timing,omitempty"`
}
type MessagePresentation struct {
	SchemaVersion    string              `json:"schemaVersion"`
	Message          Message             `json:"message"`
	SnapshotRevision string              `json:"snapshotRevision"`
	Answer           PresentationAnswer  `json:"answer"`
	Process          PresentationProcess `json:"process"`
	Timing           *ExecutionTiming    `json:"timing,omitempty"`
}
type PresentationAnswer struct {
	State    string   `json:"state"`
	ItemIDs  []string `json:"itemIds"`
	Blocks   []Block  `json:"blocks"`
	Coverage Coverage `json:"coverage"`
}
type PresentationProcess struct {
	Items      []PresentationItem `json:"items"`
	NextCursor *string            `json:"nextCursor"`
	Coverage   Coverage           `json:"coverage"`
}
type PresentationQuery struct {
	ConversationRef
	MessageID   string `json:"messageId"`
	Cursor      string `json:"cursor,omitempty"`
	Limit       int    `json:"limit,omitempty"`
	Consistency string `json:"consistency,omitempty"`
}
type RecoveredInteractions struct {
	ConversationRef
	Recovered int `json:"recovered"`
}
