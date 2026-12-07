package business

import (
	"encoding/json"
	"errors"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strconv"
	"strings"
	"unicode/utf16"
)

type IMGroupFileRequest struct {
	m.ConversationRef
	OperationID        string `json:"operationId"`
	RegionID           string `json:"regionId"`
	DriveID            string `json:"driveId"`
	FileID             string `json:"fileId"`
	StorageEnvironment string `json:"storageEnvironment,omitempty"`
}
type IMGroupAttachmentResult struct {
	m.ConversationRef
	SchemaVersion int     `json:"schemaVersion"`
	OperationID   string  `json:"operationId"`
	State         string  `json:"state"`
	AttachmentID  string  `json:"attachmentId,omitempty"`
	Name          string  `json:"name,omitempty"`
	Mime          string  `json:"mime,omitempty"`
	Size          m.Int64 `json:"size,omitempty"`
	Kind          string  `json:"kind,omitempty"`
}

func AttachmentOutcome(e error, write bool) error {
	if e == nil || !write {
		return e
	}
	var b *m.BusinessError
	if errors.As(e, &b) {
		return m.NewBusinessError(b.Code, "unknown")
	}
	return m.NewBusinessError("PROTOCOL_ERROR", "unknown")
}
func StorageContext(value any, r m.ConversationRef) (m.ConversationStorageContext, error) {
	out := m.ConversationStorageContext{ConversationRef: r, SchemaVersion: 1}
	v := obj(value)
	if !schemaOne(v["schemaVersion"]) || v["conversationId"] != r.ConversationID {
		return out, failure("PROTOCOL_ERROR")
	}
	out.State = text(v["state"])
	switch out.State {
	case "ready":
		if v["productType"] != "AIStorage" || v["driveType"] != "imGroup" || strings.TrimSpace(text(v["imGroupId"])) == "" || v["storageEnvironment"] != nil && v["storageEnvironment"] != "online" && v["storageEnvironment"] != "pre" {
			return out, failure("PROTOCOL_ERROR")
		}
		out.ProductType = "AIStorage"
		out.DriveType = "imGroup"
		out.IMGroupID = text(v["imGroupId"])
		out.StorageEnvironment = text(v["storageEnvironment"])
	case "unbound":
	case "unavailable":
		if v["reason"] != "IM_CONTEXT_UNAVAILABLE" && v["reason"] != "ENVIRONMENT_UNVERIFIED" {
			return out, failure("PROTOCOL_ERROR")
		}
		out.Reason = text(v["reason"])
	default:
		return out, failure("PROTOCOL_ERROR")
	}
	return out, nil
}
func AttachmentTarget(value any, r m.ConversationRef) (m.ConversationAttachmentTarget, error) {
	s, e := StorageContext(value, r)
	out := m.ConversationAttachmentTarget{ConversationStorageContext: s}
	v := obj(value)
	if e != nil || s.State != "ready" || strings.TrimSpace(text(v["storageConversationId"])) == "" || strings.TrimSpace(text(v["groupPlatform"])) == "" {
		return out, failure("PROTOCOL_ERROR")
	}
	out.StorageConversationID = text(v["storageConversationId"])
	out.GroupPlatform = text(v["groupPlatform"])
	return out, nil
}
func IMGroupResult(value any, r IMGroupFileRequest) (IMGroupAttachmentResult, error) {
	out := IMGroupAttachmentResult{ConversationRef: r.ConversationRef, SchemaVersion: 1, OperationID: r.OperationID}
	v := obj(value)
	if !schemaOne(v["schemaVersion"]) || v["conversationId"] != r.ConversationID || v["operationId"] != r.OperationID {
		return out, failure("PROTOCOL_ERROR")
	}
	out.State = text(v["state"])
	if out.State == "not_found" {
		return out, nil
	}
	size, e := wireInteger(v["sizeBytes"])
	n, _ := strconv.ParseUint(size, 10, 64)
	if out.State != "ready" || e != nil || n == 0 || n > 10485760 || strings.TrimSpace(text(v["attachmentId"])) == "" || strings.TrimSpace(text(v["fileName"])) == "" || strings.TrimSpace(text(v["mimeType"])) == "" {
		return out, failure("PROTOCOL_ERROR")
	}
	kind := text(v["kind"])
	if v["kind"] != nil && kind != "image" && kind != "text" && kind != "file" && kind != "folder" {
		return out, failure("PROTOCOL_ERROR")
	}
	out.Kind = kind
	out.Size = size
	out.AttachmentID = text(v["attachmentId"])
	out.Name = text(v["fileName"])
	out.Mime = text(v["mimeType"])
	return out, nil
}
func MessageFiles(value any, r m.MessageFilesQuery) (m.MessageFilesResult, error) {
	out := m.MessageFilesResult{ConversationRef: r.ConversationRef, SchemaVersion: 1, Messages: []m.MessageFilesPage{}}
	v := obj(value)
	rows := array(v["messages"])
	if !schemaOne(v["schemaVersion"]) || v["conversationId"] != r.ConversationID || rows == nil || len(rows) != len(r.Messages) {
		return out, failure("PROTOCOL_ERROR")
	}
	wanted, seen := map[string]bool{}, map[string]bool{}
	for _, q := range r.Messages {
		wanted[q.MessageID] = true
	}
	for _, raw := range rows {
		p := obj(raw)
		id := text(p["messageId"])
		files := array(p["files"])
		if !wanted[id] || seen[id] || files == nil || len(files) > 5 || p["coverage"] != "complete" || strings.TrimSpace(text(p["resourceRevision"])) == "" {
			return out, failure("PROTOCOL_ERROR")
		}
		seen[id] = true
		page := m.MessageFilesPage{MessageID: id, Files: []m.MessageCloudFile{}, ResourceRevision: text(p["resourceRevision"]), Coverage: "complete", NextCursor: text(p["nextCursor"])}
		refs := map[string]bool{}
		for _, raw := range files {
			f := obj(raw)
			ref := text(f["refId"])
			name, ok := f["name"].(string)
			source, state := text(f["sourceKind"]), text(f["state"])
			if strings.TrimSpace(ref) == "" || refs[ref] || !ok || len(utf16.Encode([]rune(name))) > 1024 || source != "attachment" && source != "artifact" || state != "ready" && state != "pending" && state != "unknown" && state != "unavailable" {
				return out, failure("PROTOCOL_ERROR")
			}
			refs[ref] = true
			item := m.MessageCloudFile{RefID: ref, SourceKind: source, Name: name, State: state}
			if f["size"] != nil {
				size, e := uintText(f["size"])
				if e != nil {
					return out, e
				}
				item.Size = size
			}
			if source == "attachment" {
				item.AttachmentID = text(f["attachmentId"])
				if strings.TrimSpace(item.AttachmentID) == "" {
					return out, failure("PROTOCOL_ERROR")
				}
			}
			if state == "ready" {
				item.GroupID = text(f["groupId"])
				item.DriveID = text(f["driveId"])
				item.FileID = text(f["fileId"])
				item.RegionID = text(f["regionId"])
				if item.GroupID == "" || item.DriveID == "" || item.FileID == "" {
					return out, failure("INVALID_ARGUMENT")
				}
			} else {
				item.Reason = str(f["reason"], "SOURCE_UNAVAILABLE")
			}
			page.Files = append(page.Files, item)
		}
		out.Messages = append(out.Messages, page)
	}
	return out, nil
}
func expertDirectory(runtime, primaryID string, rpc func(string, any) (any, error)) (m.ExpertDirectory, error) {
	out := m.ExpertDirectory{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, PrimaryAgentID: primaryID, Experts: []m.Expert{}}
	raw, e := rpc("gateway.listDirectoryAgents", map[string]any{})
	if e != nil {
		return out, e
	}
	rows := array(raw)
	if rows == nil {
		return out, failure("PROTOCOL_ERROR")
	}
	var primary map[string]any
	count := 0
	for _, raw := range rows {
		a, ok := raw.(map[string]any)
		if !ok {
			return out, failure("PROTOCOL_ERROR")
		}
		if a["id"] == primaryID {
			primary = a
			count++
		}
	}
	if count != 1 {
		return out, failure("CONFLICT")
	}
	for _, k := range []string{"catalogId", "envType", "envId", "type"} {
		if _, ok := primary[k].(string); !ok {
			return out, failure("PROTOCOL_ERROR")
		}
	}
	if primary["catalogId"] == "" || primary["type"] == "" {
		return out, failure("PROTOCOL_ERROR")
	}
	ids := []string{}
	wanted := map[string]bool{}
	profiles := []map[string]any{}
	for _, raw := range rows {
		a := obj(raw)
		match := text(a["subAgentId"]) != ""
		for _, k := range []string{"catalogId", "envType", "envId", "type"} {
			match = match && a[k] == primary[k]
		}
		if match {
			profiles = append(profiles, a)
			id := text(a["subAgentId"])
			if !wanted[id] {
				ids = append(ids, id)
				wanted[id] = true
			}
		}
	}
	if len(ids) > 128 {
		return out, failure("UNSUPPORTED")
	}
	raw, e = rpc("gateway.listDirectoryAgents", map[string]any{"profileResolution": map[string]any{"primaryAgentId": primaryID, "subAgentIds": ids}})
	if e != nil {
		return out, e
	}
	v := obj(raw)
	if !schemaOne(v["schemaVersion"]) || v["primaryAgentId"] != primaryID || array(v["profiles"]) == nil {
		return out, failure("PROTOCOL_ERROR")
	}
	for _, k := range []string{"catalogId", "envType", "envId"} {
		if v[k] != primary[k] {
			return out, failure("PROTOCOL_ERROR")
		}
	}
	seen := map[string]bool{}
	for _, raw := range array(v["profiles"]) {
		q := obj(raw)
		id, status := text(q["subAgentId"]), text(q["status"])
		if !wanted[id] || seen[id] || !strings.Contains("|available|missing|ambiguous|disabled|unavailable|", "|"+status+"|") || status == "" {
			return out, failure("PROTOCOL_ERROR")
		}
		seen[id] = true
		matches := []map[string]any{}
		for _, p := range profiles {
			if p["subAgentId"] == id && p["id"] == q["agentId"] {
				matches = append(matches, p)
			}
		}
		if status == "available" && (text(q["agentId"]) == "" || len(matches) != 1) {
			return out, failure("PROTOCOL_ERROR")
		}
		name := id
		if len(matches) > 0 {
			name = str(matches[0]["name"], id)
		}
		x := m.Expert{AgentRef: m.AgentRef{RuntimeRef: out.RuntimeRef, AgentID: text(q["agentId"])}, PrimaryAgentID: primaryID, ExpertID: id, Name: name, Status: status}
		cap := m.Capability{Supported: status == "available"}
		if !cap.Supported {
			cap.ReasonCode = "PROFILE_" + strings.ToUpper(status)
		}
		x.Capabilities.PrivateChat = cap
		x.Capabilities.GroupMember = cap
		out.Experts = append(out.Experts, x)
	}
	out.Complete = len(seen) == len(ids)
	return out, nil
}

func schemaOne(v any) bool {
	switch v := v.(type) {
	case json.Number:
		return v == "1"
	case float64:
		return v == 1
	case int:
		return v == 1
	}
	return false
}

func attachmentTransportOutcome(e error, write bool) error {
	if e == nil || !write {
		return e
	}
	var b *m.BusinessError
	if errors.As(e, &b) && (b.Outcome == "confirmed" || b.Outcome == "not_started" && b.Code != "PROTOCOL_ERROR") {
		return e
	}
	return AttachmentOutcome(e, true)
}
func (s *Service) rememberIMGroupAttachment(t *Target, r m.ConversationRef, v any) error {
	q := IMGroupFileRequest{ConversationRef: r, OperationID: text(obj(v)["operationId"])}
	result, e := IMGroupResult(v, q)
	if e != nil {
		return e
	}
	if result.State != "ready" {
		return nil
	}
	s.uploadMu.Lock()
	defer s.uploadMu.Unlock()
	if !s.targetCurrent(t) {
		return failure("FORBIDDEN")
	}
	if s.uploads == nil {
		s.uploads = map[string]*upload{}
	}
	if s.uploads[result.AttachmentID] == nil && len(s.uploads) >= 128 {
		return failure("UNSUPPORTED")
	}
	s.uploads[result.AttachmentID] = &upload{Runtime: r.RuntimeID, Installation: t.Installation, Session: t.Session, Conversation: r.ConversationID, Committed: true, Ref: map[string]any{"id": result.AttachmentID, "name": result.Name, "kind": result.Kind, "mime": result.Mime, "size": result.Size}}
	return nil
}

func wireInteger(v any) (string, error) {
	switch n := v.(type) {
	case json.Number:
		return uintText(n)
	case int:
		if n >= 0 {
			return strconv.Itoa(n), nil
		}
	case float64:
		if n >= 0 && n <= 9007199254740991 && n == float64(uint64(n)) {
			return strconv.FormatUint(uint64(n), 10), nil
		}
	}
	return "", failure("PROTOCOL_ERROR")
}
