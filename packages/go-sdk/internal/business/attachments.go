package business

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

type upload struct {
	Runtime      string
	Installation string
	Session      string
	Conversation string
	Draft        string
	Ref          map[string]any
	Committed    bool
}

func (s *Service) upload(ctx context.Context, r m.ConversationRef, id string) (*upload, error) {
	t, e := s.Runtime(ctx, r.RuntimeID)
	if e != nil {
		return nil, e
	}
	u := s.uploads[id]
	if u == nil || u.Runtime != r.RuntimeID || u.Installation != t.Installation || u.Session != t.Session || u.Conversation != r.ConversationID {
		return nil, failure("NOT_FOUND")
	}
	return u, nil
}
func (s *Service) attachmentCall(ctx context.Context, r m.ConversationRef, method string, p any) (map[string]any, error) {
	res, e := s.Call(ctx, r, method, p)
	if e != nil {
		return nil, e
	}
	raw, e := json.Marshal(res)
	if e != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	var out map[string]any
	if decode(raw, &out) != nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	return out, nil
}
func (s *Service) StageAttachment(ctx context.Context, r m.StageAttachmentRequest) (m.StagedAttachment, error) {
	return s.stageAttachment(ctx, r, "", "")
}
func (s *Service) StageDraftAttachment(ctx context.Context, r m.StageDraftAttachmentRequest) (m.StagedAttachment, error) {
	if r.RuntimeID == "" || strings.TrimSpace(r.DraftID) == "" || len(r.DraftID) > 512 || strings.TrimSpace(r.UploadID) == "" || len(r.UploadID) > 128 {
		return m.StagedAttachment{}, failure("INVALID_ARGUMENT")
	}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return m.StagedAttachment{}, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return m.StagedAttachment{}, e
	}
	sum := sha256.Sum256([]byte(s.Scope(t).scope + "\x00" + r.DraftID + "\x00" + r.UploadID))
	return s.stageAttachment(c, m.StageAttachmentRequest{ConversationRef: m.ConversationRef{RuntimeRef: r.RuntimeRef}, Data: r.Data, Name: r.Name, Mime: r.Mime}, r.DraftID, hex.EncodeToString(sum[:]))
}
func (s *Service) stageAttachment(ctx context.Context, r m.StageAttachmentRequest, draftID, uploadID string) (m.StagedAttachment, error) {
	out := m.StagedAttachment{}
	if len(r.Data) == 0 || len(r.Data) > 10*1024*1024 || strings.TrimSpace(r.Name) == "" || strings.ContainsAny(r.Name, "/\\") || strings.IndexFunc(r.Name, unicode.IsControl) >= 0 {
		return out, failure("INVALID_ARGUMENT")
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	if s.uploads == nil {
		s.uploads = map[string]*upload{}
	}
	if r.ConversationID != "" && len(s.uploads) >= 128 {
		return out, failure("BUSINESS_REJECTED")
	}
	if r.ConversationID != "" {
		v, e := s.ConversationView(ctx, r.RuntimeID, r.ConversationID)
		if e != nil {
			return out, e
		}
		found := false
		for _, c := range v.Conversations {
			if c.ConversationID == r.ConversationID {
				found = true
			}
		}
		if !found {
			return out, failure("SYNC_NOT_READY")
		}
	}
	t, e := s.Runtime(ctx, r.RuntimeID)
	if e != nil {
		return out, e
	}
	key := draftID
	if key == "" {
		key = uuid.NewString()
	}
	if uploadID == "" {
		uploadID = key
	}
	mime := r.Mime
	if mime == "" {
		mime = "application/octet-stream"
	}
	sum := sha256.Sum256(r.Data)
	digest := hex.EncodeToString(sum[:])
	result, e := s.attachmentCall(ctx, r.ConversationRef, "gateway.stageAttachmentRemote", map[string]any{"draftId": key, "conversationId": r.ConversationID, "fileName": r.Name, "mime": mime, "size": len(r.Data), "sha256": digest, "source": "picker", "idempotencyKey": uploadID})
	if e != nil {
		return out, e
	}
	staged, transfer := obj(result["staged"]), obj(result["transfer"])
	if staged["draftId"] != key {
		return out, failure("PROTOCOL_ERROR")
	}
	if transfer["state"] != "ready" {
		parts := array(transfer["parts"])
		if transfer["state"] != "uploading" || len(parts) != 1 {
			return out, failure("UNSUPPORTED")
		}
		part := obj(parts[0])
		if number(part["partNumber"]) != "1" || part["method"] != "PUT" {
			return out, failure("PROTOCOL_ERROR")
		}
		u, e := url.Parse(text(part["url"]))
		if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
			return out, failure("PROTOCOL_ERROR")
		}
		req, e := http.NewRequestWithContext(ctx, "PUT", u.String(), bytes.NewReader(r.Data))
		if e != nil {
			return out, failure("PROTOCOL_ERROR")
		}
		for k, value := range obj(part["headers"]) {
			v, ok := value.(string)
			if !ok || strings.EqualFold(k, "cookie") || strings.EqualFold(k, "host") {
				return out, failure("PROTOCOL_ERROR")
			}
			req.Header.Set(k, v)
		}
		client := http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		resp, e := client.Do(req)
		if e != nil {
			return out, m.NewBusinessError("OUTCOME_UNKNOWN", "unknown")
		}
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return out, m.NewBusinessError("BUSINESS_REJECTED", "confirmed")
		}
		etag := resp.Header.Get("ETag")
		if etag == "" {
			return out, failure("PROTOCOL_ERROR")
		}
		staged, e = s.attachmentCall(ctx, r.ConversationRef, "gateway.completeAttachmentUpload", map[string]any{"attachmentId": obj(staged["attachment"])["id"], "transferId": transfer["id"], "completedParts": []map[string]any{{"PartNumber": 1, "ETag": etag}}, "sha256": digest})
		if e != nil {
			return out, e
		}
	}
	a := obj(staged["attachment"])
	if staged["draftId"] != key || staged["status"] != "ready" || a["name"] != r.Name || number(a["size"]) != strconv.Itoa(len(r.Data)) || (mime != "application/octet-stream" && a["mime"] != mime) || text(a["mime"]) == "" || text(a["id"]) == "" || a["kind"] != "image" && a["kind"] != "text" && a["kind"] != "file" {
		return out, failure("PROTOCOL_ERROR")
	}
	if e = s.Check(); e != nil {
		return out, e
	}
	id := text(a["id"])
	if r.ConversationID != "" {
		s.uploads[id] = &upload{Runtime: r.RuntimeID, Installation: t.Installation, Session: t.Session, Conversation: r.ConversationID, Draft: key, Ref: a}
	}
	return m.StagedAttachment{AttachmentID: id, Name: r.Name, Mime: text(a["mime"]), Size: strconv.Itoa(len(r.Data)), ExpiresAt: text(staged["expiresAt"])}, nil
}
func (s *Service) PrepareAttachments(ctx context.Context, r m.SendRequest) (map[string]any, error) {
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	seen := map[string]bool{}
	bindings := []*upload{}
	for _, id := range r.AttachmentIDs {
		if seen[id] {
			return nil, failure("INVALID_ARGUMENT")
		}
		seen[id] = true
		u, e := s.upload(ctx, r.ConversationRef, id)
		if e != nil {
			t, err := s.Runtime(ctx, r.RuntimeID)
			if err != nil {
				return nil, err
			}
			rows, err := s.rows(ctx, t)
			if err != nil {
				return nil, err
			}
			owns := false
			for _, raw := range rows {
				p, err := payload(raw.Row)
				if err != nil {
					return nil, err
				}
				if raw.Row.Source == "store" && raw.Row.DataType == "attachment" && p["op"] != "delete" && p["attachment_id"] == id && (p["conversation_id"] == r.ConversationID || p["root_conversation_id"] == r.ConversationID) {
					owns = true
				}
			}
			if !owns {
				return nil, failure("NOT_FOUND")
			}
			u = &upload{Runtime: r.RuntimeID, Installation: t.Installation, Session: t.Session, Conversation: r.ConversationID, Committed: true, Ref: map[string]any{"id": id}}
		}
		bindings = append(bindings, u)
		if u.Committed {
			continue
		}
		res, e := s.call(ctx, r.ConversationRef, "gateway.commitDraftAttachments", map[string]any{"draftId": u.Draft, "conversationId": r.ConversationID, "attachmentIds": []string{text(u.Ref["id"])}}, false)
		if e != nil {
			return nil, e
		}
		refs := array(res)
		if len(refs) != 1 {
			return nil, failure("PROTOCOL_ERROR")
		}
		a := obj(refs[0])
		if text(a["id"]) == "" || a["name"] != u.Ref["name"] || number(a["size"]) != number(u.Ref["size"]) || a["kind"] != u.Ref["kind"] || a["mime"] != u.Ref["mime"] {
			return nil, failure("PROTOCOL_ERROR")
		}
		u.Ref = a
		u.Committed = true
	}
	parts := []map[string]any{}
	if r.Text != "" {
		parts = append(parts, map[string]any{"type": "text", "text": r.Text})
	}
	for _, u := range bindings {
		part := map[string]any{"type": "attachment", "attachmentId": u.Ref["id"]}
		for _, key := range []string{"name", "kind", "mime", "size"} {
			if value, ok := u.Ref[key]; ok {
				part[key] = value
			}
		}
		parts = append(parts, part)
	}
	content, e := s.Call(ctx, r.ConversationRef, "gateway.prepareAttachmentsForTurn", map[string]any{"conversationId": r.ConversationID, "parts": parts})
	if e != nil {
		return nil, e
	}
	prepared := array(content)
	if len(prepared) != len(parts) {
		return nil, failure("PROTOCOL_ERROR")
	}
	for _, u := range bindings {
		matches := 0
		for _, p := range prepared {
			o := obj(p)
			if o["attachmentId"] == u.Ref["id"] {
				switch o["type"] {
				case "local_path", "inline_text", "inline_image", "remote_url", "resource":
					matches++
				}
			}
		}
		if matches != 1 {
			return nil, failure("PROTOCOL_ERROR")
		}
	}
	return map[string]any{"inputParts": parts, "content": content}, nil
}
func (s *Service) AttachmentsAccepted(r m.SendRequest) {
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	for _, id := range r.AttachmentIDs {
		if u := s.uploads[id]; u != nil && u.Conversation == r.ConversationID && u.Runtime == r.RuntimeID && u.Committed {
			delete(s.uploads, id)
		}
	}
}
func (s *Service) DiscardAttachment(ctx context.Context, r m.AttachmentRef) (m.StateResult, error) {
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	u, e := s.upload(ctx, r.ConversationRef, r.AttachmentID)
	if e != nil {
		return m.StateResult{}, e
	}
	if u.Committed {
		return m.StateResult{}, failure("CONFLICT")
	}
	res, e := s.attachmentCall(ctx, r.ConversationRef, "gateway.discardDraftAttachments", map[string]any{"draftId": u.Draft, "attachmentIds": []string{r.AttachmentID}})
	if e != nil {
		return m.StateResult{}, e
	}
	if res["ok"] != true {
		return m.StateResult{}, failure("PROTOCOL_ERROR")
	}
	delete(s.uploads, r.AttachmentID)
	return m.StateResult{State: "discarded"}, nil
}
func (s *Service) AttachmentAccess(ctx context.Context, r m.AttachmentAccessRequest) (m.AttachmentAccess, error) {
	out := m.AttachmentAccess{}
	if r.Purpose != "preview" && r.Purpose != "download" {
		return out, failure("INVALID_ARGUMENT")
	}
	s.uploadMu.Lock()
	_, bindingErr := s.upload(ctx, r.ConversationRef, r.AttachmentID)
	s.uploadMu.Unlock()
	if bindingErr != nil {
		c, cancel, e := s.Context(ctx)
		if e != nil {
			return out, e
		}
		defer cancel()
		t, e := s.Runtime(c, r.RuntimeID)
		if e != nil {
			return out, e
		}
		rows, e := s.rows(c, t)
		if e != nil {
			return out, e
		}
		owns := false
		for _, row := range rows {
			p, e := payload(row.Row)
			if e != nil {
				return out, e
			}
			if row.Row.Source == "store" && row.Row.DataType == "attachment" && p["op"] != "delete" && p["attachment_id"] == r.AttachmentID && (p["conversation_id"] == r.ConversationID || p["root_conversation_id"] == r.ConversationID) {
				owns = true
			}
		}
		if !owns {
			return out, failure("NOT_FOUND")
		}
	}
	res, e := s.attachmentCall(ctx, r.ConversationRef, "gateway.getAttachmentHostPreview", map[string]any{"attachmentId": r.AttachmentID})
	if e != nil {
		return out, e
	}
	if res["attachmentId"] != r.AttachmentID {
		return out, failure("PROTOCOL_ERROR")
	}
	u, e := url.Parse(text(res["previewUrl"]))
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return out, failure("UNSUPPORTED")
	}
	expires, e := signedExpiry(u)
	if e != nil {
		return out, e
	}
	if expires <= time.Now().UnixMilli() {
		return out, failure("NOT_FOUND")
	}
	return m.AttachmentAccess{URL: u.String(), ExpiresAt: strconv.FormatInt(expires, 10)}, nil
}

func signedExpiry(u *url.URL) (int64, error) {
	if raw := u.Query().Get("Expires"); raw != "" {
		seconds, e := strconv.ParseInt(raw, 10, 64)
		if e != nil || seconds < 0 || seconds > 9007199254740 {
			return 0, failure("UNSUPPORTED")
		}
		return seconds * 1000, nil
	}
	date := u.Query().Get("x-oss-date")
	seconds := u.Query().Get("x-oss-expires")
	if date == "" {
		date = u.Query().Get("X-Amz-Date")
		seconds = u.Query().Get("X-Amz-Expires")
	}
	start, e := time.Parse("20060102T150405Z", date)
	if e != nil {
		return 0, failure("UNSUPPORTED")
	}
	duration, e := strconv.ParseInt(seconds, 10, 64)
	if e != nil || duration < 0 || duration > 9007199254740 {
		return 0, failure("UNSUPPORTED")
	}
	result := start.UnixMilli() + duration*1000
	if result < 0 || result > 9007199254740991 {
		return 0, failure("UNSUPPORTED")
	}
	return result, nil
}

// An authenticated explicit commit receipt is a transient attachment binding in the
// existing upload owner. It never populates or rewrites the durable Store replica.
func (s *Service) rememberDraftCommit(ctx context.Context, t *Target, ref m.ConversationRef, params map[string]any, result any) error {
	bad := func() error { return m.NewBusinessError("PROTOCOL_ERROR", "unknown") }
	requested := array(params["attachmentIds"])
	draft := text(params["draftId"])
	if ref.ConversationID == "" || params["conversationId"] != ref.ConversationID || strings.TrimSpace(draft) == "" || len(requested) == 0 || len(requested) > 2048 {
		return bad()
	}
	refs, e := Remarshal[[]map[string]any](result)
	if e != nil || len(refs) != len(requested) {
		return bad()
	}
	staged := map[string]*upload{}
	for _, value := range refs {
		id, idOK := value["id"].(string)
		kind, kindOK := value["kind"].(string)
		if !idOK || !kindOK || strings.TrimSpace(id) == "" || strings.TrimSpace(kind) == "" || staged[id] != nil {
			return bad()
		}
		receipt := map[string]any{"id": id, "kind": kind}
		for _, field := range []string{"name", "mime"} {
			if raw, exists := value[field]; exists {
				str, ok := raw.(string)
				if !ok {
					return bad()
				}
				receipt[field] = str
			}
		}
		if raw := value["size"]; raw != nil {
			size := text(raw)
			if size == "" {
				return bad()
			}
			for _, digit := range size {
				if digit < '0' || digit > '9' {
					return bad()
				}
			}
			receipt["size"] = raw
		}
		staged[id] = &upload{Runtime: ref.RuntimeID, Installation: t.Installation, Session: t.Session, Conversation: ref.ConversationID, Draft: draft, Ref: receipt, Committed: true}
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	if ctx.Err() != nil {
		return contextError(ctx.Err(), true)
	}
	if !s.targetCurrent(t) {
		return m.NewBusinessError("CONNECTION_LOST", "unknown")
	}
	remove := map[string]bool{}
	requestedSeen := map[string]bool{}
	for _, raw := range requested {
		id, ok := raw.(string)
		if !ok || strings.TrimSpace(id) == "" || requestedSeen[id] {
			return bad()
		}
		requestedSeen[id] = true
		if old := s.uploads[id]; old != nil && old.Runtime == ref.RuntimeID && old.Installation == t.Installation && old.Session == t.Session && old.Conversation == ref.ConversationID && old.Draft == draft {
			remove[id] = true
		}
	}
	size := len(s.uploads) - len(remove)
	for id := range staged {
		if old := s.uploads[id]; old != nil && !remove[id] {
			if old.Runtime != ref.RuntimeID || old.Installation != t.Installation || old.Session != t.Session || old.Conversation != ref.ConversationID {
				return bad()
			}
		} else {
			size++
		}
	}
	if size > 128 {
		return m.NewBusinessError("BUSINESS_REJECTED", "unknown")
	}
	if ctx.Err() != nil {
		return contextError(ctx.Err(), true)
	}
	if s.uploads == nil {
		s.uploads = map[string]*upload{}
	}
	for id := range remove {
		delete(s.uploads, id)
	}
	for id, value := range staged {
		s.uploads[id] = value
	}
	return nil
}
