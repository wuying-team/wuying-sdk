package business

import (
	"crypto/sha256"
	"encoding/hex"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strconv"
	"strings"
)

func looseObject(v any) map[string]any {
	if s, ok := v.(string); ok {
		var p map[string]any
		if decode([]byte(s), &p) == nil {
			return p
		}
		return map[string]any{}
	}
	return obj(v)
}
func optionalInt(v any) string {
	if v == nil {
		return ""
	}
	s, e := uintText(v)
	if e != nil {
		return ""
	}
	return s
}
func Timing(data map[string]any) *m.ExecutionTiming {
	p := data
	if t, ok := data["time"].(map[string]any); ok {
		p = t
	}
	start, end := optionalInt(p["start"]), optionalInt(p["end"])
	if start == "" {
		start = optionalInt(p["startedAt"])
	}
	if end == "" {
		end = optionalInt(p["finishedAt"])
	}
	duration := optionalInt(p["durationMs"])
	if duration == "" && start != "" && end != "" && compare(end, start) >= 0 {
		a, _ := strconv.ParseUint(start, 10, 64)
		b, _ := strconv.ParseUint(end, 10, 64)
		duration = strconv.FormatUint(b-a, 10)
	}
	if start == "" && end == "" && duration == "" {
		return nil
	}
	return &m.ExecutionTiming{StartedAt: start, FinishedAt: end, DurationMS: duration}
}

// BuildPresentation consumes only an authorized, anchored, customer-visible span.
func BuildPresentation(message m.Message, detail map[string]any, complete, redacted bool) (m.MessagePresentation, error) {
	out := m.MessagePresentation{}
	rows := array(detail["items"])
	if message.MessageID == "" || message.TurnID == "" || detail["messageId"] != message.MessageID || detail["turnId"] != message.TurnID || rows == nil {
		return out, failure("PROTOCOL_ERROR")
	}
	items := []map[string]any{}
	for _, raw := range rows {
		p := obj(raw)
		if p["turnId"] != detail["turnId"] || p["conversationId"] != detail["conversationId"] || p["visibility"] != "customer_visible" {
			continue
		}
		if _, e := uintText(p["position"]); e != nil {
			return out, failure("PROTOCOL_ERROR")
		}
		items = append(items, p)
		if looseObject(p["data"])["contentRedacted"] == true {
			redacted = true
		}
	}
	sort.Slice(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if c := compare(number(a["position"]), number(b["position"])); c != 0 {
			return c < 0
		}
		return text(a["id"]) < text(b["id"])
	})
	answer := -1
	if !redacted {
		for i, p := range items {
			if p["kind"] == "assistant_message" && len(Blocks(p["data"])) > 0 {
				answer = i
			}
		}
	}
	blocks := message.Blocks
	ids := []string{}
	if answer >= 0 {
		blocks = Blocks(items[answer]["data"])
		ids = append(ids, text(items[answer]["id"]))
	}
	state := "unknown"
	if answer >= 0 {
		state = "partial"
		if message.State == "completed" {
			state = "final"
		}
	} else if complete && len(blocks) == 0 {
		state = "none"
	}
	coverage := m.Coverage{State: "partial", ReasonCode: "SOURCE_COVERAGE_NOT_PROVEN"}
	if complete {
		coverage = m.Coverage{State: "complete"}
	}
	if redacted {
		state = "none"
		blocks = []m.Block{}
		message.Blocks = []m.Block{}
		coverage = m.Coverage{State: "partial", ReasonCode: "CONTENT_REDACTED"}
	}
	out = m.MessagePresentation{SchemaVersion: "1", Message: message, Timing: message.Timing, Answer: m.PresentationAnswer{State: state, ItemIDs: ids, Blocks: blocks, Coverage: coverage}, Process: m.PresentationProcess{Items: []m.PresentationItem{}, Coverage: coverage}}
	b, _ := CanonicalJSON([]any{message.Revision, detail})
	sum := sha256.Sum256(b)
	out.SnapshotRevision = hex.EncodeToString(sum[:])
	if redacted {
		return out, nil
	}
	for i, p := range items {
		if i == answer || p["kind"] == "user_message" {
			continue
		}
		d := looseObject(p["data"])
		tool := map[string]any{}
		for k, v := range d {
			tool[k] = v
		}
		part := obj(d["part"])
		for k, v := range part {
			tool[k] = v
		}
		ts := obj(tool["state"])
		kind := text(p["kind"])
		payload := m.ProcessPayload{}
		switch kind {
		case "reasoning":
			payload.Kind = "reasoning"
			payload.Text = reasoningText(d)
			if _, ok := d["text"].(string); ok {
				payload.SetText(payload.Text)
			} else if _, ok := d["content"].(string); ok {
				payload.SetText(payload.Text)
			} else if array(d["content"]) != nil {
				payload.SetText(payload.Text)
			}
		case "tool_call":
			payload.Kind = "tool"
			payload.Name = str(tool["tool"], str(tool["name"], str(tool["toolName"], text(tool["toolCallName"]))))
			payload.Input = tool["input"]
			if v, ok := ts["input"]; ok {
				payload.Input = v
			}
			payload.Output = tool["output"]
			if payload.Output == nil {
				payload.Output = tool["result"]
			}
			if payload.Output == nil && tool["type"] == "TOOL_CALL_RESULT" {
				payload.Output = tool["content"]
			}
			if v, ok := ts["output"]; ok {
				payload.Output = v
			}
			payload.Error = tool["error"]
			if v, ok := ts["error"]; ok {
				payload.Error = v
			}
		case "assistant_message", "interjection":
			payload.Kind = "progress_text"
			payload.Blocks = Blocks(d)
		case "interaction_card":
			payload.Kind = "interaction"
			payload.InteractionID = text(d["id"])
		case "error":
			payload.Kind = "error"
			payload.Text = str(d["message"], text(d["text"]))
		case "artifact", "file_change":
			payload.Kind = kind
			payload.Text = text(d["text"])
		default:
			continue
		}
		status := str(p["status"], text(ts["status"]))
		if status == "streaming" {
			status = "running"
		}
		if status == "error" {
			status = "failed"
		}
		switch status {
		case "pending", "running", "completed", "failed", "cancelled", "interrupted":
		default:
			status = "unknown"
		}
		revision := optionalInt(p["updatedAt"])
		if revision == "" {
			revision = message.Revision
		}
		timing := Timing(d)
		if kind == "tool_call" {
			for k, v := range ts {
				tool[k] = v
			}
			timing = Timing(tool)
		}
		out.Process.Items = append(out.Process.Items, m.PresentationItem{ItemID: text(p["id"]), MessageID: message.MessageID, TurnID: message.TurnID, MemberID: message.Sender.MemberID, ToolCallID: str(d["toolCallId"], text(part["callID"])), Order: number(p["position"]), Revision: revision, State: status, Kind: payload.Kind, Payload: payload, Timing: timing})
	}
	return out, nil
}
func enrichWebProjection(runtime string, raw []entry, v *View) {
	// 页面详情与消息共用本次归档快照的身份索引，避免每条消息全扫历史或同 ID 跨会话串项。
	type projectionKey struct{ conversation, id string }
	bubbles := map[projectionKey][]entry{}
	itemsByTurn := map[projectionKey][]entry{}
	for _, x := range raw {
		conversation, conversationOK := x.p["conversation_id"].(string)
		if x.row.DataType == "conversation_message" {
			if id, ok := x.p["id"].(string); ok && conversationOK {
				key := projectionKey{conversation, id}
				bubbles[key] = append(bubbles[key], x)
			}
		}
		if x.row.Source == "store" && isItem(x.row.DataType) && conversationOK {
			if turn, ok := x.p["turn_id"].(string); ok {
				key := projectionKey{conversation, turn}
				itemsByTurn[key] = append(itemsByTurn[key], x)
			}
		}
	}

	for i := range v.Conversations {
		c := &v.Conversations[i]
		for _, x := range raw {
			p := x.p
			if x.row.DataType != "conversation" || p["conversation_id"] != c.ConversationID {
				continue
			}
			extra := looseObject(p["extra"])
			kind := text(p["conversation_kind"])
			if kind != "standard" && kind != "cron" && kind != "voice_call" {
				kind = "unknown"
			}
			id := str(p["id"], c.ConversationID)
			origin := text(p["origin_type"])
			visible := kind == "standard" && text(p["parent_conversation_id"]) == "" && origin != "cron" && origin != "digital_avatar" && origin != "graph-event" && origin != "daily-summary" && extra["voiceCallConversation"] != true && extra["voiceTaskChild"] != true && number(extra["voiceTaskChild"]) != "1" && !strings.HasPrefix(id, "mindinsight-graph-events-") && !strings.HasPrefix(id, "mindinsight-daily-summary-")
			if _, ok := extra["senseTraceId"].(string); ok {
				visible = false
			}
			c.Presentation = &m.ConversationPresentation{Kind: kind, VisibleInSidebar: visible, EnvironmentID: text(p["environment_id"]), PinOrder: optionalInt(p["pinned_order"]), PinnedAt: optionalInt(p["pinned_at"])}
			if p["last_activity_at"] == nil {
				c.LastActivityAt = number(p["updated_at"])
			}
			c.Archived = c.Archived || p["archived"] == true || extra["archived"] == true || number(extra["archived"]) == "1"
			no := m.Capability{ReasonCode: "AG_CONTRACT_PENDING"}
			if !c.Capabilities.Configure.Supported {
				c.Capabilities.Configure = no
			}
			if !c.Capabilities.Members.Supported {
				c.Capabilities.Members = no
			}
			c.Header = &m.ConversationHeaderMetadata{Actions: m.HeaderActions{Pin: yes(), Rename: yes(), Archive: yes(), CopyWorkspace: m.Capability{ReasonCode: "WORKSPACE_UNAVAILABLE"}}}
			if kind == "cron" || origin == "cron" {
				c.Header.Actions.Archive = m.Capability{ReasonCode: "SCHEDULED_CONVERSATION"}
			}
			path := text(p["directory"])
			if strings.TrimSpace(path) == "" {
				path = text(obj(extra["remoteWorkspace"])["displayPath"])
			}
			if strings.TrimSpace(path) == "" {
				path = text(extra["workspace"])
			}
			if strings.TrimSpace(path) != "" {
				c.Header.Workspace = &m.WorkspaceDisplay{DisplayPath: path, CopyPath: path, Platform: "unknown"}
				c.Header.Actions.CopyWorkspace = yes()
			}
		}
	}
	for _, x := range raw {
		p := x.p
		if x.row.Source != "store" || x.row.DataType != "conversation_member" {
			continue
		}
		root := str(p["root_conversation_id"], str(x.row.RootConversationID, text(p["conversation_id"])))
		members := v.Members[root]
		for i := range members {
			mbr := &members[i]
			if mbr.MemberID != p["member_id"] {
				continue
			}
			cfg := &m.MemberConfiguration{Application: "unknown", Desired: m.MemberSettings{ModelID: mbr.ModelID, Responsibility: &m.ResponsibilityPatch{Mode: "inherit"}}}
			cfg.Responsibility.Source = "none"
			description := text(looseObject(p["agent_card"])["description"])
			if strings.TrimSpace(description) != "" {
				cfg.Responsibility.Source = "group"
				cfg.Responsibility.Text = description
				cfg.Desired.Responsibility = &m.ResponsibilityPatch{Mode: "override", Text: description}
			}
			mbr.Configuration = cfg
		}
		v.Members[root] = members
	}
	for i := range v.Messages {
		msg := &v.Messages[i]
		for _, x := range bubbles[projectionKey{msg.ConversationID, msg.MessageID}] {
			p := x.p
			started, ended := number(p["display_started_at"]), number(p["display_ended_at"])
			times := map[string]any{}
			if started != "0" {
				times["startedAt"] = started
			}
			if ended != "0" {
				times["finishedAt"] = ended
			}
			msg.Timing = Timing(times)
			source := text(p["source_conversation_id"])
			candidates := itemsByTurn[projectionKey{source, msg.TurnID}]
			first, last := "", ""
			for _, q := range candidates {
				if q.row.Source == "store" && isItem(q.row.DataType) && q.p["conversation_id"] == source && q.p["turn_id"] == msg.TurnID {
					if q.p["msg_id"] == p["start_item_id"] {
						first = number(q.p["position"])
					}
					if q.p["msg_id"] == p["end_item_id"] {
						last = number(q.p["position"])
					}
				}
			}
			if first == "" || last == "" {
				continue
			}
			items := []any{}
			for _, q := range candidates {
				z := q.p
				if q.row.Source != "store" || !isItem(q.row.DataType) || z["conversation_id"] != source || z["turn_id"] != msg.TurnID || z["op"] == "delete" || number(z["deleted_at"]) != "0" || compare(number(z["position"]), first) < 0 || compare(number(z["position"]), last) > 0 {
					continue
				}
				kind := text(z["kind"])
				allowed := kind == "assistant_message" || kind == "reasoning" || kind == "tool_call" || kind == "error" || kind == "user_message"
				if kind == "interjection" {
					allowed = z["status"] == "pending" || looseObject(z["data_json"])["group_visible"] == true
				}
				if allowed {
					items = append(items, map[string]any{"id": z["msg_id"], "conversationId": source, "turnId": msg.TurnID, "position": z["position"], "kind": kind, "status": z["status"], "visibility": "customer_visible", "data": z["data_json"], "updatedAt": z["updated_at"]})
				}
			}
			presentation, e := BuildPresentation(*msg, map[string]any{"messageId": msg.MessageID, "turnId": msg.TurnID, "conversationId": source, "items": items}, false, looseObject(p["summary_output_json"])["contentRedacted"] == true)
			if e == nil {
				v.Presentations = append(v.Presentations, presentation)
			}
		}
	}
	for _, x := range raw {
		p := x.p
		if x.row.Source != "store" || x.row.DataType != "turn" || p["status"] != "active" {
			continue
		}
		owner, turn := text(p["conversation_id"]), text(p["turn_id"])
		root := str(p["root_conversation_id"], str(x.row.RootConversationID, owner))
		var member *m.Member
		seen := map[string]bool{}
		for _, msg := range v.Messages {
			if msg.ConversationID == root && msg.TurnID == turn && msg.Sender.MemberID != "" && msg.Sender.MemberID != "__user__" {
				seen[msg.Sender.MemberID] = true
			}
		}
		if len(seen) == 1 {
			for i := range v.Members[root] {
				q := &v.Members[root][i]
				if seen[q.MemberID] {
					member = q
				}
			}
		}
		role := "unknown"
		cap := m.Capability{ReasonCode: "EXECUTION_ROLE_UNKNOWN"}
		if owner == root {
			role = "single"
			cap = yes()
		} else if member != nil {
			role = member.Role
			for _, q := range raw {
				if q.row.DataType == "conversation" && q.p["conversation_id"] == owner && q.p["conversation_role"] == "child" {
					cap = yes()
				}
			}
		}
		b, _ := CanonicalJSON([]string{owner, turn})
		out := m.ActiveExecution{ConversationRef: ref(runtime, root), ExecutionID: string(b), OwnerConversationID: owner, TurnID: turn, Role: role, State: "active", Cancel: cap, Revision: decimalHash([]string{owner, turn, role})}
		if member != nil {
			out.MemberID = member.MemberID
		}
		v.Executions = append(v.Executions, out)
	}
	v.Activities = hubActivities(runtime, raw)
}
func enrichCatalog(v *View, runtime string, agents []any) {
	v.MemberCandidates = []m.MemberCandidate{}
	for _, raw := range agents {
		a := obj(raw)
		if env := text(a["envType"]); env != "" && env != "local" && text(a["envId"]) != "" && a["envId"] != runtime {
			continue
		}
		id := text(a["id"])
		adapter := str(a["type"], text(a["adapterType"]))
		primary := obj(a["routing"])["role"] == "primary"
		sub := text(a["subAgentId"])
		if id == "" || adapter == "gateway" || adapter == "hook" {
			continue
		}
		known := adapter == "acp" || sub != ""
		if known || primary {
			no := m.Capability{ReasonCode: "PROFILE_OWNS_CONFIGURATION"}
			edit := no
			if adapter == "acp" {
				edit = yes()
			}
			c := m.MemberCandidate{AgentRef: m.AgentRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, AgentID: id}, Add: m.Capability{ReasonCode: "COORDINATOR_ONLY"}, MultipleIdentities: m.Capability{ReasonCode: "SINGLE_PROFILE_IDENTITY"}}
			if known {
				c.Add = m.Capability{ReasonCode: "AGENT_UNAVAILABLE"}
				if a["enabled"] == true && a["available"] == true {
					c.Add = yes()
				}
			}
			if adapter == "acp" {
				c.MultipleIdentities = yes()
			}
			c.Configurable.DisplayName = edit
			c.Configurable.Model = edit
			c.Configurable.Responsibility = edit
			v.MemberCandidates = append(v.MemberCandidates, c)
		}
		if sub == "" && (a["bizType"] != "builtin" || primary) {
			for i := range v.Conversations {
				c := &v.Conversations[i]
				if c.AgentID == id && c.Presentation != nil {
					c.Presentation.ProductID = str(a["productId"], text(a["slug"]))
				}
			}
		}
	}
	for root, members := range v.Members {
		for i := range members {
			x := &members[i]
			no := m.Capability{ReasonCode: "CAPABILITY_NOT_SYNCHRONIZED"}
			edit := no
			for _, c := range v.MemberCandidates {
				if c.AgentID == x.Actor.AgentID {
					edit = c.Configurable.Responsibility
				}
			}
			x.Capabilities = &m.MemberCapabilities{EditName: edit, EditModel: edit, EditResponsibility: edit, Remove: yes()}
			if x.Role == "coordinator" {
				x.Capabilities.EditName = m.Capability{ReasonCode: "COORDINATOR_IDENTITY"}
				x.Capabilities.EditResponsibility = x.Capabilities.EditName
				x.Capabilities.Remove = x.Capabilities.EditName
				x.Capabilities.EditModel = yes()
			}
			if x.Status == "removed" {
				no = m.Capability{ReasonCode: "MEMBER_REMOVED"}
				x.Capabilities = &m.MemberCapabilities{EditName: no, EditModel: no, EditResponsibility: no, Remove: no}
			}
			if x.Configuration == nil {
				x.Configuration = &m.MemberConfiguration{Desired: m.MemberSettings{ModelID: x.ModelID, Responsibility: &m.ResponsibilityPatch{Mode: "inherit"}}, Application: "unknown"}
				x.Configuration.Responsibility.Source = "none"
			}
			if x.Role != "coordinator" && edit.ReasonCode == "PROFILE_OWNS_CONFIGURATION" && x.Configuration.Responsibility.Source != "group" {
				x.Configuration.Responsibility.Source = "profile"
			}
		}
		v.Members[root] = members
	}
}

// APP joins public reasoning content parts without inserting separators.
func reasoningText(d map[string]any) string {
	if v, ok := d["text"].(string); ok {
		return v
	}
	if v, ok := d["content"].(string); ok {
		return v
	}
	var b strings.Builder
	for _, p := range array(d["content"]) {
		if v, ok := p.(string); ok {
			b.WriteString(v)
		} else {
			b.WriteString(text(obj(p)["text"]))
		}
	}
	return b.String()
}
