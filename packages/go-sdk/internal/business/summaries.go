package business

import (
	"context"
	"encoding/base64"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strconv"
	"strings"
)

func (s *Service) ReadSnapshot(ctx context.Context, r m.ConversationRef, kind string, p map[string]any) (m.Snapshot[any], error) {
	t, e := s.Runtime(ctx, r.RuntimeID)
	if e != nil {
		return m.Snapshot[any]{}, e
	}
	v, e := s.RemoteRead(ctx, r, kind, p)
	if e != nil {
		return m.Snapshot[any]{}, e
	}
	if !s.targetCurrent(t) {
		return m.Snapshot[any]{}, failure("FORBIDDEN")
	}

	base := m.Projection{Generation: t.Installation + "/" + t.Session, ViewVersion: "read", StatusVersion: "0"}
	if kind == "conversationSummary" || kind == "sidebarRows" || kind == "sidebarGroups" {
		base.Phase = "ready"
		base.Coverage = "complete"
		base.ReadinessDomain = "summaries"
	} else {
		domain := "agents"
		if kind == "modelCatalog" {
			domain = "models"
		}
		if r.ConversationID != "" {
			domain = "conversation"
		}
		base = s.scopedProjection(t, r.ConversationID, domain, base)
	}
	return m.Snapshot[any]{Data: v, Projection: base}, nil
}

func SummaryConversation(v map[string]any, runtime string, owner string) (m.Conversation, error) {
	out := m.Conversation{ConversationRef: ref(runtime, text(v["id"]))}
	name, ok := v["name"].(string)
	if out.ConversationID == "" || !ok || v["conversationRole"] != "primary" && v["conversationRole"] != "group" {
		return out, failure("PROTOCOL_ERROR")
	}
	out.Name = name
	out.Mode = "single"
	if v["conversationRole"] == "group" {
		out.Mode = "group"
	}
	out.AgentID = text(v["agentId"])
	out.Revision = number(v["updatedAt"])
	out.Availability = "unknown"
	cap := m.Capability{ReasonCode: "SUMMARY_REQUIRES_ACTIVATION"}
	if owner == "" {
		cap.ReasonCode = "SUMMARY_SOURCE_RUNTIME_UNAVAILABLE"
		out.Availability = "unavailable"
	} else {
		out.RuntimeID = owner
	}
	out.Capabilities = m.ConversationCapabilities{Send: cap, Configure: cap, Members: cap}
	out.Pinned = number(v["pinned"]) == "1"
	out.Archived = number(v["archived"]) == "1"
	out.ExecutionState = "idle"
	if v["status"] == "running" {
		out.ExecutionState = "running"
	} else if v["status"] == "session_error" {
		out.ExecutionState = "error"
	}
	at := number(v["lastActivityAt"])
	if at == "0" {
		at = number(v["createdAt"])
	}
	n, _ := strconv.ParseUint(at, 10, 64)
	if n > 0 && n < 1000000000000 {
		n *= 1000
	}
	out.LastActivityAt = strconv.FormatUint(n, 10)
	out.Presentation = &m.ConversationPresentation{Kind: "standard", VisibleInSidebar: true, ProductID: text(v["agentProductId"]), EnvironmentID: text(v["environmentId"]), EnvironmentName: text(v["environmentName"]), PinOrder: number(v["pinnedOrder"]), PinnedAt: number(v["pinnedAt"])}
	return out, nil
}
func (s *Service) summaryConversation(ctx context.Context, runtime string, v map[string]any) (m.Conversation, error) {
	binding, e := s.ResolveConversationRead(ctx, m.ConversationReadQuery{ConversationID: text(v["id"]), RuntimeID: runtime})
	if e != nil {
		if b, ok := e.(*m.BusinessError); !ok || b.Code != "NOT_FOUND" && b.Code != "FORBIDDEN" {
			return m.Conversation{}, e
		}
	}
	return SummaryConversation(v, runtime, binding.RuntimeID)
}

type summaryCursor struct {
	Query string `json:"query"`
	Next  string `json:"next"`
}

func (s *Service) summarySidebar(ctx context.Context, t *Target, kind string, p map[string]any, rpc func(string, any) (any, error)) (any, error) {
	max, limit := 100, 5
	if kind == "sidebarGroups" {
		max = 50
		limit = 10
	}
	if p["limit"] != nil && text(p["limit"]) != "0" {
		n, e := strconv.Atoi(text(p["limit"]))
		if e != nil {
			return nil, failure("INVALID_ARGUMENT")
		}
		limit = n
	}
	if limit < 1 || limit > max {
		return nil, failure("INVALID_ARGUMENT")
	}
	if p["archive"] != nil && p["archive"] != "" && p["archive"] != "active" || p["pin"] != nil && p["pin"] != "" && p["pin"] != "unpinned" && p["pin"] != "pinned" {
		return nil, failure("UNSUPPORTED")
	}
	identity := map[string]any{}
	for k, v := range p {
		if k != "cursor" {
			identity[k] = v
		}
	}
	query := decimalHash([]any{t.RuntimeID, t.Tenant, t.Machine, t.Installation, t.Session, identity})
	rawCursor := ""
	if cursor := text(p["cursor"]); cursor != "" {
		var c summaryCursor
		b, e := base64.RawURLEncoding.DecodeString(cursor)
		if len(cursor) > 150000 || e != nil || decode(b, &c) != nil || c.Query != query || c.Next == "" || len(c.Next) > 32768 {
			return nil, failure("CURSOR_EXPIRED")
		}
		rawCursor = c.Next
	}
	makePage := func(items any, next string) (any, error) {
		if len(next) > 32768 || next != "" && next == rawCursor {
			return nil, failure("PROTOCOL_ERROR")
		}
		var cursor *string
		if next != "" {
			b, _ := json.Marshal(summaryCursor{query, next})
			v := base64.RawURLEncoding.EncodeToString(b)
			cursor = &v
		}
		return map[string]any{"items": items, "nextCursor": cursor}, nil
	}
	if p["pin"] == "pinned" {
		if kind != "sidebarRows" || p["group"] != nil {
			return nil, failure("UNSUPPORTED")
		}
		return s.pinnedSummary(ctx, t, p, rpc, rawCursor, limit, makePage)
	}
	if p["order"] == "pinned" {
		return nil, failure("UNSUPPORTED")
	}
	method, field := "gateway.listSidebarConversations", "conversations"
	if kind == "sidebarGroups" {
		method, field = "gateway.listSidebarGroups", "groups"
	}
	caps, e := rpc("initialize", map[string]any{"protocol": "agui"})
	if e != nil {
		return nil, e
	}
	found := false
	for _, v := range array(obj(caps)["methods"]) {
		if v == method {
			found = true
		}
	}
	if !found {
		return nil, failure("UNSUPPORTED")
	}
	params := map[string]any{"dataScope": "local_root", "limit": limit}
	if rawCursor != "" {
		params["cursor"] = rawCursor
	}
	if p["titleQuery"] != nil {
		params["titleQuery"] = p["titleQuery"]
	}
	if kind == "sidebarGroups" {
		params["dimension"] = p["dimension"]
		if p["groupSearch"] != nil {
			params["search"] = p["groupSearch"]
		}
		if p["specialLabelMatches"] != nil {
			params["labelMatches"] = p["specialLabelMatches"]
		}
	} else if g := obj(p["group"]); len(g) > 0 {
		var key []string
		if decode([]byte(text(g["groupKey"])), &key) != nil || len(key) != 3 || key[0] != "gateway-sidebar-v1" || key[1] != t.RuntimeID || key[2] == "" || len(key[2]) > 16384 {
			return nil, failure("INVALID_ARGUMENT")
		}
		params["dimension"] = g["dimension"]
		params["groupKey"] = key[2]
	}
	raw, e := rpc(method, params)
	if e != nil {
		return nil, e
	}
	v := obj(raw)
	rows := array(v[field])
	if rows == nil || len(rows) > limit {
		return nil, failure("PROTOCOL_ERROR")
	}
	items := []any{}
	for _, raw := range rows {
		v := obj(raw)
		if kind == "sidebarRows" {
			c, e := SummaryConversation(v, t.RuntimeID, t.RuntimeID)
			if e != nil {
				return nil, e
			}
			items = append(items, c)
		} else {
			g, e := summaryGroup(v, t.RuntimeID)
			if e != nil {
				return nil, e
			}
			items = append(items, g)
		}
	}
	return makePage(items, text(v["nextCursor"]))
}
func summaryGroup(v map[string]any, runtime string) (m.SidebarGroup, error) {
	out := m.SidebarGroup{}
	kind := text(v["kind"])
	name, ok := v["name"].(string)
	count, e := uintText(v["count"])
	n, err := strconv.Atoi(count)
	if e != nil || err != nil || !ok || text(v["key"]) == "" || kind != "computer" && kind != "agent" && kind != "group" && kind != "unknown" {
		return out, failure("PROTOCOL_ERROR")
	}
	key, _ := CanonicalJSON([]string{"gateway-sidebar-v1", runtime, text(v["key"])})
	out = m.SidebarGroup{GroupKey: string(key), RuntimeID: runtime, Kind: kind, DisplayName: name, Count: &n, CountAccuracy: "exact", LastActivityAt: number(v["lastActivityAt"]), ProductID: text(v["agentProductId"])}
	if kind == "computer" {
		out.EnvironmentID = text(v["environmentId"])
		out.EnvironmentType = text(v["environmentType"])
	}
	return out, nil
}
func (s *Service) pinnedSummary(ctx context.Context, t *Target, p map[string]any, rpc func(string, any) (any, error), cursor string, limit int, page func(any, string) (any, error)) (any, error) {
	rows := []m.Conversation{}
	seen := map[string]bool{}
	params := map[string]any{"pinned": true, "archived": false, "conversationKind": "standard", "dataScope": "local_root", "limit": 100}
	complete := false
	for n := 0; n < 10; n++ {
		raw, e := rpc("gateway.listSessions", params)
		if e != nil {
			return nil, e
		}
		v := obj(raw)
		values := array(v["conversations"])
		if values == nil || len(values) > 100 {
			return nil, failure("PROTOCOL_ERROR")
		}
		for _, raw := range values {
			c, e := SummaryConversation(obj(raw), t.RuntimeID, t.RuntimeID)
			if e != nil {
				return nil, e
			}
			if !c.Pinned || c.Archived || seen[c.ConversationID] {
				return nil, failure("PROTOCOL_ERROR")
			}
			seen[c.ConversationID] = true
			rows = append(rows, c)
		}
		if len(values) < 100 || number(v["total"]) == strconv.Itoa(len(values)) {
			complete = true
			break
		}
		last := obj(values[len(values)-1])
		params["cursorConversationId"] = last["id"]
		params["cursorLastActivityAt"] = last["lastActivityAt"]
	}
	if !complete {
		return nil, failure("UNSUPPORTED")
	}
	filtered := rows[:0]
	for _, r := range rows {
		if q := strings.ToLower(strings.TrimSpace(text(p["titleQuery"]))); q == "" || strings.Contains(strings.ToLower(r.Name), q) {
			filtered = append(filtered, r)
		}
	}
	rows = filtered
	sort.Slice(rows, func(i, j int) bool {
		if p["order"] == "pinned" && rows[i].Presentation.PinOrder != rows[j].Presentation.PinOrder {
			return compare(rows[i].Presentation.PinOrder, rows[j].Presentation.PinOrder) < 0
		}
		if rows[i].LastActivityAt != rows[j].LastActivityAt {
			return compare(rows[i].LastActivityAt, rows[j].LastActivityAt) > 0
		}
		return rows[i].ConversationID < rows[j].ConversationID
	})

	rowKey := func(r m.Conversation) []string {
		key := []string{}
		if p["order"] == "pinned" {
			key = append(key, strings.Repeat("0", max(0, 20-len(r.Presentation.PinOrder)))+r.Presentation.PinOrder)
		}
		n, _ := strconv.ParseUint(r.LastActivityAt, 10, 64)
		at := strconv.FormatUint(^uint64(0)-n, 10)
		return append(key, strings.Repeat("0", max(0, 20-len(at)))+at, r.ConversationID)
	}
	keyCompare := func(a, b []string) int {
		for i := range a {
			if i >= len(b) {
				return 1
			}
			if v := strings.Compare(a[i], b[i]); v != 0 {
				return v
			}
		}
		return 0
	}
	if cursor != "" {
		var after []string
		if decode([]byte(cursor), &after) != nil || len(after) != len(rowKey(m.Conversation{Presentation: &m.ConversationPresentation{PinOrder: "0"}, LastActivityAt: "0"})) {
			return nil, failure("CURSOR_EXPIRED")
		}
		filtered := rows[:0]
		for _, r := range rows {
			if keyCompare(rowKey(r), after) > 0 {
				filtered = append(filtered, r)
			}
		}
		rows = filtered
	}
	end := min(limit, len(rows))
	next := ""
	if end < len(rows) {
		b, _ := json.Marshal(rowKey(rows[end-1]))
		next = string(b)
	}
	return page(rows[:end], next)
}
