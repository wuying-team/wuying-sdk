package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"strings"
)

func nativePick(value any, keys string) map[string]any {
	in := obj(value)
	out := map[string]any{}
	for _, key := range strings.Fields(keys) {
		if v, ok := in[key]; ok {
			out[key] = v
		}
	}
	return out
}
func nativeRows(value any, keys string) []any {
	if _, ok := value.([]any); !ok {
		return nil
	}
	rows := []any{}
	for _, v := range array(value) {
		rows = append(rows, nativePick(v, keys))
	}
	return rows
}

// Only the exact permission subrequest's display sections cross this boundary.
func nativePendingApproval(value any) map[string]any {
	r := obj(value)
	out := nativePick(r, "id conversationId turnId interactionType title message description command permission cwd filePath toolCallId patterns questions options allowedDecisions metadata context pushContent expiresAtMs nativeInputOnly approval approvalArguments approvalAccesses approvalReasons approvalEscalation approvalReview approvalSessionScope approvalCacheability approvalProposedRule risk detail")
	metadata := r["metadata"]
	if raw, ok := metadata.(string); ok {
		var decoded any
		if json.Unmarshal([]byte(raw), &decoded) == nil {
			metadata = decoded
		}
	}
	for key, source := range map[string]string{"approvalEscalation": "escalation", "approvalReview": "review"} {
		if _, exists := out[key]; !exists {
			v := obj(r["lookup"])[source]
			if v == nil {
				v = obj(metadata)[source]
			}
			if v != nil {
				out[key] = v
			}
		}
	}
	request := r["approvalRequest"]
	if request == nil {
		request = obj(metadata)["request"]
	}
	if request == nil {
		request = obj(r["lookup"])["request"]
	}
	if request == nil {
		request = r["request"]
	}
	if request != nil {
		view := nativePick(request, "command toolCallId cacheability proposedRule")
		if intent := obj(request)["intent"]; intent != nil {
			v := nativePick(intent, "toolName tool_name arguments accesses")
			if scope := obj(intent)["sessionScope"]; scope != nil {
				v["sessionScope"] = nativePick(scope, "description")
			}
			view["intent"] = v
		}
		if evaluation := obj(request)["evaluation"]; evaluation != nil {
			view["evaluation"] = nativePick(evaluation, "risk reasons")
		}
		out["approvalRequest"] = view
	}
	return out
}
func nativePendingApprovals(value any) []any {
	out := []any{}
	for _, row := range array(value) {
		out = append(out, nativePendingApproval(row))
	}
	return out
}
func nativeInlineApproval(props map[string]any, id, owner, turn string) map[string]any {
	raw := map[string]any{}
	for k, v := range props {
		if k != "sessionID" && k != "sessionId" {
			raw[k] = v
		}
	}
	raw["id"] = id
	raw["conversationId"] = owner
	raw["turnId"] = turn
	raw["interactionType"] = "approval"
	out := nativePendingApproval(raw)
	display := "approval approvalArguments approvalAccesses approvalReasons approvalEscalation approvalReview approvalSessionScope approvalCacheability approvalProposedRule risk detail"
	decode := func(v any) any {
		if raw, ok := v.(string); ok {
			var parsed any
			if json.Unmarshal([]byte(raw), &parsed) == nil {
				return parsed
			}
		}
		return v
	}
	metadata := nativePick(decode(out["metadata"]), "command permission toolCallId "+display)
	context := nativePick(decode(out["context"]), "command cwd filePath permission")
	extra := nativePick(obj(decode(out["context"]))["extra"], display)
	delete(out, "metadata")
	delete(out, "context")
	if len(metadata) > 0 {
		out["metadata"] = metadata
	}
	if len(extra) > 0 {
		context["extra"] = extra
	}
	if len(context) > 0 {
		out["context"] = context
	}
	encoded, e := json.Marshal(out)
	if e != nil || len(encoded) > 32768 {
		return nil
	}
	return out
}
func nativePublicRead(kind string, value any, params map[string]any) any {
	switch kind {
	case "catalogMetadata":
		out := []any{}
		for _, v := range array(value) {
			p := nativePick(v, "id slug catalogId envType envId")
			if kind := str(obj(v)["adapterType"], text(obj(v)["type"])); kind != "" {
				p["adapterType"] = kind
			}
			if v := obj(v)["routing"]; v != nil {
				p["routing"] = nativePick(v, "role mode primaryAgentId")
			}
			if v := obj(v)["features"]; v != nil {
				features := map[string]any{}
				for _, key := range strings.Fields("thinking approval steer fork") {
					if flag, ok := obj(v)[key].(bool); ok {
						features[key] = flag
					}
				}
				p["features"] = features
			}
			out = append(out, p)
		}
		return out
	case "agentRoutingConfig":
		return map[string]any{"primaryAgent": nativePick(obj(value)["primaryAgent"], "instanceId catalogId slug")}
	case "nativeAttachmentPreview":
		return nativePick(value, "attachmentId kind mime title text dataUrl localPath unavailableReason")
	case "pendingInteractionSnapshot":
		in := obj(value)
		out := nativePick(value, "conversationId ownerConversationId scope")
		if rows, ok := in["items"]; ok {
			out["items"] = nativePendingApprovals(rows)
		}
		if _, ok := value.([]any); ok {
			return nativePendingApprovals(value)
		}
		return out
	case "conversationHistorySnapshot":
		in := obj(value)
		raw := obj(in["session"])
		session := nativePick(raw, "readProjection groupActiveChildren coordinatorConversationId")
		if children, ok := raw["groupActiveChildren"]; ok {
			session["groupActiveChildren"] = nativeRows(children, "parentConversationId conversationRole conversationId turnId memberId label startedAt plan")
		}
		if raw["readProjection"] != nil {
			session["readProjection"] = nativePick(raw["readProjection"], "stale")
		}
		conversation := nativePick(raw["conversation"], "id name agentId createdAt updatedAt lastActivityAt conversationRole parentConversationId directory workspaceMode")
		extra := obj(raw["conversation"])["extra"]
		if encoded, ok := extra.(string); ok {
			var data any
			if decode([]byte(encoded), &data) == nil {
				extra = data
			}
		}
		if extra != nil {
			safe := nativePick(extra, "workspace workspaceMode")
			for _, key := range []string{"remoteWorkspace", "remoteWorkspaceSelection"} {
				if v := obj(extra)[key]; v != nil {
					safe[key] = nativePick(v, "workspaceRef displayPath")
				}
			}
			conversation["extra"] = safe
		}
		session["conversation"] = conversation
		turns := nativeRows(raw["turns"], "ID id ConversationID conversationId StartedAt startedAt Status status AgentID agentId EnvironmentType environmentType EnvironmentID environmentId FinishedAt finishedAt ResultJSON resultJson")
		if params["includeTurnResults"] == false {
			for _, v := range turns {
				delete(obj(v), "ResultJSON")
				delete(obj(v), "resultJson")
			}
		}
		session["turns"] = turns
		out := map[string]any{"session": session}
		for _, key := range []string{"artifacts", "fileSnapshots"} {
			if v, ok := in[key]; ok {
				rows := v
				if o := obj(v); o[key] != nil {
					rows = o[key]
				}
				fields := "id ID conversationId ConversationID turnId runId kind data createdAt status updatedAt"
				if key == "fileSnapshots" {
					fields = "id ID conversationId ConversationID filePath createdAt msgId toolCallId beforeHash afterHash beforeBlob afterBlob"
				}
				filtered := nativeRows(rows, fields)
				if _, ok := v.([]any); ok {
					out[key] = filtered
				} else {
					out[key] = map[string]any{key: filtered}
				}
			}
		}
		return out
	}
	return value
}
func nativePublicJSON(value any) bool {
	encoded, e := json.Marshal(value)
	return e == nil && len(encoded) <= 16*1024*1024
}
func optionalNativeNumber(value any) string {
	if value == nil {
		return ""
	}
	return number(value)
}
func nativeCompactMutation(rec operationRecord, value any) (any, error) {
	p := obj(value)
	bad := func() (any, error) { return nil, m.NewBusinessError("PROTOCOL_ERROR", "unknown") }
	want := rec.NativeExpected
	if !nativePublicJSON(value) {
		return bad()
	}
	switch rec.Method {
	case "gateway.saveArtifact":
		if text(p["id"]) != want["id"] || p["updatedAt"] == nil || int64Number(p["updatedAt"]) < 0 {
			return bad()
		}
		return nativePick(p, "id updatedAt"), nil
	case "gateway.deleteAttachment":
		if p["ok"] != true {
			return bad()
		}
		return map[string]any{"ok": true}, nil
	case "gateway.uploadAttachment":
		if text(p["conversationId"]) != rec.Conversation || text(p["id"]) == "" || p["createdAt"] == nil || p["updatedAt"] == nil || text(p["status"]) == "" || text(p["kind"]) == "" {
			return bad()
		}
		return nativePick(p, "id conversationId turnId kind source originalName mime size sha256 localPath workspacePath textCachePath previewText metadata retention status createdAt updatedAt"), nil
	case "gateway.stageAttachmentFromCloudFile":
		staged := obj(p["staged"])
		attachment := obj(staged["attachment"])
		if text(staged["draftId"]) != want["draftId"] || staged["status"] != "ready" || obj(p["transfer"])["state"] != "ready" || text(attachment["id"]) == "" || text(attachment["name"]) != want["fileName"] || number(attachment["size"]) != want["size"] {
			return bad()
		}
		return map[string]any{"staged": map[string]any{"draftId": staged["draftId"], "status": "ready", "source": staged["source"], "previewText": staged["previewText"], "attachment": nativePick(attachment, "id name mime size kind")}, "transfer": map[string]any{"state": "ready"}}, nil
	case "gateway.deleteSession":
		if text(p["conversationId"]) != rec.Conversation || p["deleted"] != true {
			return bad()
		}
		return map[string]any{"conversationId": rec.Conversation, "deleted": true}, nil
	case "gateway.forkSession", "gateway.promoteConversationToGroup":
		conversation := obj(p["conversation"])
		if len(conversation) == 0 {
			conversation = obj(obj(p["session"])["conversation"])
		}
		target := text(p["targetConversationId"])
		if target == "" {
			target = text(conversation["id"])
		}
		if target == "" || target == rec.Conversation || rec.Method == "gateway.forkSession" && target != want["targetConversationId"] {
			return bad()
		}
		return map[string]any{"conversationId": rec.Conversation, "targetConversationId": target, "created": p["created"], "idempotent": p["idempotent"]}, nil
	case "gateway.buildConversationContext":
		if text(p["conversation_id"]) != rec.Conversation || number(p["schema_version"]) != "1" || text(p["source_mode"]) != want["sourceMode"] || text(p["target_mode"]) != want["targetMode"] {
			return bad()
		}
		return map[string]any{"data": nativePick(p, "schema_version policy handoff_id summary_id conversation_id source_mode target_mode snapshot compressed_summary recent_items task_facts artifact_refs truncation content_hash recovery_attachments recovery trigger session_metadata invocation_context")}, nil
	}
	return bad()
}
func nativePublicResource(r m.NativeContractRequest, value any) (any, error) {
	if e := nativeResourceValid(r, value); e != nil {
		return nil, e
	}
	op := text(r.Params["operation"])
	p := obj(value)
	if len(p) == 0 {
		return nil, failure("PROTOCOL_ERROR")
	}
	if r.Kind == "remotePreview" {
		switch op {
		case "create", "manifest":
			out := nativePick(p, "previewSessionId kind mimeType sourceVersion size expiresAt entryPath")
			out["policy"] = nativePick(p["policy"], "sourceRead sourceRange derivedView derivedExport nativeOpen clipboard")
			if op == "manifest" && p["previewSessionId"] != r.Params["previewSessionId"] {
				return nil, failure("PROTOCOL_ERROR")
			}
			return out, nil
		case "read":
			out := nativePick(p, "bytes size status mimeType sourceVersion sourceVersionEvidence ownerPreviewSessionId ownerSourceSize")
			headerValues := map[string]any{}
			if headers, ok := p["headers"].(map[string]string); ok {
				for k, v := range headers {
					headerValues[k] = v
				}
			} else {
				headerValues = obj(p["headers"])
			}
			out["headers"] = nativePick(headerValues, "content-type content-range accept-ranges etag last-modified content-security-policy x-preview-source-version x-content-type-options referrer-policy")
			return out, nil
		case "touch":
			out := nativePick(p, "alive")
			if p["alive"] == true {
				q := r
				q.Params = map[string]any{"operation": "manifest", "previewSessionId": r.Params["previewSessionId"]}
				descriptor, e := nativePublicResource(q, p["descriptor"])
				if e != nil {
					return nil, e
				}
				out["descriptor"] = descriptor
			}
			return out, nil
		case "release":
			return nativePick(p, "released"), nil
		}
		return nil, failure("INVALID_ARGUMENT")
	}
	if op == "download" {
		return nativePick(p, "bytes size mimeType fileName"), nil
	}
	out := nativePick(p, "workspace relativePath query truncated kind size modifiedAt content dataUrl mimeType")
	if op == "tree" || op == "search" {
		count := 0
		var entries func(any, int) ([]any, error)
		entries = func(raw any, depth int) ([]any, error) {
			rows, ok := raw.([]any)
			if !ok || depth > 8 {
				return nil, failure("PROTOCOL_ERROR")
			}
			out := []any{}
			for _, v := range rows {
				count++
				if count > 5000 {
					return nil, failure("UNSUPPORTED")
				}
				entry := nativePick(v, "name relativePath kind size modifiedAt")
				if children, ok := obj(v)["children"]; ok {
					mapped, e := entries(children, depth+1)
					if e != nil {
						return nil, e
					}
					entry["children"] = mapped
				}
				out = append(out, entry)
			}
			return out, nil
		}
		mapped, e := entries(p["entries"], 0)
		if e != nil {
			return nil, e
		}
		out["entries"] = mapped
	}
	return out, nil
}
