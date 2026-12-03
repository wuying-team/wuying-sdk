package manager

import (
	"context"
	"github.com/aliyun/wuying-sdk-go/internal/business"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strings"
)

func (a *ConversationManager) SetConversationPinned(ctx context.Context, r m.PinnedRequest, options ...m.MutationOptions) (m.ConversationRef, error) {
	if !validRef(r.ConversationRef) {
		return m.ConversationRef{}, invalid()
	}
	opts, e := mutationOptions(options)
	if e != nil {
		return m.ConversationRef{}, e
	}
	_, e = commandPrepared(ctx, a.service, r.ConversationRef, "gateway.updateSession", r, opts, func(c context.Context) (any, error) {
		v, e := a.GetConversation(c, r.ConversationRef)
		if e != nil {
			return nil, e
		}
		if v.Data == nil {
			return nil, m.NewBusinessError("SYNC_NOT_READY", "not_started")
		}
		if v.Data.Header == nil || !v.Data.Header.Actions.Pin.Supported {
			return nil, m.NewBusinessError("UNSUPPORTED", "not_started")
		}
		return map[string]any{"conversationId": r.ConversationID, "pinned": r.Pinned}, nil
	})
	return r.ConversationRef, e
}
func (a *ConversationManager) GetConversationHeaderMetadata(ctx context.Context, r m.ConversationRef) (m.Snapshot[m.ConversationHeaderMetadata], error) {
	s, e := a.GetConversation(ctx, r)
	out := m.Snapshot[m.ConversationHeaderMetadata]{Projection: s.Projection}
	if e != nil {
		return out, e
	}
	if s.Data == nil || s.Data.Header == nil {
		return out, m.NewBusinessError("SYNC_NOT_READY", "not_started")
	}
	out.Data = *s.Data.Header
	return out, nil
}
func (a *ConversationManager) readListMemberCandidates(ctx context.Context, r m.ConversationRef) (m.Snapshot[[]m.MemberCandidate], error) {
	if !validRef(r) {
		return m.Snapshot[[]m.MemberCandidate]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[[]m.MemberCandidate]{}, e
	}
	found := false
	for _, c := range v.Conversations {
		if c.ConversationID == r.ConversationID {
			found = true
			if c.Mode != "group" {
				return m.Snapshot[[]m.MemberCandidate]{}, m.NewBusinessError("UNSUPPORTED", "not_started")
			}
		}
	}
	if !found {
		return m.Snapshot[[]m.MemberCandidate]{}, m.NewBusinessError("SYNC_NOT_READY", "not_started")
	}
	out := append([]m.MemberCandidate{}, v.MemberCandidates...)
	for i := range out {
		for _, member := range v.Members[r.ConversationID] {
			if member.Status == "removed" || member.Actor.AgentID != out[i].AgentID {
				continue
			}
			if member.Role == "coordinator" {
				out[i].Add = m.Capability{ReasonCode: "COORDINATOR_ALREADY_PRESENT"}
			} else if !out[i].MultipleIdentities.Supported {
				out[i].Add = m.Capability{ReasonCode: "IDENTITY_ALREADY_PRESENT"}
			}
		}
	}
	return snapshot(v, out), nil
}
func (a *ConversationManager) GetMemberSnapshot(ctx context.Context, r m.MemberSnapshotQuery) (m.Snapshot[m.MemberSnapshot], error) {
	if !validRef(r.ConversationRef) || !consistency(r.Consistency) {
		return m.Snapshot[m.MemberSnapshot]{}, invalid()
	}
	if r.Consistency == "refresh" {
		return remoteSnapshot[m.MemberSnapshot](ctx, a.service, r.ConversationRef, "members", map[string]any{"conversationId": r.ConversationID})
	}
	s, e := a.readListMembers(ctx, m.MemberQuery{ConversationRef: r.ConversationRef})
	if e != nil {
		return m.Snapshot[m.MemberSnapshot]{}, e
	}
	out := m.MemberSnapshot{Members: s.Data, Complete: s.Projection.Phase == "ready" && s.Projection.Coverage == "complete"}
	if out.Complete {
		n := len(out.Members)
		out.KnownTotal = &n
	}
	return m.Snapshot[m.MemberSnapshot]{Data: out, Projection: s.Projection}, nil
}
func (a *ConversationManager) memberPreflight(ctx context.Context, r m.MemberRequest, action string) error {
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return e
	}
	if action == "add" {
		for _, member := range v.Members[r.ConversationID] {
			if member.Actor.AgentID == r.AgentID && member.Status != "removed" {
				if member.Role == "coordinator" {
					return m.NewBusinessError("CONFLICT", "not_started")
				}
				for _, c := range v.MemberCandidates {
					if c.AgentID == r.AgentID && !c.MultipleIdentities.Supported {
						return m.NewBusinessError("CONFLICT", "not_started")
					}
				}
			}
		}
		for _, c := range v.MemberCandidates {
			if c.AgentID == r.AgentID && !c.Add.Supported {
				return m.NewBusinessError("UNSUPPORTED", "not_started")
			}
		}
		return nil
	}
	for _, member := range v.Members[r.ConversationID] {
		if member.MemberID != r.MemberID {
			continue
		}
		c := member.Capabilities
		if c == nil {
			if r.Responsibility != nil {
				return m.NewBusinessError("SYNC_NOT_READY", "not_started")
			}
			return nil
		}
		if action == "remove" && !c.Remove.Supported || action == "update" && (r.DisplayName != nil && !c.EditName.Supported || r.ModelID != nil && !c.EditModel.Supported || r.Responsibility != nil && !c.EditResponsibility.Supported) {
			return m.NewBusinessError("UNSUPPORTED", "not_started")
		}
		return nil
	}
	if r.Responsibility != nil {
		return m.NewBusinessError("SYNC_NOT_READY", "not_started")
	}
	return nil
}
func (a *ConversationManager) readListActiveExecutions(ctx context.Context, r m.ConversationRef) (m.Snapshot[m.ActiveExecutionSnapshot], error) {
	if !validRef(r) {
		return m.Snapshot[m.ActiveExecutionSnapshot]{}, invalid()
	}
	return remoteSnapshot[m.ActiveExecutionSnapshot](ctx, a.service, r, "executions", map[string]any{"conversationId": r.ConversationID})
}
func (a *ConversationManager) SubscribeActiveExecutions(ctx context.Context, r m.ConversationRef, o m.SubscriptionListener[m.ActiveExecutionSnapshot]) (m.Subscription, error) {
	if !validRef(r) {
		return nil, invalid()
	}
	return observe(ctx, a.service, func(ctx context.Context) (m.Snapshot[m.ActiveExecutionSnapshot], error) {
		v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
		if e != nil {
			return m.Snapshot[m.ActiveExecutionSnapshot]{}, e
		}
		out := m.ActiveExecutionSnapshot{Executions: []m.ActiveExecution{}, Complete: v.Projection.Coverage == "complete"}
		for _, x := range v.Executions {
			if x.ConversationID == r.ConversationID {
				out.Executions = append(out.Executions, x)
			}
		}
		return snapshot(v, out), nil
	}, o)
}
func (a *ConversationManager) CancelExecution(ctx context.Context, r m.CancelExecutionRequest) (m.StateResult, error) {
	if !validRef(r.ConversationRef) || r.ExecutionID == "" || r.ExpectedVersion == "" {
		return m.StateResult{}, invalid()
	}
	return a.service.CancelExecution(ctx, r)
}
func (a *ConversationManager) GetComposerCapabilities(ctx context.Context, r m.ComposerQuery) (m.Snapshot[m.ComposerCapabilities], error) {
	if !validRef(r.ConversationRef) {
		return m.Snapshot[m.ComposerCapabilities]{}, invalid()
	}
	return remoteSnapshot[m.ComposerCapabilities](ctx, a.service, r.ConversationRef, "composer", map[string]any{"conversationId": r.ConversationID, "memberId": r.MemberID})
}
func (a *ConversationManager) SteerTurn(ctx context.Context, r m.SteerRequest) (m.SteerResult, error) {
	if !validRef(r.ConversationRef) || r.TurnID == "" || strings.TrimSpace(r.Text) == "" || !commandIDPattern.MatchString(r.ClientCommandID) {
		return m.SteerResult{}, invalid()
	}
	raw, e := command(ctx, a.service, r.ConversationRef, "gateway.steerTurn", map[string]any{"conversationId": r.ConversationID, "turnId": r.TurnID, "prompt": r.Text, "messageId": r.ClientCommandID}, r, &m.MutationOptions{MutationID: r.ClientCommandID})
	if e != nil {
		return m.SteerResult{}, e
	}
	out, e := business.Remarshal[m.SteerResult](raw)
	if e != nil || out.TurnID != r.TurnID || out.MessageID == "" {
		return m.SteerResult{}, m.NewBusinessError("PROTOCOL_ERROR", "unknown")
	}
	out.State = "accepted"
	return out, nil
}
func (a *ConversationManager) GetCommandReceipt(ctx context.Context, r m.CommandReceiptRef) (m.Snapshot[m.CommandReceipt], error) {
	if r.RuntimeID == "" || !commandIDPattern.MatchString(r.ClientCommandID) {
		return m.Snapshot[m.CommandReceipt]{}, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return m.Snapshot[m.CommandReceipt]{}, e
	}
	out, e := a.service.CommandReceipt(ctx, r)
	return snapshot(v, out), e
}
func (a *ConversationManager) SubscribeCommandReceipt(ctx context.Context, r m.CommandReceiptRef, o m.SubscriptionListener[m.CommandReceipt]) (m.Subscription, error) {
	return observeReceipt(ctx, a.service, func(c context.Context) (m.Snapshot[m.CommandReceipt], error) { return a.GetCommandReceipt(c, r) }, func(v m.CommandReceipt) bool { return v.State == "succeeded" || v.State == "failed" }, o)
}

func (a *ConversationManager) RefreshPendingInteractions(ctx context.Context, r m.ConversationRef) (m.RecoveredInteractions, error) {
	if !validRef(r) {
		return m.RecoveredInteractions{}, invalid()
	}
	return a.service.RefreshInteractions(ctx, r)
}
func (a *ConversationManager) structuredInput(ctx context.Context, r m.SendRequest) (string, []string, error) {
	if len(r.Mentions) > 64 || len(r.InputParts) > 256 || r.InputParts != nil && len(r.InputParts) == 0 || r.TargetMemberID != "" && (r.Mentions != nil || r.InputParts != nil) || r.InputParts != nil && r.Mentions != nil {
		return "", nil, invalid()
	}
	escape := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace
	prompt := r.Text
	ids := r.AttachmentIDs
	mentions := r.Mentions
	if r.InputParts != nil {
		ids = []string{}
		mentions = []m.MemberMention{}
		var plain, p strings.Builder
		for _, part := range r.InputParts {
			switch part.Kind {
			case "text":
				plain.WriteString(part.Text)
				p.WriteString(escape(part.Text))
			case "memberMention":
				if !commandIDPattern.MatchString(part.MemberID) {
					return "", nil, invalid()
				}
				mentions = append(mentions, m.MemberMention{MemberID: part.MemberID})
				p.WriteString(`<member-mention member-id="` + part.MemberID + `"/>`)
			case "attachment":
				if part.AttachmentID == "" {
					return "", nil, invalid()
				}
				ids = append(ids, part.AttachmentID)
			default:
				return "", nil, m.NewBusinessError("UNSUPPORTED", "not_started")
			}
		}
		if plain.String() != r.Text || strings.TrimSpace(r.Text) == "" && len(ids) == 0 {
			return "", nil, invalid()
		}
		if r.AttachmentIDs != nil && opaqueJSON(ids) != opaqueJSON(r.AttachmentIDs) {
			return "", nil, invalid()
		}
		prompt = p.String()
	}
	if len(mentions) > 0 {
		v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
		if e != nil {
			return "", nil, e
		}
		group := false
		for _, c := range v.Conversations {
			if c.ConversationID == r.ConversationID {
				group = c.Mode == "group"
			}
		}
		if !group {
			return "", nil, invalid()
		}
		tags := []string{}
		seen := map[string]bool{}
		for _, mention := range mentions {
			if !commandIDPattern.MatchString(mention.MemberID) {
				return "", nil, invalid()
			}
			found := false
			for _, member := range v.Members[r.ConversationID] {
				if member.MemberID == mention.MemberID && member.Status == "active" {
					found = true
				}
			}
			if !found {
				return "", nil, m.NewBusinessError("CONFLICT", "not_started")
			}
			if !seen[mention.MemberID] {
				tags = append(tags, `<member-mention member-id="`+mention.MemberID+`"/>`)
				seen[mention.MemberID] = true
			}
		}
		if r.InputParts == nil {
			prompt = strings.Join(tags, " ") + " " + escape(r.Text)
		}
	}
	return prompt, ids, nil
}
func (a *ConversationManager) GetMessagePresentation(ctx context.Context, r m.PresentationQuery) (m.Snapshot[*m.MessagePresentation], error) {
	var out m.Snapshot[*m.MessagePresentation]
	if !validRef(r.ConversationRef) || r.MessageID == "" || !consistency(r.Consistency) {
		return out, invalid()
	}
	v, e := conversationView(ctx, a.service, r.RuntimeID, r.ConversationID)
	if e != nil {
		return out, e
	}
	var value *m.MessagePresentation
	if r.Consistency == "refresh" {
		s, e := remoteSnapshot[m.MessagePresentation](ctx, a.service, r.ConversationRef, "presentation", map[string]any{"conversationId": r.ConversationID, "messageId": r.MessageID})
		if e != nil {
			return out, e
		}
		v.Projection = s.Projection
		value = &s.Data
	} else {
		for i := range v.Presentations {
			p := &v.Presentations[i]
			if p.Message.MessageID == r.MessageID && p.Message.ConversationID == r.ConversationID {
				copy := *p
				value = &copy
			}
		}
	}
	if value == nil {
		return snapshot[*m.MessagePresentation](v, nil), nil
	}
	page, e := paginate(value.Process.Items, "message-presentation", r.RuntimeID+"/"+r.ConversationID+"/"+r.MessageID, value.SnapshotRevision, r.Cursor, r.Limit)
	if e != nil {
		return out, e
	}
	value.Process.Items = page.Items
	value.Process.NextCursor = page.NextCursor
	return snapshot(v, value), nil
}

// Queries share the account replica, never a second routing/cache owner.
func (a *ConversationManager) sidebarViews(ctx context.Context, runtime string) (business.View, error) {
	if runtime != "" {
		return a.service.View(ctx, runtime)
	}
	views, e := a.service.AccountViews(ctx)
	if e != nil {
		return business.View{}, e
	}
	v := business.View{Projection: m.Projection{Phase: "ready", Coverage: "complete", Generation: "account"}}
	versions := []any{}
	for _, x := range views {
		v.Conversations = append(v.Conversations, x.Conversations...)
		versions = append(versions, []string{x.Projection.Generation, x.Projection.ViewVersion})
		if x.Projection.Phase != "ready" {
			v.Projection.Phase = "stale"
		}
		if x.Projection.Coverage != "complete" {
			v.Projection.Coverage = "partial"
		}
	}
	v.Projection.ViewVersion = opaqueJSON(versions)
	return v, nil
}
func validSidebar(r m.SidebarFilter) bool {
	return (r.Archive == "" || r.Archive == "all" || r.Archive == "active" || r.Archive == "archived") && (r.Pin == "" || r.Pin == "all" || r.Pin == "pinned" || r.Pin == "unpinned") && (r.Category == "" || r.Category == "standard")
}
func sidebarMatches(c m.Conversation, r m.SidebarFilter) bool {
	return c.Presentation != nil && c.Presentation.VisibleInSidebar && (r.RuntimeID == "" || c.RuntimeID == r.RuntimeID) && (r.Archive == "all" || c.Archived == (r.Archive == "archived")) && (r.Pin == "" || r.Pin == "all" || c.Pinned == (r.Pin == "pinned")) && strings.Contains(strings.ToLower(c.Name), strings.ToLower(strings.TrimSpace(r.TitleQuery)))
}
func groupKey(c m.Conversation, dimension string) string {
	if dimension == "computer" {
		env := c.Presentation.EnvironmentID
		if env == "" {
			env = "runtime:" + c.RuntimeID
		}
		return opaqueJSON([]string{"sidebar-v1", "computer", env})
	}
	if c.Mode == "group" {
		return opaqueJSON([]string{"sidebar-v1", "group"})
	}
	if c.Presentation.ProductID != "" {
		return opaqueJSON([]string{"sidebar-v1", "agent", c.Presentation.ProductID})
	}
	return opaqueJSON([]string{"sidebar-v1", "unknown"})
}
func sortConversations(v []m.Conversation) {
	sort.Slice(v, func(i, j int) bool {
		a, b := v[i], v[j]
		if c := compareInt(a.LastActivityAt, b.LastActivityAt); c != 0 {
			return c > 0
		}
		return a.RuntimeID+"\x00"+a.ConversationID < b.RuntimeID+"\x00"+b.ConversationID
	})
}
func (a *ConversationManager) readListSidebarConversations(ctx context.Context, r m.SidebarRowsQuery) (m.Snapshot[m.Page[m.Conversation]], error) {
	if !validSidebar(r.SidebarFilter) || r.Group != nil && (r.Group.Dimension != "computer" && r.Group.Dimension != "agent" || r.Group.GroupKey == "") {
		return m.Snapshot[m.Page[m.Conversation]]{}, invalid()
	}
	if _, ok := a.service.(*business.Service); ok && r.RuntimeID != "" {
		p, _ := business.Remarshal[map[string]any](r)
		return remoteSnapshot[m.Page[m.Conversation]](ctx, a.service, m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: r.RuntimeID}}, "sidebarRows", p)
	}
	v, e := a.sidebarViews(ctx, r.RuntimeID)
	if e != nil {
		return m.Snapshot[m.Page[m.Conversation]]{}, e
	}
	rows := []m.Conversation{}
	for _, c := range v.Conversations {
		if sidebarMatches(c, r.SidebarFilter) && (r.Group == nil || groupKey(c, r.Group.Dimension) == r.Group.GroupKey) {
			rows = append(rows, c)
		}
	}
	sortConversations(rows)
	scope := r
	scope.Cursor = ""
	scope.Limit = 0
	page, e := paginate(rows, "sidebar-rows", opaqueJSON(scope), v.Projection.Generation+v.Projection.ViewVersion, r.Cursor, r.Limit)
	return snapshot(v, page), e
}
func (a *ConversationManager) SubscribeSidebarConversations(ctx context.Context, r m.SidebarRowsQuery, o m.SubscriptionListener[m.Page[m.Conversation]]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.Page[m.Conversation]], error) {
		return a.readListSidebarConversations(c, r)
	}, distinctObserver(o))
}
func (a *ConversationManager) readListConversationGroups(ctx context.Context, r m.ConversationGroupQuery) (m.Snapshot[m.Page[m.SidebarGroup]], error) {
	if !validSidebar(r.SidebarFilter) || r.Dimension != "computer" && r.Dimension != "agent" {
		return m.Snapshot[m.Page[m.SidebarGroup]]{}, invalid()
	}
	for _, label := range r.SpecialLabelMatches {
		if label != "group" && label != "unknown" {
			return m.Snapshot[m.Page[m.SidebarGroup]]{}, invalid()
		}
	}
	if _, ok := a.service.(*business.Service); ok && r.RuntimeID != "" {
		p, _ := business.Remarshal[map[string]any](r)
		return remoteSnapshot[m.Page[m.SidebarGroup]](ctx, a.service, m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: r.RuntimeID}}, "sidebarGroups", p)
	}
	v, e := a.sidebarViews(ctx, r.RuntimeID)
	if e != nil {
		return m.Snapshot[m.Page[m.SidebarGroup]]{}, e
	}
	groups := map[string]*m.SidebarGroup{}
	for _, c := range v.Conversations {
		if !sidebarMatches(c, r.SidebarFilter) {
			continue
		}
		key := groupKey(c, r.Dimension)
		if g := groups[key]; g != nil {
			*g.Count++
			if compareInt(c.LastActivityAt, g.LastActivityAt) > 0 {
				g.LastActivityAt = c.LastActivityAt
			}
			if g.RuntimeID != c.RuntimeID {
				g.RuntimeID = ""
			}
			continue
		}
		n := 1
		g := &m.SidebarGroup{GroupKey: key, Count: &n, CountAccuracy: "partial", LastActivityAt: c.LastActivityAt, RuntimeID: c.RuntimeID}
		if v.Projection.Coverage == "complete" {
			g.CountAccuracy = "exact"
		}
		if r.Dimension == "computer" {
			g.Kind = "computer"
			g.DisplayName = c.Presentation.EnvironmentName
			if g.DisplayName == "" {
				g.DisplayName = c.Presentation.EnvironmentID
			}
			if g.DisplayName == "" {
				g.DisplayName = c.RuntimeID
			}
		} else if c.Mode == "group" {
			g.Kind = "group"
		} else if c.Presentation.ProductID != "" {
			g.Kind = "agent"
			g.ProductID = c.Presentation.ProductID
			g.DisplayName = g.ProductID
		} else {
			g.Kind = "unknown"
		}
		groups[key] = g
	}
	rows := []m.SidebarGroup{}
	for _, g := range groups {
		match := strings.TrimSpace(r.GroupSearch) == "" || strings.Contains(strings.ToLower(g.DisplayName), strings.ToLower(strings.TrimSpace(r.GroupSearch)))
		for _, label := range r.SpecialLabelMatches {
			if label == g.Kind {
				match = true
			}
		}
		if match {
			rows = append(rows, *g)
		}
	}
	sort.Slice(rows, func(i, j int) bool {
		if c := compareInt(rows[i].LastActivityAt, rows[j].LastActivityAt); c != 0 {
			return c > 0
		}
		return rows[i].GroupKey < rows[j].GroupKey
	})
	scope := r
	scope.Cursor = ""
	scope.Limit = 0
	page, e := paginate(rows, "sidebar-groups", opaqueJSON(scope), v.Projection.Generation+v.Projection.ViewVersion, r.Cursor, r.Limit)
	return snapshot(v, page), e
}
func (a *ConversationManager) SubscribeConversationGroups(ctx context.Context, r m.ConversationGroupQuery, o m.SubscriptionListener[m.Page[m.SidebarGroup]]) (m.Subscription, error) {
	return observe(ctx, a.service, func(c context.Context) (m.Snapshot[m.Page[m.SidebarGroup]], error) {
		return a.readListConversationGroups(c, r)
	}, distinctObserver(o))
}
