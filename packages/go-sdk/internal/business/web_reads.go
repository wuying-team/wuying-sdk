package business

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"strconv"
	"strings"
)

func decimalHash(v any) string {
	b, _ := CanonicalJSON(v)
	h := sha256.Sum256(b)
	n, _ := strconv.ParseUint(hex.EncodeToString(h[:])[:15], 16, 64)
	return strconv.FormatUint(n, 10)
}
func ExecutionSnapshot(value any, r m.ConversationRef) (m.ActiveExecutionSnapshot, error) {
	out := m.ActiveExecutionSnapshot{Executions: []m.ActiveExecution{}}
	v := obj(value)
	c := obj(v["conversation"])
	if c["id"] != r.ConversationID {
		return out, failure("PROTOCOL_ERROR")
	}
	if obj(v["readProjection"])["stale"] == true || c["conversationRole"] != "primary" && c["conversationRole"] != "group" {
		return out, nil
	}
	add := func(owner, turn, member, role string) {
		b, _ := CanonicalJSON([]string{owner, turn})
		out.Executions = append(out.Executions, m.ActiveExecution{ConversationRef: r, ExecutionID: string(b), OwnerConversationID: owner, TurnID: turn, MemberID: member, Role: role, State: "active", Cancel: yes(), Revision: decimalHash([]string{owner, turn, role})})
	}
	for _, raw := range array(v["turns"]) {
		t := obj(raw)
		if str(t["ConversationID"], text(t["conversationId"])) == r.ConversationID && str(t["Status"], text(t["status"])) == "active" {
			if id := str(t["ID"], text(t["id"])); id != "" {
				add(r.ConversationID, id, "", "single")
			}
		}
	}
	for _, raw := range array(v["groupActiveChildren"]) {
		t := obj(raw)
		owner, turn, member := text(t["conversationId"]), text(t["turnId"]), text(t["memberId"])
		if t["parentConversationId"] != r.ConversationID || t["conversationRole"] != "child" || owner == "" || turn == "" || member == "" {
			continue
		}
		role := "participant"
		if owner == v["coordinatorConversationId"] {
			role = "coordinator"
		}
		add(owner, turn, member, role)
	}
	out.Complete = array(v["turns"]) != nil && (c["conversationRole"] == "primary" || array(v["groupActiveChildren"]) != nil)
	return out, nil
}
func ModelCatalog(value any) (m.AgentModelCatalog, error) {
	out := m.AgentModelCatalog{Models: []m.Model{}}
	v := obj(value)
	rows := array(v["models"])
	if rows == nil {
		return out, failure("PROTOCOL_ERROR")
	}
	rev := decimalHash(v)
	defaults := []string{}
	for _, raw := range rows {
		p := obj(raw)
		id := text(p["id"])
		if id == "" {
			return out, failure("PROTOCOL_ERROR")
		}
		item := m.Model{ModelID: id, Name: str(p["name"], id), Available: true, Revision: rev, ProviderName: text(p["provider"]), GroupName: text(p["groupName"]), Description: text(p["description"])}
		if b, ok := p["default"].(bool); ok {
			item.IsDefault = &b
			if b {
				defaults = append(defaults, id)
			}
		}
		if n, ok := p["sortOrder"].(float64); ok {
			item.SortOrder = &n
		} else if n, ok := p["sortOrder"].(json.Number); ok {
			v, err := n.Float64()
			if err == nil {
				item.SortOrder = &v
			}
		}
		if f := obj(p["features"]); len(f) > 0 {
			item.Features = map[string]bool{}
			for k, v := range f {
				if b, ok := v.(bool); ok {
					item.Features[k] = b
				}
			}
		}
		if th, ok := p["thinkingConfig"].(map[string]any); ok {
			t := &m.ThinkingConfig{Supported: th["supported"] == true, DefaultValue: text(th["defaultValue"]), Options: []m.Choice{}}
			if b, ok := th["required"].(bool); ok {
				t.Required = &b
			}
			for _, raw := range array(th["options"]) {
				o := obj(raw)
				a, aok := o["value"].(string)
				b, bok := o["label"].(string)
				if aok && bok {
					t.Options = append(t.Options, m.Choice{Value: a, Label: b})
				}
			}
			item.Thinking = t
		}
		if inputs := array(obj(p["config"])["input"]); inputs != nil {
			all := true
			for _, v := range inputs {
				if _, ok := v.(string); !ok {
					all = false
				}
			}
			if all {
				item.InputModalities = []string{}
				for _, v := range inputs {
					item.InputModalities = append(item.InputModalities, v.(string))
				}
			}
		}
		out.Models = append(out.Models, item)
	}
	if len(defaults) == 1 {
		out.DefaultModelID = defaults[0]
	}
	return out, nil
}

// RemoteRead permits only the same public Gateway queries as the JS integration.
func (s *Service) remoteRead(ctx context.Context, r m.ConversationRef, kind string, p map[string]any) (any, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return nil, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return nil, e
	}
	rpc := func(method string, p any) (any, error) {
		v, err := s.rpc(c, t, method, p, uuid.NewString())
		if err == nil && !s.targetCurrent(t) {
			err = failure("FORBIDDEN")
		}
		return v, err
	}
	switch kind {
	case "expertDirectory":
		return expertDirectory(r.RuntimeID, text(p["primaryAgentId"]), rpc)
	case "conversationSummary":
		value, err := rpc("gateway.getSession", map[string]any{"conversationId": r.ConversationID, "projectionOnly": true})
		if err != nil {
			return nil, err
		}
		v := obj(obj(value)["conversation"])
		if v["id"] != r.ConversationID {
			return nil, failure("PROTOCOL_ERROR")
		}
		return s.summaryConversation(c, r.RuntimeID, v)
	case "sidebarGroups", "sidebarRows":
		return s.summarySidebar(c, t, kind, p, rpc)
	case "messageFiles":
		return rpc("gateway.readMessageFiles", p)
	case "storageContext", "imGroup.prepare", "imGroup.attach", "imGroup.query":
		methods := map[string]string{"storageContext": "gateway.getConversationStorageContext", "imGroup.prepare": "gateway.prepareConversationAttachmentTarget", "imGroup.attach": "gateway.attachImGroupFile", "imGroup.query": "gateway.getImGroupAttachmentOperation"}
		method := methods[kind]
		caps, err := rpc("initialize", map[string]any{"protocol": "agui"})
		if err != nil {
			return nil, err
		}
		advertised := array(obj(caps)["methods"])
		if advertised == nil {
			return nil, failure("PROTOCOL_ERROR")
		}
		found := false
		for _, v := range advertised {
			if v == method {
				found = true
			}
		}
		if !found {
			return nil, failure("UNSUPPORTED")
		}

		if err = c.Err(); err != nil {
			return nil, contextError(err, false)
		}
		write := kind == "imGroup.prepare" || kind == "imGroup.attach"
		if write {
			if err = s.admitConversation(t, r.ConversationID); err != nil {
				return nil, err
			}
		}
		value, err := s.rpc(c, t, method, p, uuid.NewString())
		if err != nil {
			return nil, attachmentTransportOutcome(err, write)
		}
		if !s.targetCurrent(t) {
			return nil, AttachmentOutcome(failure("FORBIDDEN"), write)
		}
		if kind == "imGroup.attach" || kind == "imGroup.query" {
			if obj(value)["operationId"] != p["operationId"] {
				return nil, AttachmentOutcome(failure("PROTOCOL_ERROR"), write)
			}
			if err = s.rememberIMGroupAttachment(t, r, value); err != nil {
				return nil, AttachmentOutcome(err, write)
			}
		}
		return value, nil

	case "workspaces":
		q := map[string]any{}
		if p["parentRef"] != "" && p["parentRef"] != nil {
			q["parentRef"] = p["parentRef"]
		}
		return rpc("gateway.listWorkspaces", q)
	case "modelCatalog":
		return rpc("gateway.listAgentModels", map[string]any{"agentId": p["agentId"]})
	case "executions", "members":
		value, err := rpc("gateway.getSession", map[string]any{"conversationId": r.ConversationID, "projectionOnly": true})
		if err != nil {
			return nil, err
		}
		if kind == "executions" {
			return ExecutionSnapshot(value, r)
		}
		return MemberSnapshot(value, r, s.targetAgents(t))
	case "draft.list", "draft.preview":
		value, err := rpc("gateway.listDraftAttachments", map[string]any{"draftId": p["draftId"]})
		if err != nil {
			return nil, err
		}
		v := obj(value)
		items := array(v["items"])
		if v["draftId"] != p["draftId"] || items == nil || len(items) > 2048 {
			return nil, failure("PROTOCOL_ERROR")
		}
		if kind == "draft.list" {
			return value, nil
		}
		found := false
		for _, raw := range items {
			o := obj(raw)
			if o["draftId"] == p["draftId"] && obj(o["attachment"])["id"] == p["attachmentId"] {
				found = true
			}
		}
		if !found {
			return nil, failure("NOT_FOUND")
		}
		value, err = rpc("gateway.getAttachment", map[string]any{"attachmentId": p["attachmentId"]})
		if err != nil {
			return nil, err
		}
		b, _ := json.Marshal(value)
		if len(b) > 15000000 {
			return nil, failure("UNSUPPORTED")
		}
		return value, nil
	case "experts":
		value, err := rpc("gateway.listDirectoryAgents", map[string]any{})
		if err != nil {
			return nil, err
		}
		rows := array(value)
		if rows == nil {
			return nil, failure("PROTOCOL_ERROR")
		}
		var primary map[string]any
		for _, v := range rows {
			if obj(v)["id"] == p["primaryAgentId"] {
				primary = obj(v)
			}
		}
		if primary == nil {
			return nil, failure("NOT_FOUND")
		}
		profiles := []map[string]any{}
		ids := []string{}
		seen := map[string]bool{}
		for _, v := range rows {
			a := obj(v)
			if text(a["subAgentId"]) == "" {
				continue
			}
			match := true
			for _, k := range []string{"catalogId", "envType", "envId", "adapterType"} {
				if a[k] != primary[k] {
					match = false
				}
			}
			if match {
				profiles = append(profiles, a)
				id := text(a["subAgentId"])
				if !seen[id] {
					ids = append(ids, id)
					seen[id] = true
				}
			}
		}
		if len(profiles) > 128 {
			return nil, failure("UNSUPPORTED")
		}
		value, err = rpc("gateway.listDirectoryAgents", map[string]any{"profileResolution": map[string]any{"primaryAgentId": p["primaryAgentId"], "subAgentIds": ids}})
		if err != nil {
			return nil, err
		}
		v := obj(value)
		if v["primaryAgentId"] != p["primaryAgentId"] || array(v["profiles"]) == nil {
			return nil, failure("PROTOCOL_ERROR")
		}
		out := []m.Expert{}
		for _, raw := range array(v["profiles"]) {
			q := obj(raw)
			name := text(q["subAgentId"])
			matches := []map[string]any{}
			for _, a := range profiles {
				if a["subAgentId"] == q["subAgentId"] && a["id"] == q["agentId"] {
					matches = append(matches, a)
				}
			}
			if len(matches) == 1 {
				name = str(matches[0]["name"], name)
			}
			x := m.Expert{AgentRef: m.AgentRef{RuntimeRef: r.RuntimeRef, AgentID: text(q["agentId"])}, ExpertID: text(q["subAgentId"]), Name: name, PrimaryAgentID: text(p["primaryAgentId"]), Status: text(q["status"])}
			cap := m.Capability{Supported: x.Status == "available"}
			if !cap.Supported {
				cap.ReasonCode = "PROFILE_" + strings.ToUpper(x.Status)
			}
			x.Capabilities.PrivateChat = cap
			x.Capabilities.GroupMember = cap
			out = append(out, x)
		}
		return out, nil
	case "composer":
		return s.composer(c, r, p, rpc)
	case "presentation":
		view, err := s.ConversationView(c, r.RuntimeID, r.ConversationID)
		if err != nil {
			return nil, err
		}
		var message *m.Message
		for i := range view.Messages {
			x := &view.Messages[i]
			if x.ConversationID == r.ConversationID && x.MessageID == p["messageId"] {
				message = x
			}
		}
		if message == nil {
			return nil, failure("SYNC_NOT_READY")
		}
		detail, err := rpc("gateway.getTurnDetail", map[string]any{"groupConversationId": r.ConversationID, "messageId": p["messageId"]})
		if err != nil {
			return nil, err
		}
		b, _ := json.Marshal(detail)
		if len(b) > 2097152 {
			return nil, failure("UNSUPPORTED")
		}
		return BuildPresentation(*message, obj(detail), true, false)
	}
	return nil, failure("UNSUPPORTED")
}
func MemberSnapshot(value any, r m.ConversationRef, agents []any) (m.MemberSnapshot, error) {
	out := m.MemberSnapshot{Members: []m.Member{}}
	v := obj(value)
	c := obj(v["conversation"])
	rows := array(v["members"])
	if c["id"] != r.ConversationID || c["conversationRole"] != "group" || rows == nil {
		return out, failure("UNSUPPORTED")
	}
	stale := obj(v["readProjection"])["stale"] == true
	for _, raw := range rows {
		p := obj(raw)
		if number(p["removedAt"]) != "0" || p["status"] == "removed" {
			continue
		}
		agent := map[string]any{}
		count := 0
		for _, raw := range agents {
			a := obj(raw)
			if a["id"] == p["agentId"] {
				agent = a
				count++
			}
		}
		if count != 1 {
			agent = map[string]any{}
		}
		coordinator := p["role"] == "primary_receiver"
		editable := str(p["adapterType"], str(agent["type"], text(agent["adapterType"]))) == "acp" && text(p["subAgentId"]) == "" && text(agent["subAgentId"]) == ""
		reason := "PROFILE_OWNS_CONFIGURATION"
		if coordinator {
			reason = "COORDINATOR_IDENTITY"
		}
		if stale {
			reason = "STALE_READ"
		}
		cap := func(ok bool) m.Capability {
			if !stale && ok {
				return yes()
			}
			return m.Capability{ReasonCode: reason}
		}
		role := "participant"
		if coordinator {
			role = "coordinator"
		}
		status := text(p["status"])
		if status != "active" && status != "muted" && status != "suspended" {
			status = "active"
		}
		x := m.Member{MemberID: text(p["id"]), Actor: m.Actor{Kind: "agent", RuntimeID: r.RuntimeID, AgentID: text(p["agentId"])}, DisplayName: str(p["identityName"], str(agent["name"], text(p["id"]))), Role: role, Status: status, ModelID: text(p["model"]), Revision: number(p["updatedAt"]), Capabilities: &m.MemberCapabilities{EditName: cap(editable && !coordinator), EditModel: cap(editable || coordinator), EditResponsibility: cap(editable && !coordinator), Remove: cap(!coordinator)}}
		if !stale && c["groupConfigRevision"] != nil {
			x.WriteVersion = number(c["groupConfigRevision"])
		}
		x.Configuration = &m.MemberConfiguration{Desired: m.MemberSettings{ModelID: x.ModelID, Responsibility: &m.ResponsibilityPatch{Mode: "inherit"}}, Application: "unknown"}
		card := obj(p["agentCard"])
		if str, ok := p["agentCard"].(string); ok {
			_ = decode([]byte(str), &card)
		}
		description := text(card["description"])
		source := "profile"
		if coordinator || editable {
			source = "none"
		}
		if description != "" {
			source = "group"
			x.Configuration.Desired.Responsibility = &m.ResponsibilityPatch{Mode: "override", Text: description}
		}
		x.Configuration.Responsibility.Source = source
		x.Configuration.Responsibility.Text = description
		out.Members = append(out.Members, x)
	}
	out.Complete = !stale
	if !stale {
		n := len(out.Members)
		out.KnownTotal = &n
	}
	return out, nil
}
func (s *Service) composer(ctx context.Context, r m.ConversationRef, p map[string]any, rpc func(string, any) (any, error)) (any, error) {
	view, e := s.ConversationView(ctx, r.RuntimeID, r.ConversationID)
	if e != nil {
		return nil, e
	}
	var conv *m.Conversation
	for i := range view.Conversations {
		if view.Conversations[i].ConversationID == r.ConversationID {
			conv = &view.Conversations[i]
		}
	}
	if conv == nil {
		return nil, failure("SYNC_NOT_READY")
	}
	raw, e := rpc("gateway.getSession", map[string]any{"conversationId": r.ConversationID, "projectionOnly": false})
	if e != nil {
		return nil, e
	}
	session := obj(raw)
	members := array(session["members"])
	var member, coordinator map[string]any
	for _, raw := range members {
		x := obj(raw)
		if x["id"] == p["memberId"] {
			member = x
		}
		if x["role"] == "primary_receiver" || x["role"] == "coordinator" || x["memberRole"] == "primary_receiver" {
			coordinator = x
		}
	}
	if text(p["memberId"]) != "" && member == nil {
		return nil, failure("NOT_FOUND")
	}
	agent := str(member["agentId"], str(coordinator["agentId"], text(obj(session["conversation"])["agentId"])))
	if agent == "" {
		return nil, failure("SYNC_NOT_READY")
	}
	raw, e = rpc("gateway.listAgentModels", map[string]any{"agentId": agent})
	if e != nil {
		return nil, e
	}
	models := obj(raw)
	catalog, e := ModelCatalog(models)
	if e != nil {
		return nil, e
	}
	cfg := obj(session["sessionConfig"])
	selected := str(member["model"], text(cfg["model"]))
	var current *m.Model
	for i := range catalog.Models {
		if catalog.Models[i].ModelID == selected {
			current = &catalog.Models[i]
		}
	}
	if current == nil {
		for i := range catalog.Models {
			if catalog.Models[i].ModelID == catalog.DefaultModelID {
				current = &catalog.Models[i]
			}
		}
	}
	no := m.Capability{ReasonCode: "REMOTE_CAPABILITY_NOT_EXPOSED"}
	caps := map[string]m.Capability{}
	for _, k := range []string{"thinking", "steer", "skills", "tools", "knowledge", "draftAttachments", "voice", "hostPlugins"} {
		caps[k] = no
	}
	caps["send"] = conv.Capabilities.Send
	if obj(models["features"])["thinking"] == true && current != nil && current.Thinking != nil && current.Thinking.Supported {
		caps["thinking"] = yes()
	}
	if obj(models["features"])["steer"] == true {
		caps["steer"] = yes()
	}
	raw, e = rpc("gateway.listDraftAttachments", map[string]any{"draftId": "sdk-capability-probe-" + uuid.NewString()})
	if e == nil {
		v := obj(raw)
		if array(v["items"]) == nil {
			return nil, failure("PROTOCOL_ERROR")
		}
		b, ok := v["remoteUploadSupported"].(bool)
		if !ok {
			return nil, failure("PROTOCOL_ERROR")
		}
		caps["draftAttachments"] = m.Capability{Supported: b}
		if !b {
			caps["draftAttachments"] = m.Capability{ReasonCode: "REMOTE_UPLOAD_NOT_CONFIGURED"}
		}
	} else {
		b, ok := e.(*m.BusinessError)
		if !ok || b.Code != "UNSUPPORTED" {
			return nil, e
		}
	}
	out := m.ComposerCapabilities{ConversationRef: r, AgentID: agent, MemberID: text(p["memberId"]), Capabilities: caps, ConfigOptions: []m.ComposerOption{}, Revision: conv.Revision}
	for _, key := range []string{"model", "runtime.thinkingLevel", "runtime.permissionPreset"} {
		if v, ok := cfg[key].(string); ok {
			o := m.ComposerOption{OptionID: key, Name: key, Type: "string", Value: v}
			if key == "runtime.thinkingLevel" && current != nil && current.Thinking != nil {
				o.Options = current.Thinking.Options
			}
			out.ConfigOptions = append(out.ConfigOptions, o)
		}
	}
	out.Attachments.MaxFileBytes = "10485760"
	out.Attachments.Coverage = m.Coverage{State: "partial", ReasonCode: "RECIPIENT_LIMITS_NOT_DECLARED"}
	return out, nil
}
