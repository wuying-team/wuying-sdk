package business

import (
	"context"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

// Keep formal attachment references in the existing SDK upload owner, just as
// the JVM SDK does. IDs and metadata come only from the scoped commit receipt.
func (s *Service) NativeCommitDraft(ctx context.Context, r m.DraftAttachmentRequest) (any, error) {
	target, e := s.Runtime(ctx, r.RuntimeID)
	if e != nil {
		return nil, e
	}
	raw, e := s.Call(ctx, m.ConversationRef{RuntimeRef: r.RuntimeRef, ConversationID: r.ConversationID}, "gateway.commitDraftAttachments", map[string]any{"draftId": r.DraftID, "conversationId": r.ConversationID, "attachmentIds": r.AttachmentIDs})
	if !s.targetCurrent(target) {
		return nil, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	if e != nil {
		return nil, e
	}
	if e = s.nativeKeepCommitted(target, r, raw); e != nil {
		return nil, e
	}
	return raw, nil
}
func (s *Service) nativeKeepCommitted(target *Target, r m.DraftAttachmentRequest, raw any) error {
	rows, ok := raw.([]any)
	if !ok || len(rows) != len(r.AttachmentIDs) {
		return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	requested := map[string]bool{}
	for _, id := range r.AttachmentIDs {
		requested[id] = true
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	pending := map[string]*upload{}
	for i, v := range rows {
		row := obj(v)
		id := text(row["id"])
		if e := nativeStrings(row, "id name mime kind", 8192); e != nil {
			return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
		if id == "" || text(row["name"]) == "" || strings.ContainsAny(text(row["name"]), "/\\") || text(row["mime"]) == "" || !(row["kind"] == "image" || row["kind"] == "text" || row["kind"] == "file" || row["kind"] == "folder") {
			return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
		if _, e := uintText(row["size"]); e != nil {
			return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
		if pending[id] != nil {
			return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		}
		if old := s.uploads[r.AttachmentIDs[i]]; old != nil {
			if old.Runtime != r.RuntimeID || old.Installation != target.Installation || old.Session != target.Session || old.Draft != r.DraftID || old.Conversation != "" && old.Conversation != r.ConversationID || old.Ref["name"] != row["name"] || old.Ref["mime"] != row["mime"] || number(old.Ref["size"]) != number(row["size"]) {
				return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
			}
		}
		if old := s.uploads[id]; old != nil {
			if old.Runtime != r.RuntimeID || old.Conversation != r.ConversationID && (old.Conversation != "" || !requested[id]) || old.Installation != target.Installation || old.Session != target.Session || old.Draft != r.DraftID || !old.Committed && !requested[id] || old.Ref["name"] != row["name"] || old.Ref["mime"] != row["mime"] || old.Ref["kind"] != row["kind"] || number(old.Ref["size"]) != number(row["size"]) {
				return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
			}
		}
		pending[id] = &upload{Runtime: r.RuntimeID, Installation: target.Installation, Session: target.Session, Draft: r.DraftID, Conversation: r.ConversationID, Committed: true, Ref: nativePick(row, "id name kind mime size")}
	}
	next := make(map[string]*upload, len(s.uploads)+len(pending))
	for id, u := range s.uploads {
		next[id] = u
	}
	for _, id := range r.AttachmentIDs {
		if old := next[id]; old != nil && old.Runtime == r.RuntimeID && old.Draft == r.DraftID {
			delete(next, id)
		}
	}
	for id, u := range pending {
		next[id] = u
	}
	if len(next) > 128 {
		return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	if !s.targetCurrent(target) {
		return m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
	}
	s.uploads = next
	return nil
}
