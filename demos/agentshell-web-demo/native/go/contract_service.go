package business

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"sort"
	"strings"
)

// NativeContractRead is a closed SDK extension, not an application supplied RPC endpoint.
func (s *Service) NativeContractRead(ctx context.Context, r m.NativeContractRequest) (m.Snapshot[any], error) {
	if e := nativeRequest(r, false); e != nil {
		return m.Snapshot[any]{}, e
	}
	if r.Kind == "workspaceFiles" || r.Kind == "remotePreview" {
		t, e := s.Runtime(ctx, r.RuntimeID)
		if e != nil {
			return m.Snapshot[any]{}, e
		}
		value, e := s.nativeWorkspaceResource(ctx, r)
		if e != nil {
			return m.Snapshot[any]{}, e
		}
		value, e = nativePublicResource(r, value)
		if e != nil {
			return m.Snapshot[any]{}, e
		}
		if !s.targetCurrent(t) {
			return m.Snapshot[any]{}, failure("FORBIDDEN")
		}
		return m.Snapshot[any]{Data: value, Projection: m.Projection{Phase: "ready", Coverage: "complete", Generation: t.Installation + "/" + t.Session, ViewVersion: decimalHash(value), StatusVersion: "0", ReadinessDomain: "summaries"}}, nil
	}
	if r.Kind == "decisionEvents" {
		v, e := s.ConversationView(ctx, r.RuntimeID, r.ConversationID)
		if e != nil {
			return m.Snapshot[any]{}, e
		}
		events := []map[string]any{}
		for _, event := range v.NativeDecisionEvents {
			if event["conversationId"] == r.ConversationID {
				events = append(events, event)
			}
		}
		return m.Snapshot[any]{Data: events, Projection: v.Projection}, nil
	}
	out := m.Snapshot[any]{}
	if r.RuntimeID == "" {
		return out, failure("INVALID_ARGUMENT")
	}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return out, e
	}
	rpc := func(method string, p any) (any, error) {
		value, e := s.rpc(c, t, method, p, uuid.NewString())
		if !s.targetCurrent(t) {
			return nil, failure("FORBIDDEN")
		}
		return value, e
	}
	p := map[string]any{}
	for k, v := range r.Params {
		p[k] = v
	}
	if r.ConversationID != "" {
		if p["conversationId"] != nil && p["conversationId"] != r.ConversationID {
			return out, failure("FORBIDDEN")
		}
		p["conversationId"] = r.ConversationID
	}
	var value any
	if r.Kind == "catalogMetadata" {
		catalog, e := s.loadCatalog(c, t)
		if e != nil {
			return out, e
		}
		value = catalog.agents
	} else {
		methods := map[string]string{"agentRoutingConfig": "gateway.getAgentRoutingConfig", "pendingInteractionSnapshot": "gateway.listPendingInteractions", "nativeAttachmentPreview": "gateway.getAttachmentPreview"}
		required := []string{}
		if r.Kind == "conversationHistorySnapshot" {
			if r.ConversationID == "" {
				return out, failure("INVALID_ARGUMENT")
			}
			required = append(required, "gateway.getSession")
			if p["includeArtifacts"] != false {
				required = append(required, "gateway.getArtifacts")
			}
			if p["includeFileSnapshots"] != false {
				required = append(required, "gateway.getFileSnapshots")
			}
		} else if method := methods[r.Kind]; method != "" {
			required = append(required, method)
		} else {
			return out, failure("UNSUPPORTED")
		}
		capability, e := rpc("initialize", map[string]any{"protocol": "agui"})
		if e != nil {
			return out, e
		}
		advertised := map[string]bool{}
		for _, v := range array(obj(capability)["methods"]) {
			advertised[text(v)] = true
		}
		for _, method := range required {
			if !advertised[method] {
				return out, failure("UNSUPPORTED")
			}
		}
		if r.Kind == "conversationHistorySnapshot" {
			result := map[string]any{}
			for _, method := range required {
				params := map[string]any{"conversationId": r.ConversationID}
				key := "session"
				if method == "gateway.getSession" {
					params["projectionOnly"] = true
				} else if method == "gateway.getArtifacts" {
					key = "artifacts"
				} else {
					key = "fileSnapshots"
				}
				v, e := rpc(method, params)
				if e != nil {
					return out, e
				}
				result[key] = v
			}
			value = result
		} else {
			params := map[string]any{}
			if r.Kind == "pendingInteractionSnapshot" {
				if r.ConversationID == "" {
					return out, failure("INVALID_ARGUMENT")
				}
				params["conversationId"] = r.ConversationID
			}
			if r.Kind == "nativeAttachmentPreview" {
				if text(p["attachmentId"]) == "" {
					return out, failure("INVALID_ARGUMENT")
				}
				params["attachmentId"] = p["attachmentId"]
				if r.ConversationID != "" {
					params["conversationId"] = r.ConversationID
				}
			}
			value, e = rpc(methods[r.Kind], params)
			if e != nil {
				return out, e
			}
		}
	}
	encoded, e := json.Marshal(value)
	if e != nil || len(encoded) > 16*1024*1024 {
		return out, failure("UNSUPPORTED")
	}
	if !s.targetCurrent(t) {
		return out, failure("FORBIDDEN")
	}
	if e := nativeReadOwner(r, value); e != nil {
		return out, e
	}
	value = nativePublicRead(r.Kind, value, r.Params)
	out.Data = value
	out.Projection = m.Projection{Phase: "ready", Coverage: "complete", Generation: t.Installation + "/" + t.Session, ViewVersion: decimalHash(value), StatusVersion: "0", ReadinessDomain: "summaries"}
	return out, nil
}

func nativeCommittedSummary(value any, source any) map[string]any {
	if raw, ok := value.(string); ok {
		var v any
		if decode([]byte(raw), &v) != nil {
			return nil
		}
		value = v
	}
	p := obj(value)
	if p["contentRedacted"] == true {
		return map[string]any{"artifacts": []any{}, "contentRedacted": true}
	}
	rows, ok := p["artifacts"].([]any)
	if !ok || len(rows) > 20 {
		return nil
	}
	out := []any{}
	sourceID := text(source)
	bytes := 0
	for _, v := range rows {
		a := obj(v)
		path, owner := text(a["path"]), text(a["source_conversation_id"])
		if owner == "" {
			owner = sourceID
		}
		if path == "" || strings.ContainsAny(path, "\x00\r\n") || len(path) > 8192 || owner == "" || len(owner) > 256 || sourceID != "" && owner != sourceID {
			return nil
		}
		entry := map[string]any{"path": path, "sourceConversationId": owner}
		for from, to := range map[string]string{"preview_path": "previewPath", "summary": "summary", "artifact_id": "artifactId"} {
			if v, ok := a[from]; ok {
				str, yes := v.(string)
				if !yes || len(str) > 8192 || from == "summary" && len(str) > 4096 || from != "summary" && strings.ContainsAny(str, "\x00\r\n") {
					return nil
				}
				entry[to] = str
			}
		}
		b, _ := json.Marshal(entry)
		bytes += len(b)
		if bytes > 262144 {
			return nil
		}
		out = append(out, entry)
	}
	result := map[string]any{"artifacts": out}
	if sourceID != "" {
		result["sourceConversationId"] = sourceID
	}
	return result
}
func nativeDecisionEvents(runtime string, rows []ArchivedRow) []map[string]any {
	result := []map[string]any{}
	deleted := map[string]bool{}
	for _, row := range rows {
		p, e := payload(row.Row)
		if e == nil && row.Row.Source == "store" && row.Row.DataType == "conversation" && (p["op"] == "delete" || number(p["deleted_at"]) != "0") {
			deleted[text(p["conversation_id"])] = true
		}
	}
	for _, row := range rows {
		p, e := payload(row.Row)
		if e != nil || row.Row.Source != "hub" || row.Row.DataType != "hub_frame" || p["visibility"] != "public" || p["frame_type"] != "CUSTOM" {
			continue
		}
		body := obj(p["body"])
		name := text(body["name"])
		if body["type"] != "CUSTOM" || name != "approval.auto-approved" && name != "approval.auto-denied" && name != "agent-gateway.approval.auto-approved.v1" && name != "agent-gateway.approval.auto-denied.v1" {
			continue
		}
		owner, turn, root := text(p["conversation_id"]), text(p["run_id"]), text(p["presentation_conversation_id"])
		if root == "" && row.Row.RootConversationID == owner {
			root = owner
		}
		if owner == "" || turn == "" || root == "" || row.Row.RootConversationID != "" && row.Row.RootConversationID != root || deleted[owner] || deleted[root] {
			continue
		}
		value := obj(body["value"])
		if text(value["permissionId"]) == "" && text(value["toolCallId"]) == "" {
			continue
		}
		if value["conversationId"] != nil && value["conversationId"] != owner || value["turnId"] != nil && value["turnId"] != turn {
			continue
		}
		clean := map[string]any{}
		for _, key := range []string{"conversationId", "permissionId", "toolCallId", "command", "scopeType", "scopeValue", "riskLevel", "reason", "permission", "cwd", "filePath", "detail", "userAuthorization", "title"} {
			if v, ok := value[key].(string); ok && len(v) <= 32768 {
				clean[key] = v
			}
		}
		b, _ := json.Marshal(clean)
		if len(b) > 32768 || len(result) >= 512 {
			continue
		}
		id, _ := json.Marshal([]string{runtime, root, owner, turn, number(row.Row.ID), number(p["sequence"]), name})
		sum := sha256.Sum256(id)
		result = append(result, map[string]any{"runtimeId": runtime, "conversationId": root, "ownerConversationId": owner, "turnId": turn, "eventId": "approval:" + hex.EncodeToString(sum[:]), "sequence": number(p["sequence"]), "name": name, "value": clean})
	}
	return result
}

func (s *Service) NativeContractMutate(ctx context.Context, r m.NativeContractRequest, opts *m.MutationOptions) (any, error) {
	if e := nativeRequest(r, true); e != nil {
		return nil, e
	}
	methods := map[string]string{"artifact.save": "gateway.saveArtifact", "nativeAttachmentDelete": "gateway.deleteAttachment", "ownerAttachmentUploadBytes": "gateway.uploadAttachment", "ownerDraftCloudStage": "gateway.stageAttachmentFromCloudFile", "conversation.delete": "gateway.deleteSession", "conversation.fork": "gateway.forkSession", "conversation.promote": "gateway.promoteConversationToGroup", "conversation.context": "gateway.buildConversationContext"}
	method := methods[r.Kind]
	if method == "" || r.RuntimeID == "" {
		return nil, failure("INVALID_ARGUMENT")
	}
	params := map[string]any{}
	for k, v := range r.Params {
		if strings.Contains(strings.ToLower(k), "token") || strings.Contains(strings.ToLower(k), "secret") {
			return nil, failure("INVALID_ARGUMENT")
		}
		params[k] = v
	}
	delete(params, "runtimeId")
	if r.ConversationID != "" {
		if params["conversationId"] != nil && params["conversationId"] != r.ConversationID {
			return nil, failure("FORBIDDEN")
		}
		params["conversationId"] = r.ConversationID
	}
	if r.Kind == "artifact.save" {
		if id := params["messageId"]; id != nil {
			params["msgId"] = id
			delete(params, "messageId")
		}
	}
	if r.Kind == "ownerDraftCloudStage" {
		t, e := s.Runtime(ctx, r.RuntimeID)
		if e != nil {
			return nil, e
		}
		scope, _ := CanonicalJSON([]any{t.Installation, t.Session, r.RuntimeID, r.ConversationID, params["draftId"], params["uploadId"]})
		digest := sha256.Sum256(scope)
		params["idempotencyKey"] = "native-cloud-stage:" + hex.EncodeToString(digest[:])
		delete(params, "uploadId")
	}
	id := uuid.NewString()
	if opts != nil {
		id = opts.MutationID
	}
	return s.Mutate(ctx, r.ConversationRef, method, params, id, r)
}
func (s *Service) NativeCloudApp(ctx context.Context, action string, params map[string]string) (map[string]any, error) {
	if e := s.Check(); e != nil {
		return nil, e
	}
	out, e := s.auth.call(ctx, action, params)
	if e != nil {
		return nil, e
	}
	if e = s.Check(); e != nil {
		return nil, e
	}
	return out, nil
}

func nativeSpanRedacted(bubble map[string]any, candidates []entry, first, last string) bool {
	if first == "" || last == "" {
		return false
	}
	for _, x := range candidates {
		position := number(x.p["position"])
		if compare(position, first) < 0 || compare(position, last) > 0 {
			continue
		}
		value := x.p["data_json"]
		if raw, ok := value.(string); ok {
			var decoded any
			if decode([]byte(raw), &decoded) != nil {
				continue
			}
			value = decoded
		}
		if obj(value)["contentRedacted"] == true {
			return true
		}
	}
	return false
}

func nativeInput(bubble map[string]any, candidates []entry, first, last string) ([]m.Block, string) {
	if bubble["member_id"] != "__user__" || first == "" || last == "" || compare(first, last) > 0 {
		return nil, ""
	}
	source := text(bubble["source_conversation_id"])
	root := text(bubble["conversation_id"])
	input := []entry{}
	for _, x := range candidates {
		owner := str(x.p["root_conversation_id"], str(x.row.RootConversationID, text(x.p["conversation_id"])))
		pos := number(x.p["position"])
		if owner == root && x.p["conversation_id"] == source && x.p["kind"] == "user_message" && compare(pos, first) >= 0 && compare(pos, last) <= 0 {
			input = append(input, x)
		}
	}
	if len(input) == 0 {
		return nil, ""
	}
	sort.Slice(input, func(i, j int) bool {
		return compare(number(input[i].p["position"]), number(input[j].p["position"])) < 0
	})
	out := []m.Block{}
	control := ""
	for i, x := range input {
		if i > 0 && number(input[i-1].p["position"]) == number(x.p["position"]) {
			return nil, ""
		}
		body := looseObject(x.p["data_json"])
		parts, ok := body["inputParts"].([]any)
		if !ok || body["contentRedacted"] == true {
			return nil, ""
		}
		for _, v := range parts {
			p := obj(v)
			if p["type"] == "text" {
				text, ok := p["text"].(string)
				if !ok {
					return nil, ""
				}
				out = append(out, m.Block{Kind: "text", Text: text})
			} else if p["type"] == "attachment" && text(p["attachmentId"]) != "" && text(p["name"]) != "" {
				out = append(out, m.Block{Kind: "attachment", AttachmentID: text(p["attachmentId"]), Name: text(p["name"]), Mime: text(p["mime"])})
			} else {
				return nil, ""
			}
		}
		if len(input) == 1 && bubble["start_item_id"] == bubble["end_item_id"] && x.p["status"] == "completed" {
			control = text(body["messageId"])
		}
	}
	return out, control
}

func nativeAgentSummary(p map[string]any) map[string]any {
	if p["member_id"] == "__user__" || p["member_id"] == "__system__" {
		return nil
	}
	return nativeCommittedSummary(p["summary_output_json"], p["source_conversation_id"])
}
