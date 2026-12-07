package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
	"unicode"
)

func validDraft(r m.DraftRef) bool {
	return r.RuntimeID != "" && strings.TrimSpace(r.DraftID) != "" && len(r.DraftID) <= 512
}
func validIDs(ids []string) bool {
	if len(ids) == 0 || len(ids) > 2048 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if strings.TrimSpace(id) == "" || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}
func (a *AttachmentManager) StageDraftAttachment(ctx context.Context, r m.StageDraftAttachmentRequest) (m.StagedAttachment, error) {
	if !validDraft(r.DraftRef) || strings.TrimSpace(r.UploadID) == "" || len(r.UploadID) > 128 || len(r.Data) == 0 || len(r.Data) > 10485760 || strings.TrimSpace(r.Name) == "" || strings.ContainsAny(r.Name, "/\\") || strings.IndexFunc(r.Name, unicode.IsControl) >= 0 {
		return m.StagedAttachment{}, invalid()
	}
	return a.service.StageDraftAttachment(ctx, r)
}
func committed(value any) (m.CommittedAttachment, error) {
	v, e := business.Remarshal[map[string]any](value)
	if e != nil {
		return m.CommittedAttachment{}, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	out := m.CommittedAttachment{AttachmentID: stringField(v, "id"), Kind: stringField(v, "kind"), Name: stringField(v, "name"), Mime: stringField(v, "mime")}
	if size := v["size"]; size != nil {
		switch n := size.(type) {
		case string:
			out.Size = n
		default:
			out.Size = opaqueJSON(n)
		}
		if !decimal(out.Size) {
			return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
		}
	}
	if out.AttachmentID == "" || out.Kind == "" {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	return out, nil
}
func stringField(p map[string]any, k string) string { s, _ := p[k].(string); return s }
func (a *AttachmentManager) readListDraftAttachments(ctx context.Context, r m.DraftRef) (m.Snapshot[m.DraftSnapshot], error) {
	var out m.Snapshot[m.DraftSnapshot]
	if !validDraft(r) {
		return out, invalid()
	}
	s, e := remoteSnapshot[map[string]any](ctx, a.service, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "draft.list", map[string]any{"draftId": r.DraftID})
	if e != nil {
		return out, e
	}
	v := s.Data
	items, ok := v["items"].([]any)
	if !ok || len(items) > 2048 || v["draftId"] != r.DraftID {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	out.Projection = s.Projection
	out.Data = m.DraftSnapshot{DraftRef: r, Items: []m.DraftAttachment{}, RemoteUpload: m.Capability{ReasonCode: "REMOTE_UPLOAD_NOT_CONFIGURED"}}
	if v["remoteUploadSupported"] == true {
		out.Data.RemoteUpload = m.Capability{Supported: true}
	}
	for _, raw := range items {
		p, _ := business.Remarshal[map[string]any](raw)
		if p["draftId"] != r.DraftID {
			return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
		}
		a, e := committed(p["attachment"])
		if e != nil {
			return out, e
		}
		time := p["createdAt"]
		created := opaqueJSON(time)
		if str, ok := time.(string); ok {
			created = str
		}
		if a.Name == "" || !decimal(a.Size) || !decimal(created) {
			return out, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
		}
		if a.Mime == "" {
			a.Mime = "application/octet-stream"
		}
		out.Data.Items = append(out.Data.Items, m.DraftAttachment{DraftRef: r, CommittedAttachment: a, CreatedAt: created})
	}
	return out, nil
}
func (a *AttachmentManager) CommitDraftAttachments(ctx context.Context, r m.DraftAttachmentRequest) ([]m.CommittedAttachment, error) {
	if !validDraft(r.DraftRef) || r.ConversationID == "" || !validIDs(r.AttachmentIDs) {
		return nil, invalid()
	}
	raw, e := a.service.Call(ctx, m.ConversationRef{RuntimeRef: r.RuntimeRef, ConversationID: r.ConversationID}, "gateway.commitDraftAttachments", map[string]any{"draftId": r.DraftID, "conversationId": r.ConversationID, "attachmentIds": r.AttachmentIDs})
	if e != nil {
		return nil, e
	}
	rows, ok := raw.([]any)
	if !ok {
		return nil, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	out := []m.CommittedAttachment{}
	for _, v := range rows {
		x, e := committed(v)
		if e != nil {
			return nil, e
		}
		out = append(out, x)
	}
	return out, nil
}
func (a *AttachmentManager) DiscardDraftAttachments(ctx context.Context, r m.DraftAttachmentRequest) (m.StateResult, error) {
	if !validDraft(r.DraftRef) || !validIDs(r.AttachmentIDs) {
		return m.StateResult{}, invalid()
	}
	raw, e := a.service.Call(ctx, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "gateway.discardDraftAttachments", map[string]any{"draftId": r.DraftID, "attachmentIds": r.AttachmentIDs})
	if e == nil {
		p, _ := business.Remarshal[map[string]any](raw)
		if p["ok"] != true {
			return m.StateResult{}, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
	}
	return m.StateResult{State: "discarded"}, e
}
func (a *AttachmentManager) GetDraftAttachmentPreview(ctx context.Context, r m.DraftPreviewRequest) (m.Snapshot[m.AttachmentPreview], error) {
	if !validDraft(r.DraftRef) || r.AttachmentID == "" {
		return m.Snapshot[m.AttachmentPreview]{}, invalid()
	}
	s, e := remoteSnapshot[m.AttachmentPreview](ctx, a.service, m.ConversationRef{RuntimeRef: r.RuntimeRef}, "draft.preview", map[string]any{"draftId": r.DraftID, "attachmentId": r.AttachmentID})
	if e != nil {
		return s, e
	}
	if s.Data.AttachmentID != r.AttachmentID || s.Data.Kind == "" {
		return s, m.NewBusinessError("PROTOCOL_ERROR", "not_started")
	}
	if s.Data.DataURL != "" && !strings.HasPrefix(s.Data.DataURL, "data:image/png;base64,") && !strings.HasPrefix(s.Data.DataURL, "data:image/jpeg;base64,") && !strings.HasPrefix(s.Data.DataURL, "data:image/gif;base64,") && !strings.HasPrefix(s.Data.DataURL, "data:image/webp;base64,") {
		s.Data.DataURL = ""
	}
	return s, nil
}
