package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"strings"
	"unicode/utf16"
)

func (a *AgentManager) GetExpertDirectory(ctx context.Context, r m.ExpertQuery) (m.Snapshot[m.ExpertDirectory], error) {
	if r.RuntimeID == "" || r.PrimaryAgentID == "" {
		return m.Snapshot[m.ExpertDirectory]{}, invalid()
	}
	return remoteSnapshot[m.ExpertDirectory](ctx, a.service, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "expertDirectory", map[string]any{"primaryAgentId": r.PrimaryAgentID})
}
func (a *ConversationManager) readConversationFromServer(ctx context.Context, r m.ConversationRef) (m.Snapshot[m.Conversation], error) {
	if !validRef(r) {
		return m.Snapshot[m.Conversation]{}, invalid()
	}
	return remoteSnapshot[m.Conversation](ctx, a.service, r, "conversationSummary", nil)
}
func (a *ConversationManager) GetMessageFiles(ctx context.Context, r m.MessageFilesQuery) (m.Snapshot[m.MessageFilesResult], error) {
	if !validRef(r.ConversationRef) || len(r.Messages) == 0 || len(r.Messages) > 20 {
		return m.Snapshot[m.MessageFilesResult]{}, invalid()
	}
	seen := map[string]bool{}
	for _, v := range r.Messages {
		if strings.TrimSpace(v.MessageID) == "" || jsLength(v.MessageID) > 256 || jsLength(v.Cursor) > 128 || seen[v.MessageID] {
			return m.Snapshot[m.MessageFilesResult]{}, invalid()
		}
		seen[v.MessageID] = true
	}
	raw, e := remoteSnapshot[map[string]any](ctx, a.service, r.ConversationRef, "messageFiles", map[string]any{"schemaVersion": 1, "conversationId": r.ConversationID, "messages": r.Messages})
	if e != nil {
		return m.Snapshot[m.MessageFilesResult]{}, e
	}
	v, e := business.MessageFiles(raw.Data, r)
	return m.Snapshot[m.MessageFilesResult]{Data: v, Projection: raw.Projection}, e
}
func (a *ConversationManager) PrepareConversationAttachmentTarget(ctx context.Context, r m.ConversationRef) (m.ConversationAttachmentTarget, error) {
	if !validRef(r) {
		return m.ConversationAttachmentTarget{}, invalid()
	}
	v, e := a.service.RemoteRead(ctx, r, "imGroup.prepare", map[string]any{"schemaVersion": 1, "conversationId": r.ConversationID})
	if e != nil {
		return m.ConversationAttachmentTarget{}, e
	}
	out, e := business.AttachmentTarget(v, r)
	return out, business.AttachmentOutcome(e, true)
}
func imGroupValid(r business.IMGroupFileRequest) bool {
	if !validRef(r.ConversationRef) || r.StorageEnvironment != "" && r.StorageEnvironment != "online" && r.StorageEnvironment != "pre" {
		return false
	}
	for _, s := range []string{r.OperationID, r.RegionID, r.DriveID, r.FileID} {
		if strings.TrimSpace(s) != s || s == "" || jsLength(s) > 256 {
			return false
		}
	}
	_, e := uuid.Parse(r.OperationID)
	return len(r.OperationID) == 36 && e == nil
}

// AttachCloudFile imports a cloud file as an attachment. Reuse the original UUID and file after an unknown result.
func (a *AttachmentManager) AttachCloudFile(ctx context.Context, r m.AttachCloudFileRequest) (m.Attachment, error) {
	wire := business.IMGroupFileRequest{ConversationRef: r.ConversationRef, OperationID: r.ClientCommandID,
		RegionID: r.File.RegionID, DriveID: r.File.DriveID, FileID: r.File.FileID, StorageEnvironment: r.File.StorageEnvironment}
	result, err := a.imGroupFile(ctx, wire, "attach")
	if err != nil {
		return m.Attachment{}, err
	}
	if result.State != "ready" {
		return m.Attachment{}, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	return m.Attachment{AttachmentID: result.AttachmentID, Name: result.Name, Mime: result.Mime, Size: result.Size, Kind: result.Kind}, nil
}
func (a *AttachmentManager) imGroupFile(ctx context.Context, r business.IMGroupFileRequest, action string) (business.IMGroupAttachmentResult, error) {
	if !imGroupValid(r) {
		return business.IMGroupAttachmentResult{}, invalid()
	}
	p := map[string]any{"schemaVersion": 1, "conversationId": r.ConversationID, "operationId": r.OperationID, "regionId": r.RegionID, "driveId": r.DriveID, "fileId": r.FileID}
	if r.StorageEnvironment != "" {
		p["storageEnvironment"] = r.StorageEnvironment
	}
	raw, e := a.service.RemoteRead(ctx, r.ConversationRef, "imGroup."+action, p)
	if e != nil {
		return business.IMGroupAttachmentResult{}, e
	}
	v, e := business.IMGroupResult(raw, r)
	return v, business.AttachmentOutcome(e, action != "query")
}

type historyPort interface {
	ResolveConversationRead(context.Context, m.ConversationReadQuery) (m.ConversationReadBinding, error)
	ListConversationHistory(context.Context, m.ConversationHistoryQuery) (m.Snapshot[m.ConversationHistory], error)
}

func (a *ConversationManager) ResolveConversationRead(ctx context.Context, r m.ConversationReadQuery) (m.ConversationReadBinding, error) {
	if r.ConversationID == "" || jsLength(r.ConversationID) > 256 {
		return m.ConversationReadBinding{}, invalid()
	}
	s, ok := a.service.(historyPort)
	if !ok {
		return m.ConversationReadBinding{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return s.ResolveConversationRead(ctx, r)
}
func (a *ConversationManager) readListConversationHistory(ctx context.Context, r m.ConversationHistoryQuery) (m.Snapshot[m.ConversationHistory], error) {
	if r.ConversationID == "" || r.Limit < 0 || r.Limit > 100 {
		return m.Snapshot[m.ConversationHistory]{}, invalid()
	}
	s, ok := a.service.(historyPort)
	if !ok {
		return m.Snapshot[m.ConversationHistory]{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return s.ListConversationHistory(ctx, r)
}
func (a *ConversationManager) SubscribeConversationHistory(ctx context.Context, r m.ConversationHistoryQuery, o m.SubscriptionListener[m.ConversationHistory]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.ConversationHistory], error) {
		return a.readListConversationHistory(c, r)
	}, o)
}

type liveProcessPort interface {
	SubscribeLiveProcess(context.Context, m.ConversationRef, m.SubscriptionListener[m.LiveProcessSnapshot]) (m.Subscription, error)
}

func (a *ConversationManager) SubscribeLiveProcess(ctx context.Context, r m.ConversationRef, o m.SubscriptionListener[m.LiveProcessSnapshot]) (m.Subscription, error) {
	if !validRef(r) || o.OnSnapshot == nil || o.OnError == nil {
		return nil, invalid()
	}
	s, ok := a.service.(liveProcessPort)
	if !ok {
		return nil, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return s.SubscribeLiveProcess(ctx, r, o)
}

type questionReceiptPort interface {
	QuestionResponseReceipt(context.Context, m.QuestionResponseRef) (m.Snapshot[m.CommandReceipt], error)
}

func (a *ConversationManager) GetQuestionResponseReceipt(ctx context.Context, r m.QuestionResponseRef) (m.Snapshot[m.CommandReceipt], error) {
	if !validRef(r.ConversationRef) || r.InteractionID == "" || r.OwnerConversationID == "" || r.TurnID == "" || r.ExpectedVersion == "" || !commandIDPattern.MatchString(r.ClientCommandID) {
		return m.Snapshot[m.CommandReceipt]{}, invalid()
	}
	s, ok := a.service.(questionReceiptPort)
	if !ok {
		return m.Snapshot[m.CommandReceipt]{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	return s.QuestionResponseReceipt(ctx, r)
}

func jsLength(s string) int { return len(utf16.Encode([]rune(s))) }
