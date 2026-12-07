package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
)

type AttachmentManager struct{ service servicePort }

func NewAttachmentManager(s *business.Service) *AttachmentManager {
	return &AttachmentManager{service: s}
}

func (a *AttachmentManager) StageAttachment(ctx context.Context, r m.StageAttachmentRequest) (m.StagedAttachment, error) {
	if !validRef(r.ConversationRef) {
		return m.StagedAttachment{}, invalid()
	}
	return a.service.StageAttachment(ctx, r)
}
func (a *AttachmentManager) DiscardAttachment(ctx context.Context, r m.AttachmentRef) (m.StateResult, error) {
	if !validRef(r.ConversationRef) || r.AttachmentID == "" {
		return m.StateResult{}, invalid()
	}
	return a.service.DiscardAttachment(ctx, r)
}
func (a *AttachmentManager) GetAttachmentAccess(ctx context.Context, r m.AttachmentAccessRequest) (m.AttachmentAccess, error) {
	if !validRef(r.ConversationRef) || r.AttachmentID == "" {
		return m.AttachmentAccess{}, invalid()
	}
	return a.service.AttachmentAccess(ctx, r)
}
