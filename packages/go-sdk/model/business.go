// Package model defines the unified public business contracts.
package model

import "context"

type Int64 = string
type RuntimeRef struct {
	RuntimeID string `json:"runtimeId"`
}
type AgentRef struct {
	RuntimeRef
	AgentID string `json:"agentId"`
}
type ConversationRef struct {
	RuntimeRef
	ConversationID string `json:"conversationId"`
}
type Capability struct {
	Supported  bool   `json:"supported"`
	ReasonCode string `json:"reasonCode,omitempty"`
}
type Projection struct {
	ControlReady    *bool  `json:"controlReady,omitempty"`
	ReadinessDomain string `json:"readinessDomain,omitempty"`
	Phase           string `json:"phase"`
	Coverage        string `json:"coverage"`
	Generation      string `json:"generation"`
	CommitID        string `json:"commitId,omitempty"`
	ViewVersion     string `json:"viewVersion"`
	StatusVersion   string `json:"statusVersion"`
	LastSyncedAt    Int64  `json:"lastSyncedAt,omitempty"`
}
type Snapshot[T any] struct {
	Data       T          `json:"data"`
	Projection Projection `json:"projection"`
}

// ListOptions is shared by collection queries. Zero Limit defaults to 50; maximum 100.
type ReadOptions struct {
	Consistency string `json:"consistency,omitempty"`
}
type ListOptions struct {
	Limit  int    `json:"limit,omitempty"`
	Cursor string `json:"cursor,omitempty"`
}
type Page[T any] struct {
	Projection *Projection `json:"projection,omitempty"`
	Items      []T         `json:"items"`
	NextCursor *string     `json:"nextCursor"`
}
type SubscriptionListener[T any] struct {
	OnSnapshot func(Snapshot[T])
	OnError    func(error)
}

// Subscription releases local observation only; it never cancels remote execution.
type Subscription interface{ Unsubscribe() }
type RuntimeCapabilities struct {
	AgentQuery         Capability `json:"agentQuery"`
	ConversationCreate Capability `json:"conversationCreate"`
}
type Runtime struct {
	RuntimeRef
	Name         string              `json:"name"`
	State        string              `json:"state"`
	Capabilities RuntimeCapabilities `json:"capabilities"`
}
type AgentCapabilities struct {
	Group       Capability `json:"group"`
	ModelConfig Capability `json:"modelConfig"`
	Cancel      Capability `json:"cancel"`
}
type Agent struct {
	Presentation *AgentPresentation `json:"presentation,omitempty"`
	AgentRef
	Name         string            `json:"name"`
	Enabled      bool              `json:"enabled"`
	Availability string            `json:"availability"`
	Category     string            `json:"category,omitempty"`
	ProbeStatus  string            `json:"probeStatus,omitempty"`
	Capabilities AgentCapabilities `json:"capabilities"`
	Revision     Int64             `json:"revision"`
}
type Model struct {
	IsDefault       *bool           `json:"isDefault,omitempty"`
	ProviderName    string          `json:"providerName,omitempty"`
	GroupName       string          `json:"groupName,omitempty"`
	SortOrder       *float64        `json:"sortOrder,omitempty"`
	Description     string          `json:"description,omitempty"`
	Features        map[string]bool `json:"features,omitempty"`
	Thinking        *ThinkingConfig `json:"thinking,omitempty"`
	InputModalities []string        `json:"inputModalities,omitempty"`
	ModelID         string          `json:"modelId"`
	Name            string          `json:"name"`
	Available       bool            `json:"available"`
	Revision        Int64           `json:"revision"`
}
type Actor struct {
	Kind      string `json:"kind"`
	UserID    string `json:"userId,omitempty"`
	RuntimeID string `json:"runtimeId,omitempty"`
	AgentID   string `json:"agentId,omitempty"`
}
type Sender struct {
	Actor       Actor  `json:"actor"`
	MemberID    string `json:"memberId,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
}
type ConversationSettings struct {
	ThinkingLevel    *string `json:"thinkingLevel,omitempty"`
	PermissionPreset *string `json:"permissionPreset,omitempty"`
	ModelID          *string `json:"modelId,omitempty"`
}
type EffectiveConfig struct {
	Desired      ConversationSettings  `json:"desired"`
	Applied      *ConversationSettings `json:"applied,omitempty"`
	Revision     Int64                 `json:"revision"`
	WriteVersion string                `json:"writeVersion,omitempty"`
	Application  string                `json:"application"`
}
type CreateMember struct {
	ModelID         string               `json:"modelId,omitempty"`
	Responsibility  *ResponsibilityPatch `json:"responsibility,omitempty"`
	ClientMemberKey string               `json:"clientMemberKey,omitempty"`
	AgentID         string               `json:"agentId"`
	DisplayName     string               `json:"displayName,omitempty"`
}
type CreateRequest struct {
	WorkspaceID string `json:"workspaceId,omitempty"`
	SubAgentID  string `json:"subAgentId,omitempty"`
	RuntimeRef
	Name               string                `json:"name"`
	Mode               string                `json:"mode"`
	AgentID            string                `json:"agentId,omitempty"`
	CoordinatorAgentID string                `json:"coordinatorAgentId,omitempty"`
	Members            []CreateMember        `json:"members,omitempty"`
	Config             *ConversationSettings `json:"config,omitempty"`
}
type ConversationCapabilities struct {
	Send      Capability `json:"send"`
	Configure Capability `json:"configure"`
	Members   Capability `json:"members"`
}
type Conversation struct {
	Presentation *ConversationPresentation   `json:"presentation,omitempty"`
	Header       *ConversationHeaderMetadata `json:"header,omitempty"`
	ConversationRef
	Name           string                   `json:"name"`
	Mode           string                   `json:"mode"`
	AgentID        string                   `json:"agentId,omitempty"`
	Revision       Int64                    `json:"revision"`
	ExecutionState string                   `json:"executionState"`
	Availability   string                   `json:"availability"`
	Archived       bool                     `json:"archived"`
	Pinned         bool                     `json:"pinned"`
	LastActivityAt Int64                    `json:"lastActivityAt"`
	Capabilities   ConversationCapabilities `json:"capabilities"`
}
type ConversationQuery struct {
	Pin       string `json:"pin,omitempty"`
	Order     string `json:"order,omitempty"`
	RuntimeID string `json:"runtimeId,omitempty"`
	Search    string `json:"search,omitempty"`
	Archive   string `json:"archive,omitempty"`
	AgentID   string `json:"agentId,omitempty"`
	Limit     int    `json:"limit,omitempty"`
	Cursor    string `json:"cursor,omitempty"`
}
type Member struct {
	Configuration *MemberConfiguration `json:"configuration,omitempty"`
	Capabilities  *MemberCapabilities  `json:"capabilities,omitempty"`
	MemberID      string               `json:"memberId"`
	Actor         Actor                `json:"actor"`
	DisplayName   string               `json:"displayName"`
	Role          string               `json:"role"`
	Status        string               `json:"status"`
	ModelID       string               `json:"modelId,omitempty"`
	Revision      Int64                `json:"revision"`
	WriteVersion  string               `json:"writeVersion,omitempty"`
}
type Block struct {
	Kind          string `json:"kind"`
	Text          string `json:"text,omitempty"`
	AttachmentID  string `json:"attachmentId,omitempty"`
	Name          string `json:"name,omitempty"`
	Mime          string `json:"mime,omitempty"`
	ToolCallID    string `json:"toolCallId,omitempty"`
	Status        string `json:"status,omitempty"`
	Summary       string `json:"summary,omitempty"`
	InteractionID string `json:"interactionId,omitempty"`
	TypeName      string `json:"typeName,omitempty"`
}
type Message struct {
	Timing *ExecutionTiming `json:"timing,omitempty"`
	ConversationRef
	MessageID       string  `json:"messageId"`
	ClientMessageID string  `json:"clientMessageId,omitempty"`
	TurnID          string  `json:"turnId,omitempty"`
	Sender          Sender  `json:"sender"`
	Blocks          []Block `json:"blocks"`
	State           string  `json:"state"`
	Position        Int64   `json:"position"`
	CreatedAt       Int64   `json:"createdAt"`
	Revision        Int64   `json:"revision"`
}
type ExecutionActivity struct {
	Scope           string `json:"scope,omitempty"`
	MessageID       string `json:"messageId,omitempty"`
	MemberID        string `json:"memberId,omitempty"`
	CanonicalItemID string `json:"canonicalItemId,omitempty"`
	ToolCallID      string `json:"toolCallId,omitempty"`
	ConversationRef
	ActivityID string `json:"activityId"`
	TurnID     string `json:"turnId"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Text       string `json:"text"`
	Result     string `json:"result,omitempty"`
	State      string `json:"state"`
	Sequence   Int64  `json:"sequence"`
	Revision   Int64  `json:"revision"`
	FrameCount int    `json:"frameCount"`
}
type MessageQuery struct {
	ConversationRef
	Cursor string `json:"cursor,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}
type Item struct {
	ItemID    string  `json:"itemId"`
	TurnID    string  `json:"turnId"`
	MessageID string  `json:"messageId"`
	Blocks    []Block `json:"blocks"`
	State     string  `json:"state"`
	Outcome   string  `json:"outcome,omitempty"`
	Position  Int64   `json:"position"`
	Revision  Int64   `json:"revision"`
}
type MessageDetail struct {
	Message        Message `json:"message"`
	Items          []Item  `json:"items"`
	Complete       bool    `json:"complete"`
	NextItemCursor *string `json:"nextItemCursor"`
}
type SendRequest struct {
	ClientCommandID string          `json:"clientCommandId,omitempty"`
	Mentions        []MemberMention `json:"mentions,omitempty"`
	InputParts      []InputPart     `json:"inputParts,omitempty"`
	ConversationRef
	Text           string   `json:"text"`
	TargetMemberID string   `json:"targetMemberId,omitempty"`
	AttachmentIDs  []string `json:"attachmentIds,omitempty"`
}
type MessageAccepted struct {
	ConversationRef
	ClientMessageID string `json:"clientMessageId"`
	MessageID       string `json:"messageId"`
	TurnID          string `json:"turnId"`
}
type Turn struct {
	ConversationRef
	TurnID     string   `json:"turnId"`
	MessageIDs []string `json:"messageIds"`
	State      string   `json:"state"`
	ErrorCode  string   `json:"errorCode,omitempty"`
	Revision   Int64    `json:"revision"`
}
type StreamChunk struct {
	Kind      string   `json:"kind"`
	Message   *Message `json:"message,omitempty"`
	Turn      *Turn    `json:"turn,omitempty"`
	MessageID string   `json:"messageId,omitempty"`
	TurnID    string   `json:"turnId,omitempty"`
	ItemID    string   `json:"itemId,omitempty"`
	Sequence  Int64    `json:"sequence,omitempty"`
	Delta     string   `json:"delta,omitempty"`
	Content   string   `json:"content,omitempty"`
}
type MessageCompletion struct {
	Accepted MessageAccepted `json:"accepted"`
	Turn     Turn            `json:"turn"`
}

// Next returns io.EOF after a terminal Turn; Close stops local waiting, Cancel requests remote cancellation.
type MessageStream interface {
	Accepted(context.Context) (MessageAccepted, error)
	Next(context.Context) (StreamChunk, error)
	Result(context.Context) (Turn, error)
	Cancel(context.Context) (StateResult, error)
	Close()
}
type StateResult struct {
	State string `json:"state"`
}
type MemberResult struct {
	ConversationRef
	MemberID string `json:"memberId"`
}
type MemberQuery struct {
	ConversationRef
	IncludeRemoved bool `json:"includeRemoved,omitempty"`
}
type MemberRequest struct {
	Responsibility *ResponsibilityPatch `json:"responsibility,omitempty"`
	ConversationRef
	MemberID        string  `json:"memberId,omitempty"`
	AgentID         string  `json:"agentId,omitempty"`
	DisplayName     *string `json:"displayName,omitempty"`
	ModelID         *string `json:"modelId,omitempty"`
	ExpectedVersion string  `json:"expectedVersion,omitempty"`
}
type ConfigRequest struct {
	ConversationRef
	Config          ConversationSettings `json:"config"`
	ExpectedVersion string               `json:"expectedVersion"`
}
type ConfigOptionRequest struct {
	ConversationRef
	OptionID string `json:"optionId"`
	Value    string `json:"value"`
}
type RenameRequest struct {
	ConversationRef
	Name string `json:"name"`
}
type TurnRef struct {
	ConversationRef
	TurnID string `json:"turnId"`
}
type MessageDetailQuery struct {
	ConversationRef
	MessageID  string `json:"messageId"`
	ItemCursor string `json:"itemCursor,omitempty"`
	Limit      int    `json:"limit,omitempty"`
}
type Interaction struct {
	UnavailableReason string `json:"unavailableReason,omitempty"`
	ConversationRef
	InteractionID       string              `json:"interactionId"`
	TurnID              string              `json:"turnId"`
	Kind                string              `json:"kind"`
	State               string              `json:"state"`
	Outcome             string              `json:"outcome,omitempty"`
	DeliveryState       string              `json:"deliveryState"`
	Title               string              `json:"title"`
	Revision            string              `json:"revision"`
	WriteVersion        string              `json:"writeVersion,omitempty"`
	Options             []InteractionOption `json:"options,omitempty"`
	Questions           []Question          `json:"questions,omitempty"`
	AllowSkip           bool                `json:"allowSkip,omitempty"`
	AgentID             string              `json:"agentId,omitempty"`
	OwnerConversationID string              `json:"ownerConversationId,omitempty"`
	ExpiresAt           string              `json:"expiresAt,omitempty"`
}
type InteractionOption struct {
	OptionID string `json:"optionId"`
	Label    string `json:"label"`
	Kind     string `json:"kind,omitempty"`
}
type Question struct {
	MaxSelections          *int                `json:"maxSelections,omitempty"`
	AllowTextWithSelection *bool               `json:"allowTextWithSelection,omitempty"`
	QuestionID             string              `json:"questionId"`
	Title                  string              `json:"title"`
	Options                []InteractionOption `json:"options"`
	AllowText              bool                `json:"allowText"`
	AllowMultiple          bool                `json:"allowMultiple"`
	Required               bool                `json:"required"`
}
type InteractionQuery struct {
	ConversationRef
	State string `json:"state,omitempty"`
}
type PermissionRequest struct {
	ConversationRef
	InteractionID   string `json:"interactionId"`
	OptionID        string `json:"optionId"`
	ExpectedVersion string `json:"expectedVersion"`
}
type QuestionAnswer struct {
	QuestionID string   `json:"questionId"`
	OptionIDs  []string `json:"optionIds"`
	Text       string   `json:"text,omitempty"`
}
type QuestionRequest struct {
	ConversationRef
	InteractionID   string `json:"interactionId"`
	ExpectedVersion string `json:"expectedVersion"`
	Answer          struct {
		Answers []QuestionAnswer `json:"answers,omitempty"`
		Skip    bool             `json:"skip,omitempty"`
	} `json:"answer"`
}
type InteractionResponse struct {
	InteractionID    string `json:"interactionId"`
	State            string `json:"state"`
	Status           string `json:"status,omitempty"`
	Outcome          string `json:"outcome,omitempty"`
	SelectedOptionID string `json:"selectedOptionId,omitempty"`
	ResolvedAt       string `json:"resolvedAt,omitempty"`
	IsAuto           bool   `json:"isAuto,omitempty"`
}

type StagedAttachment struct {
	AttachmentID string `json:"attachmentId"`
	Name         string `json:"name"`
	Mime         string `json:"mime"`
	Size         string `json:"size"`
	ExpiresAt    string `json:"expiresAt,omitempty"`
}
type AttachmentRef struct {
	ConversationRef
	AttachmentID string `json:"attachmentId"`
}
type AttachmentAccessRequest struct {
	AttachmentRef
	Purpose string `json:"purpose"`
}
type AttachmentAccess struct {
	URL       string `json:"url"`
	ExpiresAt string `json:"expiresAt"`
}

type StageAttachmentRequest struct {
	ConversationRef
	Data []byte `json:"-"`
	Name string `json:"name"`
	Mime string `json:"mime"`
}
