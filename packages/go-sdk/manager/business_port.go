package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
)

// servicePort keeps Manager validation independent of transport and disk implementation.
// This is internal wiring, never an application-provided public adapter.
type servicePort interface {
	CancelExecution(context.Context, m.CancelExecutionRequest) (m.StateResult, error)
	RefreshInteractions(context.Context, m.ConversationRef) (m.RecoveredInteractions, error)
	Mutate(context.Context, m.ConversationRef, string, any, string, any) (any, error)
	CommandReceipt(context.Context, m.CommandReceiptRef) (m.CommandReceipt, error)
	RemoteRead(context.Context, m.ConversationRef, string, map[string]any) (any, error)
	StageDraftAttachment(context.Context, m.StageDraftAttachmentRequest) (m.StagedAttachment, error)
	AccountViews(ctx context.Context) ([]business.View, error)
	Agents(ctx context.Context, runtime string) (m.Snapshot[[]m.Agent], error)
	AttachmentAccess(ctx context.Context, r m.AttachmentAccessRequest) (m.AttachmentAccess, error)
	AttachmentsAccepted(r m.SendRequest)
	Call(ctx context.Context, ref m.ConversationRef, method string, p any) (any, error)
	Changed() <-chan struct{}
	Check() error
	CloudResource(ctx context.Context, kind, region, action, version string, req any) (map[string]any, error)
	DiscardAttachment(ctx context.Context, r m.AttachmentRef) (m.StateResult, error)
	ListInteractions(ctx context.Context, r m.InteractionQuery) (m.Snapshot[[]m.Interaction], error)
	Models(ctx context.Context, ref m.AgentRef) (m.Snapshot[[]m.Model], error)
	PrepareAttachments(ctx context.Context, r m.SendRequest) (map[string]any, error)
	RespondInteraction(ctx context.Context, r m.ConversationRef, id, version, kind, option string, answer *m.QuestionRequest) (m.InteractionResponse, error)
	Runtimes(ctx context.Context) (m.Snapshot[[]m.Runtime], error)
	StageAttachment(ctx context.Context, r m.StageAttachmentRequest) (m.StagedAttachment, error)
	View(ctx context.Context, runtime string) (business.View, error)
}
