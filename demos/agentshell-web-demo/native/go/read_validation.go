package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"reflect"
	"strconv"
	"strings"
)

func nativeReadOwner(r m.NativeContractRequest, value any) error {
	bad := func() error { return failure("PROTOCOL_ERROR") }
	p := obj(value)
	cid := r.ConversationID
	alias := func(row map[string]any, a, b string) (string, bool) {
		x, xa := row[a]
		y, ya := row[b]
		if xa && ya && !reflect.DeepEqual(x, y) {
			return "", false
		}
		if !xa {
			x = y
		}
		s, ok := x.(string)
		return s, ok && strings.TrimSpace(s) != "" && len(s) <= 256
	}
	rows := func(value any, owner bool) error {
		items, ok := value.([]any)
		if !ok || len(items) > 10000 {
			return bad()
		}
		seen := map[string]bool{}
		for _, v := range items {
			row, ok := v.(map[string]any)
			if !ok {
				return bad()
			}
			id, ok := alias(row, "id", "ID")
			if !ok || seen[id] {
				return bad()
			}
			for _, key := range strings.Fields("startedAt StartedAt finishedAt FinishedAt createdAt updatedAt") {
				if v, ok := row[key]; ok && v != nil {
					valid := nativeNumeric(v)
					if stamp, ok := v.(string); ok {
						n, e := strconv.ParseUint(stamp, 10, 64)
						valid = e == nil && n <= 9007199254740991 && strconv.FormatUint(n, 10) == stamp
					}
					if !valid {
						return bad()
					}
				}
			}
			seen[id] = true
			if e := nativeStrings(row, "ID id ConversationID conversationId kind status AgentID agentId EnvironmentType environmentType EnvironmentID environmentId Status ResultJSON resultJson turnId runId filePath msgId toolCallId beforeHash afterHash beforeBlob afterBlob", 16*1024*1024); e != nil {
				return e
			}
			if owner {
				c, ok := alias(row, "conversationId", "ConversationID")
				if !ok || c != cid {
					return bad()
				}
			}
		}
		return nil
	}
	switch r.Kind {
	case "conversationHistorySnapshot":
		session := obj(p["session"])
		if e := nativeStrings(obj(session["conversation"]), "id name agentId agentName conversationRole parentConversationId directory workspace workspaceMode", 8192); e != nil {
			return e
		}
		if obj(session["conversation"])["id"] != cid {
			return bad()
		}
		if session["readProjection"] != nil {
			return failure("SYNC_NOT_READY")
		}
		if e := rows(session["turns"], true); e != nil {
			return e
		}
		for _, key := range []string{"artifacts", "fileSnapshots"} {
			flag := "includeArtifacts"
			if key == "fileSnapshots" {
				flag = "includeFileSnapshots"
			}
			if r.Params[flag] != false {
				v := p[key]
				if _, ok := v.([]any); !ok {
					v = obj(v)[key]
				}
				if e := rows(v, true); e != nil {
					return e
				}
			}
		}
		if v := session["groupActiveChildren"]; v != nil {
			children, ok := v.([]any)
			if !ok || len(children) > 512 {
				return bad()
			}
			for _, v := range children {
				row := obj(v)
				if e := nativeStrings(row, "parentConversationId conversationRole conversationId turnId memberId label planUnavailable", 8192); e != nil {
					return e
				}
				if row["parentConversationId"] != cid || row["conversationRole"] != "child" || text(row["conversationId"]) == "" || row["conversationId"] == cid || text(row["turnId"]) == "" || text(row["memberId"]) == "" {
					return bad()
				}
			}
		}
	case "pendingInteractionSnapshot":
		items, ok := value.([]any)
		if !ok || len(items) > 512 {
			return bad()
		}
		if raw, _ := json.Marshal(items); len(raw) > 1048576 {
			return failure("UNSUPPORTED")
		}
		seen := map[string]bool{}
		for _, v := range items {
			row := obj(v)
			id := text(row["id"])
			if id == "" || len(id) > 256 || seen[id] || row["conversationId"] != cid || text(row["turnId"]) == "" {
				return bad()
			}
			for _, key := range []string{"sessionID", "sessionId"} {
				if row[key] != nil && row[key] != cid {
					return bad()
				}
			}
			if row["interactionType"] != "approval" && row["interactionType"] != "question" {
				return failure("UNSUPPORTED")
			}
			raw, _ := json.Marshal(row)
			if len(raw) > 32768 {
				return failure("UNSUPPORTED")
			}
			if e := nativeStrings(row, "id conversationId turnId interactionType title description permission cwd filePath toolCallId", 32768); e != nil {
				return e
			}
			seen[id] = true
		}
	case "agentRoutingConfig":
		return nativeStrings(obj(p["primaryAgent"]), "instanceId catalogId slug", 256)
	case "catalogMetadata":
		for _, v := range array(value) {
			row := obj(v)
			if e := nativeStrings(row, "id slug catalogId envType envId adapterType type", 256); e != nil {
				return e
			}
			if e := nativeStrings(obj(row["routing"]), "role mode primaryAgentId", 256); e != nil {
				return e
			}

		}
	case "nativeAttachmentPreview":
		if p["attachmentId"] != r.Params["attachmentId"] || p["readProjection"] != nil {
			return bad()
		}
		if raw, _ := json.Marshal(value); len(raw) > 15000000 {
			return failure("UNSUPPORTED")
		}
		for _, key := range []string{"kind", "mime", "title", "text", "dataUrl", "localPath", "unavailableReason"} {
			if p[key] != nil {
				if _, ok := p[key].(string); !ok {
					return bad()
				}
			}
		}
	}
	return nil
}
