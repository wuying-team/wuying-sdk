package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"sort"
	"strings"
)

type ConversationManager struct{ service servicePort }

func NewConversationManager(s *business.Service) *ConversationManager {
	return &ConversationManager{service: s}
}
func checkConfig(c m.ConversationSettings) error {
	if c.ThinkingLevel != nil && strings.TrimSpace(*c.ThinkingLevel) == "" {
		return invalid()
	}
	if c.PermissionPreset != nil {
		v := *c.PermissionPreset
		if v != "ask" && v != "approve-for-me" && v != "full-access" {
			return invalid()
		}
	}
	if c.ModelID != nil && strings.TrimSpace(*c.ModelID) == "" {
		return invalid()
	}
	return nil
}
func (a *ConversationManager) CreateConversation(ctx context.Context, r m.CreateRequest, options ...m.MutationOptions) (m.CreatedConversation, error) {
	opts, e := mutationOptions(options)
	if e != nil {
		return m.CreatedConversation{}, e
	}
	if r.RuntimeID == "" || strings.TrimSpace(r.Name) == "" || r.Mode != "single" && r.Mode != "group" {
		return m.CreatedConversation{}, invalid()
	}
	ref := m.ConversationRef{RuntimeRef: r.RuntimeRef, ConversationID: stableID(m.ConversationRef{RuntimeRef: r.RuntimeRef}, "create", opts)}
	raw, e := commandPrepared(ctx, a.service, ref, "gateway.newSession", r, opts, func(c context.Context) (any, error) { return a.prepareCreate(c, r, ref.ConversationID) })
	if e != nil {
		return m.CreatedConversation{}, e
	}
	keys := []string{}
	if r.Mode == "group" {
		for _, member := range r.Members {
			if member.ClientMemberKey != "" {
				keys = append(keys, member.ClientMemberKey)
			}
		}
	}
	return business.CreatedConversationResult(ref, keys, raw)
}
func (a *ConversationManager) prepareCreate(ctx context.Context, r m.CreateRequest, conversationID string) (map[string]any, error) {
	if r.RuntimeID == "" || strings.TrimSpace(r.Name) == "" || r.Mode != "single" && r.Mode != "group" {
		return nil, invalid()
	}
	if r.Config != nil {
		if e := checkConfig(*r.Config); e != nil {
			return nil, e
		}
	}
	if r.SubAgentID != "" && r.Mode != "single" || len(r.Members) > 128 {
		return nil, invalid()
	}
	if r.Mode == "group" && (len(r.Members) == 0 || r.Config != nil && r.Config.ModelID != nil) {
		if r.CoordinatorAgentID == "" {
			catalog, e := a.service.Agents(ctx, r.RuntimeID)
			if e != nil {
				return nil, e
			}
			candidates := []string{}
			for _, agent := range catalog.Data {
				if agent.Category == "primary" && agent.Enabled && agent.Availability == "available" {
					candidates = append(candidates, agent.AgentID)
				}
			}
			if len(candidates) != 1 {
				return nil, m.NewBusinessError("UNSUPPORTED", "not_started")
			}
			r.CoordinatorAgentID = candidates[0]
		}
		found := false
		for _, member := range r.Members {
			if member.AgentID == r.CoordinatorAgentID {
				found = true
			}
		}
		if !found {
			r.Members = append(append([]m.CreateMember{}, r.Members...), m.CreateMember{AgentID: r.CoordinatorAgentID})
		}
	}
	p := map[string]any{"schemaVersion": 1, "conversationId": conversationID, "title": r.Name, "conversationMode": r.Mode}
	if r.WorkspaceID != "" {
		p["workspaceSelection"] = map[string]any{"workspaceRef": r.WorkspaceID}
	}
	if r.Mode == "single" {
		if r.SubAgentID != "" {
			p["subAgentId"] = r.SubAgentID
		}
		if r.AgentID == "" || len(r.Members) > 0 || r.CoordinatorAgentID != "" {
			return nil, invalid()
		}
		p["agentId"] = r.AgentID
	} else {
		if len(r.Members) == 0 || r.AgentID != "" {
			return nil, invalid()
		}
		members := []map[string]any{}
		seen := map[string]bool{}
		for _, m := range r.Members {
			if m.AgentID == "" || m.ClientMemberKey != "" && seen[m.ClientMemberKey] || responsibility(m.Responsibility) != nil {
				return nil, invalid()
			}
			if m.ClientMemberKey != "" {
				seen[m.ClientMemberKey] = true
			}
			member := map[string]any{"agentId": m.AgentID}
			card := map[string]any{}
			if m.ClientMemberKey != "" {
				card["wuyingSdkClientMemberKey"] = m.ClientMemberKey
			}
			if m.Responsibility != nil {
				card["description"] = m.Responsibility.Text
			}
			member["agentCard"] = card
			if m.ModelID != "" {
				member["model"] = m.ModelID
			}
			if m.DisplayName != "" {
				member["identityName"] = m.DisplayName
			}
			if m.AgentID == r.CoordinatorAgentID && (len(r.Members) == 1 || r.Config != nil && r.Config.ModelID != nil) {
				if r.Config != nil && r.Config.ModelID != nil {
					member["model"] = *r.Config.ModelID
				}
				member["memberRole"] = "primary_receiver"
			}
			members = append(members, member)
		}
		group := map[string]any{"members": members}
		if r.CoordinatorAgentID != "" {
			group["coordinatorAgentId"] = r.CoordinatorAgentID
		}
		p["group"] = group
	}
	if r.Config != nil {
		cfg := []map[string]string{}
		if r.Config.ModelID != nil {
			cfg = append(cfg, map[string]string{"optionId": "model", "value": *r.Config.ModelID})
			if r.Mode == "single" {
				p["model"] = *r.Config.ModelID
			}
		}
		if r.Config.PermissionPreset != nil {
			cfg = append(cfg, map[string]string{"optionId": "runtime.permissionPreset", "value": *r.Config.PermissionPreset})
		}
		if r.Config.ThinkingLevel != nil {
			cfg = append(cfg, map[string]string{"optionId": "runtime.thinkingLevel", "value": *r.Config.ThinkingLevel})
		}
		if len(cfg) > 0 {
			p["config"] = cfg
		}
	}
	return p, nil
}
func (a *ConversationManager) readListConversations(ctx context.Context, r m.ConversationQuery) (m.Snapshot[m.Page[m.Conversation]], error) {
	out := m.Snapshot[m.Page[m.Conversation]]{}
	if (r.Pin != "" && r.Pin != "all" && r.Pin != "pinned" && r.Pin != "unpinned") || (r.Order != "" && r.Order != "activity" && r.Order != "pinned") || r.Archive != "" && r.Archive != "active" && r.Archive != "archived" && r.Archive != "all" {
		return out, invalid()
	}
	views := []business.View{}
	if r.RuntimeID != "" {
		v, e := a.service.View(ctx, r.RuntimeID)
		if e != nil {
			return out, e
		}
		views = append(views, v)
	} else {
		v, e := a.service.AccountViews(ctx)
		if e != nil {
			return out, e
		}
		views = v
	}
	values := []m.Conversation{}
	version := ""
	projection := m.Projection{Phase: "stale", Coverage: "partial", ViewVersion: "0", StatusVersion: "0", Generation: "account"}
	for _, v := range views {
		projection = v.Projection
		version += v.Projection.Generation + ":" + v.Projection.ViewVersion + ";"
		for _, c := range v.Conversations {
			if r.AgentID != "" && c.AgentID != r.AgentID {
				found := false
				for _, member := range v.Members[c.ConversationID] {
					if member.Actor.Kind == "agent" && member.Actor.AgentID == r.AgentID {
						found = true
					}
				}
				if !found {
					continue
				}
			}
			if r.Pin != "" && r.Pin != "all" && c.Pinned != (r.Pin == "pinned") {
				continue
			}
			if r.Search != "" && !strings.Contains(strings.ToLower(c.Name), strings.ToLower(r.Search)) {
				continue
			}
			if r.Archive != "all" && c.Archived != (r.Archive == "archived") {
				continue
			}
			values = append(values, c)
		}
	}
	sort.Slice(values, func(i, j int) bool {
		if r.Order == "pinned" {
			a, b := values[i], values[j]
			if a.Pinned != b.Pinned {
				return a.Pinned
			}
			pa, pb := "18446744073709551615", "18446744073709551615"
			if a.Presentation != nil && a.Presentation.PinOrder != "" {
				pa = a.Presentation.PinOrder
			}
			if b.Presentation != nil && b.Presentation.PinOrder != "" {
				pb = b.Presentation.PinOrder
			}
			if pa != pb {
				return compareInt(pa, pb) < 0
			}
		}
		if values[i].LastActivityAt != values[j].LastActivityAt {
			return compareInt(values[i].LastActivityAt, values[j].LastActivityAt) > 0
		}
		return values[i].RuntimeID+values[i].ConversationID < values[j].RuntimeID+values[j].ConversationID
	})
	if r.RuntimeID == "" {
		projection.Phase = "stale"
		projection.Coverage = "partial"
	}
	page, e := paginate(values, "conversations", opaqueJSON([]string{r.RuntimeID, r.Search, r.Archive, r.AgentID, r.Pin, r.Order}), version, r.Cursor, r.Limit)
	return m.Snapshot[m.Page[m.Conversation]]{Data: page, Projection: projection}, e
}
func (a *ConversationManager) GetConversation(ctx context.Context, r m.ConversationRef, options ...m.ReadOptions) (m.Snapshot[*m.Conversation], error) {
	if len(options) > 1 {
		return m.Snapshot[*m.Conversation]{}, invalid()
	}
	consistency := "cache"
	if len(options) == 1 && options[0].Consistency != "" {
		consistency = options[0].Consistency
	}
	if consistency != "cache" && consistency != "refresh" {
		return m.Snapshot[*m.Conversation]{}, invalid()
	}
	if consistency == "refresh" {
		v, e := a.readConversationFromServer(ctx, r)
		if e != nil {
			return m.Snapshot[*m.Conversation]{}, e
		}
		return m.Snapshot[*m.Conversation]{Data: &v.Data, Projection: v.Projection}, nil
	}

	if !validRef(r) {
		return m.Snapshot[*m.Conversation]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[*m.Conversation]{}, e
	}
	for _, c := range v.Conversations {
		if c.ConversationID == r.ConversationID {
			return snapshot(v, &c), nil
		}
	}
	return snapshot[*m.Conversation](v, nil), nil
}
func (a *ConversationManager) GetConversationConfig(ctx context.Context, r m.ConversationRef) (m.Snapshot[m.EffectiveConfig], error) {
	if !validRef(r) {
		return m.Snapshot[m.EffectiveConfig]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[m.EffectiveConfig]{}, e
	}
	c, ok := v.Configs[r.ConversationID]
	if !ok {
		return snapshot(v, c), m.NewBusinessError("SYNC_NOT_READY", "not_started")
	}
	return snapshot(v, c), nil
}
func (a *ConversationManager) RenameConversation(ctx context.Context, r m.RenameRequest, options ...m.MutationOptions) (m.ConversationRef, error) {
	if !validRef(r.ConversationRef) || strings.TrimSpace(r.Name) == "" {
		return m.ConversationRef{}, invalid()
	}
	opts, e := mutationOptions(options)
	if e != nil {
		return m.ConversationRef{}, e
	}
	_, e = command(ctx, a.service, r.ConversationRef, "gateway.updateSession", map[string]any{"conversationId": r.ConversationID, "title": r.Name, "titleSource": "manual"}, r, opts)
	return r.ConversationRef, e
}
func (a *ConversationManager) archive(ctx context.Context, r m.ConversationRef, archived bool) (m.ConversationRef, error) {
	if !validRef(r) {
		return m.ConversationRef{}, invalid()
	}
	if archived {
		v, e := a.GetConversation(ctx, r)
		if e != nil {
			return r, e
		}
		if v.Data != nil && v.Data.Header != nil && !v.Data.Header.Actions.Archive.Supported {
			return r, m.NewBusinessError("UNSUPPORTED", "not_started")
		}
	}
	_, e := a.service.Call(ctx, r, "gateway.updateSession", map[string]any{"conversationId": r.ConversationID, "extraPatch": map[string]any{"archived": archived}})
	return r, e
}
func (a *ConversationManager) ArchiveConversation(ctx context.Context, r m.ConversationRef) (m.ConversationRef, error) {
	return a.archive(ctx, r, true)
}
func (a *ConversationManager) UnarchiveConversation(ctx context.Context, r m.ConversationRef) (m.ConversationRef, error) {
	return a.archive(ctx, r, false)
}
func (a *ConversationManager) UpdateConversationConfig(ctx context.Context, r m.ConfigRequest) (m.ConversationRef, error) {
	if !validRef(r.ConversationRef) || r.ExpectedVersion == "" || r.Config.ModelID == nil && r.Config.PermissionPreset == nil {
		return m.ConversationRef{}, invalid()
	}
	if r.Config.ThinkingLevel != nil {
		return m.ConversationRef{}, m.NewBusinessError("UNSUPPORTED", "not_started")
	}
	if e := checkConfig(r.Config); e != nil {
		return m.ConversationRef{}, e
	}
	p := map[string]any{"conversationId": r.ConversationID, "expectedVersion": r.ExpectedVersion}
	if r.Config.ModelID != nil {
		p["modelId"] = *r.Config.ModelID
	}
	if r.Config.PermissionPreset != nil {
		p["permissionPreset"] = *r.Config.PermissionPreset
	}
	_, e := a.service.Call(ctx, r.ConversationRef, "gateway.updateConversationConfig", p)
	return r.ConversationRef, e
}
func (a *ConversationManager) SetConversationConfigOption(ctx context.Context, r m.ConfigOptionRequest) (m.ConversationRef, error) {
	if !validRef(r.ConversationRef) || r.Value == "" || r.OptionID != "model" && r.OptionID != "runtime.permissionPreset" && r.OptionID != "runtime.thinkingLevel" {
		return m.ConversationRef{}, invalid()
	}
	if r.OptionID == "runtime.permissionPreset" {
		if e := checkConfig(m.ConversationSettings{PermissionPreset: &r.Value}); e != nil {
			return m.ConversationRef{}, e
		}
	}
	_, e := a.service.Call(ctx, r.ConversationRef, "gateway.setConfigOption", map[string]any{"conversationId": r.ConversationID, "optionId": r.OptionID, "value": r.Value})
	return r.ConversationRef, e
}
func (a *ConversationManager) readListMembers(ctx context.Context, r m.MemberQuery) (m.Snapshot[[]m.Member], error) {
	if !validRef(r.ConversationRef) {
		return m.Snapshot[[]m.Member]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[[]m.Member]{}, e
	}
	out := []m.Member{}
	for _, member := range v.Members[r.ConversationID] {
		if r.IncludeRemoved || member.Status != "removed" {
			out = append(out, member)
		}
	}
	return snapshot(v, out), nil
}
func (a *ConversationManager) member(ctx context.Context, r m.MemberRequest, action string, options ...m.MutationOptions) (m.MemberResult, error) {
	out := m.MemberResult{ConversationRef: r.ConversationRef, MemberID: r.MemberID}
	opts, e := mutationOptions(options)
	if e != nil {
		return out, e
	}
	if e = responsibility(r.Responsibility); e != nil {
		return out, e
	}
	if !validRef(r.ConversationRef) {
		return out, invalid()
	}
	p := map[string]any{"conversationId": r.ConversationID}
	if action == "add" {
		if r.AgentID == "" {
			return out, invalid()
		}
		out.MemberID = stableID(r.ConversationRef, "member.add", opts)
		p["agentId"] = r.AgentID
	} else {
		if r.MemberID == "" || r.ExpectedVersion == "" {
			return out, invalid()
		}
		p["expectedVersion"] = r.ExpectedVersion
		if action == "update" && r.DisplayName == nil && r.ModelID == nil && r.Responsibility == nil {
			return out, invalid()
		}
	}
	p["memberId"] = out.MemberID
	if r.DisplayName != nil {
		p["identityName"] = *r.DisplayName
	}
	if r.ModelID != nil {
		p["model"] = *r.ModelID
	}
	if r.Responsibility != nil {
		p["agentCard"] = map[string]any{"description": r.Responsibility.Text}
	}

	methods := map[string]string{"add": "gateway.addConversationMember", "update": "gateway.updateConversationMember", "remove": "gateway.removeConversationMember"}
	res, e := commandPrepared(ctx, a.service, r.ConversationRef, methods[action], r, opts, func(c context.Context) (any, error) {
		if e := a.memberPreflight(c, r, action); e != nil {
			return nil, e
		}
		return p, nil
	})
	if e != nil {
		return out, e
	}
	v, e := business.Remarshal[struct {
		ID string `json:"id"`
	}](res)
	if e != nil || v.ID != out.MemberID {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	return out, nil
}
func (a *ConversationManager) AddMember(ctx context.Context, r m.MemberRequest, options ...m.MutationOptions) (m.MemberResult, error) {
	return a.member(ctx, r, "add", options...)
}
func (a *ConversationManager) UpdateMember(ctx context.Context, r m.MemberRequest, options ...m.MutationOptions) (m.MemberResult, error) {
	return a.member(ctx, r, "update", options...)
}
func (a *ConversationManager) RemoveMember(ctx context.Context, r m.MemberRequest, options ...m.MutationOptions) (m.MemberResult, error) {
	return a.member(ctx, r, "remove", options...)
}
func (a *ConversationManager) SendMessage(ctx context.Context, r m.SendRequest) (m.MessageAccepted, error) {
	out := m.MessageAccepted{}
	if !validRef(r.ConversationRef) || strings.TrimSpace(r.Text) == "" && len(r.AttachmentIDs) == 0 && len(r.InputParts) == 0 {
		return out, invalid()
	}
	opts := (*m.MutationOptions)(nil)
	if r.ClientCommandID != "" {
		if !commandIDPattern.MatchString(r.ClientCommandID) {
			return out, invalid()
		}
		opts = &m.MutationOptions{MutationID: r.ClientCommandID}
	}
	original := r
	id := uuid.NewString()
	if opts != nil {
		id = opts.MutationID
	}
	res, e := commandPrepared(ctx, a.service, r.ConversationRef, "gateway.sendMessage", original, opts, func(c context.Context) (any, error) {
		prompt, ids, e := a.structuredInput(c, r)
		if e != nil {
			return nil, e
		}
		r.AttachmentIDs = ids
		p := map[string]any{"conversationId": r.ConversationID, "prompt": prompt, "idempotencyKey": id, "clientUserMessageId": id}
		if r.TargetMemberID != "" {
			p["agentTarget"] = map[string]any{"schemaVersion": 1, "memberId": r.TargetMemberID}
		}
		if len(ids) > 0 {
			preparedRequest := r
			preparedRequest.Text = prompt
			parts, e := a.service.PrepareAttachments(c, preparedRequest)
			if e != nil {
				return nil, e
			}
			for k, v := range parts {
				p[k] = v
			}
		}
		return p, nil
	})
	if e != nil {
		return out, e
	}
	v, e := business.Remarshal[struct {
		TurnID              string `json:"turnId"`
		ClientMessageID     string `json:"clientMessageId"`
		MessageID           string `json:"messageId"`
		ConversationMessage struct {
			ID string `json:"id"`
		} `json:"conversationMessage"`
	}](res)
	if e != nil || v.TurnID == "" || v.MessageID == "" {
		return out, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	if v.ConversationMessage.ID != "" {
		v.MessageID = v.ConversationMessage.ID
	}
	if v.ClientMessageID != "" {
		id = v.ClientMessageID
	}
	a.service.AttachmentsAccepted(r)
	return m.MessageAccepted{ConversationRef: r.ConversationRef, ClientMessageID: id, MessageID: v.MessageID, TurnID: v.TurnID}, nil
}
func (a *ConversationManager) readListMessages(ctx context.Context, r m.MessageQuery) (m.Snapshot[m.Page[m.Message]], error) {
	out := m.Snapshot[m.Page[m.Message]]{}
	if !validRef(r.ConversationRef) {
		return out, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return out, e
	}
	messages := []m.Message{}
	for _, message := range v.Messages {
		if message.ConversationID == r.ConversationID {
			messages = append(messages, message)
		}
	}
	page, e := paginate(messages, "messages", r.RuntimeID+"/"+r.ConversationID, v.Projection.Generation+v.Projection.ViewVersion, r.Cursor, r.Limit)
	return snapshot(v, page), e
}
func (a *ConversationManager) GetMessageDetail(ctx context.Context, r m.MessageDetailQuery) (m.Snapshot[*m.MessageDetail], error) {
	if !validRef(r.ConversationRef) || r.MessageID == "" {
		return m.Snapshot[*m.MessageDetail]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[*m.MessageDetail]{}, e
	}
	for _, message := range v.Messages {
		if message.ConversationID != r.ConversationID || message.MessageID != r.MessageID {
			continue
		}
		page, e := paginate(sortedItems(v.MessageItems(message.ConversationID, message.MessageID)), "items", r.RuntimeID+"/"+r.ConversationID+"/"+r.MessageID, v.Projection.Generation+v.Projection.ViewVersion, r.ItemCursor, r.Limit)
		if e != nil {
			return m.Snapshot[*m.MessageDetail]{}, e
		}
		// Scoped group catch-up does not prove coverage of the legacy message item span.
		complete := v.Projection.ReadinessDomain == "" && v.Projection.Coverage == "complete"
		return snapshot(v, &m.MessageDetail{Message: message, Items: page.Items, Complete: complete, NextItemCursor: page.NextCursor}), nil
	}
	return snapshot[*m.MessageDetail](v, nil), nil
}
func (a *ConversationManager) GetTurn(ctx context.Context, r m.TurnRef) (m.Snapshot[*m.Turn], error) {
	if !validRef(r.ConversationRef) || r.TurnID == "" {
		return m.Snapshot[*m.Turn]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[*m.Turn]{}, e
	}
	for _, t := range v.Turns {
		if t.ConversationID == r.ConversationID && t.TurnID == r.TurnID {
			return snapshot(v, &t), nil
		}
	}
	return snapshot[*m.Turn](v, nil), nil
}
func (a *ConversationManager) CancelTurn(ctx context.Context, r m.TurnRef) (m.StateResult, error) {
	if !validRef(r.ConversationRef) || r.TurnID == "" {
		return m.StateResult{}, invalid()
	}
	res, e := a.service.Call(ctx, r.ConversationRef, "gateway.cancelConversationTurn", map[string]any{"conversationId": r.ConversationID, "turnId": r.TurnID})
	if e != nil {
		return m.StateResult{}, e
	}
	p, _ := business.Remarshal[map[string]any](res)
	state := "requested"
	if p["cancelled"] == true {
		state = "cancelled"
	}
	return m.StateResult{State: state}, nil
}
func (a *ConversationManager) readListExecutionActivity(ctx context.Context, r m.ConversationRef) (m.Snapshot[[]m.ExecutionActivity], error) {
	if !validRef(r) {
		return m.Snapshot[[]m.ExecutionActivity]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[[]m.ExecutionActivity]{}, e
	}
	out := []m.ExecutionActivity{}
	for _, activity := range v.Activities {
		if activity.ConversationID == r.ConversationID {
			out = append(out, activity)
		}
	}
	return snapshot(v, out), nil
}
