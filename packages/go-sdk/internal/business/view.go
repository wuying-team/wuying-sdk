package business

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strings"
)

type messageIdentity struct{ conversation, message string }

type View struct {
	Presentations    []m.MessagePresentation
	Executions       []m.ActiveExecution
	MemberCandidates []m.MemberCandidate
	Conversations    []m.Conversation
	Configs          map[string]m.EffectiveConfig
	Members          map[string][]m.Member
	Messages         []m.Message
	Turns            []m.Turn
	Items            map[string][]m.Item
	itemsByMessage   map[messageIdentity][]m.Item
	Activities       []m.ExecutionActivity
	Interactions     []NativeInteraction
	Projection       m.Projection
}

// MessageItems 按完整会话/消息身份读取详情；旧内部适配器仍可只提供 Items。
func (v View) MessageItems(conversation, message string) []m.Item {
	if v.itemsByMessage != nil {
		return v.itemsByMessage[messageIdentity{conversation, message}]
	}
	return v.Items[message]
}

type entry struct {
	row Row
	p   map[string]any
}

func yes() m.Capability { return m.Capability{Supported: true} }
func ref(runtime, conversation string) m.ConversationRef {
	return m.ConversationRef{RuntimeRef: m.RuntimeRef{RuntimeID: runtime}, ConversationID: conversation}
}
func str(v any, fallback string) string {
	if s := text(v); s != "" {
		return s
	}
	return fallback
}
func Blocks(value any) []m.Block {
	if s, ok := value.(string); ok {
		var v any
		if decode([]byte(s), &v) != nil {
			return []m.Block{}
		}
		value = v
	}
	p := obj(value)
	out := []m.Block{}
	body := text(p["text"])
	if body == "" {
		body = text(p["content"])
	}
	if body != "" {
		out = append(out, m.Block{Kind: "text", Text: body})
	}
	parts := array(p["inputParts"])
	canonical := parts != nil
	if !canonical {
		parts = array(p["content"])
	}
	seen := map[string]bool{}
	for _, part := range parts {
		o := obj(part)
		if o["type"] == "text" && body == "" && text(o["text"]) != "" {
			out = append(out, m.Block{Kind: "text", Text: text(o["text"])})
		}
		id := text(o["attachmentId"])
		if canonical && o["type"] == "attachment" && id != "" && !seen[id] {
			seen[id] = true
			out = append(out, m.Block{Kind: "attachment", AttachmentID: id, Name: str(o["name"], "附件"), Mime: text(o["mime"])})
		}
	}
	return out
}
func (s *Service) View(ctx context.Context, runtime string) (View, error) {
	return s.view(ctx, runtime, "")
}

// ConversationView 将本次投影限定在根会话，分页仍基于该会话的完整同步历史。
func (s *Service) ConversationView(ctx context.Context, runtime, conversation string) (View, error) {
	if conversation == "" {
		return View{}, failure("INVALID_ARGUMENT")
	}
	return s.view(ctx, runtime, conversation)
}

func (s *Service) view(ctx context.Context, runtime, conversation string) (View, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return View{}, e
	}
	defer cancel()
	if e = s.list(c); e != nil {
		return View{}, e
	}
	s.mu.Lock()
	t := s.targets[runtime]
	state := s.state
	verified := s.messageVerified
	directory := s.directory[runtime]
	s.mu.Unlock()
	if t == nil && state != nil && verified && directory != nil {
		var cached cachedTarget
		ok, err := state.get(c, "runtime/"+runtime, &cached)
		if err != nil {
			return View{}, failure("STORAGE_UNAVAILABLE")
		}
		if ok && cached.Machine == directory.Machine && cached.Tenant == directory.Tenant {
			t = &Target{RuntimeID: runtime, Machine: cached.Machine, Tenant: cached.Tenant, Installation: cached.Installation, Agents: cached.Agents}
		}
	}
	if t == nil {
		t, e = s.Runtime(c, runtime)
	}
	if e != nil {
		return View{}, e
	}
	if conversation != "" {
		if e = s.activateConversation(c, t, conversation); e != nil {
			return View{}, e
		}
		// Activation may establish a live target for this previously cached scope.
		s.mu.Lock()
		current := s.targets[runtime]
		if current != nil && current.Machine == t.Machine && current.Tenant == t.Tenant && current.Installation == t.Installation {
			t = current
		}
		s.mu.Unlock()
	}
	rows, e := s.rowsForConversation(c, t, conversation)
	if e != nil {
		return View{}, e
	}
	s.mu.Lock()
	client := s.client
	verified = s.messageVerified
	s.mu.Unlock()
	if !verified && client != nil {
		rows = nil
	}
	projectionRows := s.withActivityPreviews(c, t, conversation, rows)
	v, e := Project(runtime, projectionRows)
	if e != nil {
		return v, e
	}
	phase := "initializing"
	if verified {
		phase = "stale"
	}
	if client != nil && client.LinkState(sdk.LinkGroupMessage) == sdk.LinkReady {
		phase = "ready"
		// 全局首群完成不代表所有AG的数据都完成；仍保持partial覆盖语义。
		own, ready := false, false
		for _, state := range client.ListGroupSyncStates() {
			if state.ControllerUserID == t.Machine {
				own = true
				ready = ready || state.State == "ready"
			}
		}
		if own && !ready || !own && !client.InitialSyncProgress().DiscoveryComplete {
			phase = "initializing"
		}
	}
	if e = s.hydrateInteractions(c, t, rows, &v); e != nil {
		return v, e
	}
	enrichCatalog(&v, runtime, s.targetAgents(t))
	v.Projection = m.Projection{Phase: phase, Coverage: "partial", Generation: t.Installation, ViewVersion: "0", StatusVersion: "0"}
	if conversation != "" {
		v.Projection = s.scopedProjection(t, conversation, "conversation", v.Projection)
	}
	v.Projection.ViewVersion = replicaVersion(projectionRows)
	return v, nil
}
func Project(runtime string, rows []ArchivedRow) (View, error) {
	groupRoots := make(map[string]bool)
	v := View{Conversations: []m.Conversation{}, Configs: map[string]m.EffectiveConfig{}, Members: map[string][]m.Member{}, Messages: []m.Message{}, Turns: []m.Turn{}, Items: map[string][]m.Item{}, itemsByMessage: map[messageIdentity][]m.Item{}, Activities: []m.ExecutionActivity{}}
	raw := []entry{}
	deleted := map[string]bool{}
	for _, r := range rows {
		p, e := payload(r.Row)
		if e != nil {
			return v, e
		}
		raw = append(raw, entry{r.Row, p})
		if r.Row.Source == "store" && r.Row.DataType == "conversation" && (p["op"] == "delete" || number(p["deleted_at"]) != "0") {
			deleted[text(p["conversation_id"])] = true
		}
	}
	visible := raw[:0]
	for _, x := range raw {
		blocked := false
		for _, id := range []string{text(x.p["conversation_id"]), text(x.p["root_conversation_id"]), text(x.p["source_conversation_id"]), text(x.p["presentation_conversation_id"]), x.row.RootConversationID} {
			if deleted[id] {
				blocked = true
			}
		}
		if !blocked {
			visible = append(visible, x)
		}
	}
	raw = visible
	for _, x := range raw {
		p, r := x.p, x.row
		if r.Source != "store" || p["op"] == "delete" {
			continue
		}
		conversation := str(p["root_conversation_id"], str(r.RootConversationID, text(p["conversation_id"])))
		switch r.DataType {
		case "conversation":
			role := text(p["conversation_role"])
			if role != "primary" && role != "group" {
				continue
			}
			id := text(p["conversation_id"])
			if id == "" {
				return v, failure("PROTOCOL_ERROR")
			}
			mode := "single"
			if role == "group" {
				mode = "group"
				groupRoots[id] = true
			}
			state := "idle"
			if p["status"] == "running" {
				state = "running"
			} else if p["status"] == "session_error" {
				state = "error"
			}
			desired := m.ConversationSettings{}
			if s := text(p["model"]); s != "" {
				desired.ModelID = &s
			}
			if s := text(p["permission_preset"]); s == "ask" || s == "approve-for-me" || s == "full-access" {
				desired.PermissionPreset = &s
			}
			sum := sha256.Sum256([]byte(text(p["model"]) + "\x00" + text(p["permission_preset"])))
			version := "cfg:" + hex.EncodeToString(sum[:])
			if mode == "group" {
				version = ""
				if p["group_config_revision"] != nil {
					version = number(p["group_config_revision"])
				}
			}
			v.Configs[id] = m.EffectiveConfig{Desired: desired, Revision: string(r.ID), WriteVersion: version, Application: "unknown"}
			v.Conversations = append(v.Conversations, m.Conversation{ConversationRef: ref(runtime, id), Name: text(p["name"]), Mode: mode, AgentID: text(p["agent_id"]), Revision: string(r.ID), ExecutionState: state, Availability: "unknown", Archived: number(p["archived"]) == "1", Pinned: number(p["pinned"]) == "1", LastActivityAt: number(p["last_activity_at"]), Capabilities: m.ConversationCapabilities{Send: yes(), Configure: m.Capability{Supported: p["conversation_kind"] != "voice_call" && version != ""}, Members: m.Capability{Supported: mode == "group"}}})
		case "conversation_member":
			actor := m.Actor{Kind: "unresolved"}
			if id := text(p["agent_identity_id"]); id != "" {
				actor = m.Actor{Kind: "agent", RuntimeID: runtime, AgentID: id}
			}
			status := str(p["status"], "active")
			if number(p["removed_at"]) != "0" {
				status = "removed"
			}
			role := "participant"
			if p["role"] == "coordinator" {
				role = "coordinator"
			}
			v.Members[conversation] = append(v.Members[conversation], m.Member{MemberID: text(p["member_id"]), Actor: actor, DisplayName: str(p["identity_name"], text(p["member_id"])), Role: role, Status: status, ModelID: text(p["model"]), Revision: string(r.ID)})
		case "conversation_message":
			if number(p["deleted_at"]) != "0" {
				continue
			}
			state := str(p["execution_status"], "unknown")
			if state == "running" {
				state = "streaming"
			}
			v.Messages = append(v.Messages, m.Message{ConversationRef: ref(runtime, text(p["conversation_id"])), MessageID: text(p["id"]), TurnID: text(p["turn_id"]), Sender: m.Sender{Actor: m.Actor{Kind: "unresolved"}, MemberID: text(p["member_id"]), DisplayName: "Agent"}, Blocks: Blocks(p["summary_output_json"]), State: state, Position: number(p["message_sequence"]), CreatedAt: number(p["created_at"]), Revision: number(p["revision"])})
		case "turn":
			state := str(p["status"], "unknown")
			if state == "error" {
				state = "failed"
			}
			v.Turns = append(v.Turns, m.Turn{ConversationRef: ref(runtime, conversation), TurnID: text(p["turn_id"]), MessageIDs: []string{}, State: state, Revision: string(r.ID), ErrorCode: text(p["error_code"])})
		}
	}
	for root, members := range v.Members {
		config := v.Configs[root]
		for i := range members {
			if config.WriteVersion != "" {
				members[i].WriteVersion = config.WriteVersion
			}
			// Only a group delegates desired model ownership to its coordinator.
			// A primary conversation retains its own model, including an absent one.
			if groupRoots[root] && members[i].Role == "coordinator" && members[i].Status != "removed" && members[i].ModelID != "" {
				s := members[i].ModelID
				config.Desired.ModelID = &s
			}
		}
		v.Members[root] = members
		v.Configs[root] = config
	}
	// 本次调用内构建临时索引，避免每条消息重复扫描 Turns 和全部原始行。
	type messageTurnKey struct{ conversation, turn string }
	turnIndex := map[messageTurnKey][]int{}
	for i := range v.Turns {
		turn := v.Turns[i]
		key := messageTurnKey{conversation: turn.ConversationID, turn: turn.TurnID}
		turnIndex[key] = append(turnIndex[key], i)
	}
	// bubble 按 conversation_id + message_id 定位，避免不同会话同消息 ID 互相覆盖。
	type bubbleKey struct{ conversation, message string }
	bubbles := map[bubbleKey]map[string]any{}
	for _, x := range raw {
		if x.row.DataType != "conversation_message" {
			continue
		}
		// 仅 string 消息 ID 参与匹配，与旧实现中接口相等比较的范围保持一致。
		if id, ok := x.p["id"].(string); ok {
			bubbles[bubbleKey{conversation: text(x.p["conversation_id"]), message: id}] = x.p
		}
	}
	// item 按 source_conversation_id + turn_id 分组，候选仍保持原始行顺序。
	type itemKey struct{ conversation, turn string }
	// itemScopeKey 复刻旧实现的接口相等语义：字符串与 json.Number 分开编码，其余类型不参与匹配。
	itemScopeKey := func(v any) (string, bool) {
		switch x := v.(type) {
		case string:
			return "s:" + x, true
		case json.Number:
			return "n:" + string(x), true
		default:
			return "", false
		}
	}
	items := map[itemKey][]entry{}
	for _, x := range raw {
		if x.row.Source != "store" || !isItem(x.row.DataType) {
			continue
		}
		conversation, ok := itemScopeKey(x.p["conversation_id"])
		if !ok {
			continue
		}
		turn, ok := x.p["turn_id"].(string)
		if !ok {
			continue
		}
		key := itemKey{conversation: conversation, turn: turn}
		items[key] = append(items[key], x)
	}
	for i := range v.Messages {
		msg := &v.Messages[i]
		if msg.Sender.MemberID == "__user__" {
			msg.Sender.DisplayName = "用户"
		}
		if msg.Sender.MemberID == "__system__" {
			msg.Sender.Actor.Kind = "system"
		}
		for _, member := range v.Members[msg.ConversationID] {
			if member.MemberID == msg.Sender.MemberID {
				msg.Sender.Actor = member.Actor
				msg.Sender.DisplayName = member.DisplayName
			}
		}
		for _, j := range turnIndex[messageTurnKey{conversation: msg.ConversationID, turn: msg.TurnID}] {
			v.Turns[j].MessageIDs = append(v.Turns[j].MessageIDs, msg.MessageID)
		}
		v.Items[msg.MessageID] = []m.Item{}
		bubble := bubbles[bubbleKey{conversation: msg.ConversationID, message: msg.MessageID}]
		candidates := []entry{}
		// 缺少 source_conversation_id 的 bubble 不关联任何 item，避免跨会话串项。
		if source, ok := itemScopeKey(bubble["source_conversation_id"]); ok {
			candidates = items[itemKey{conversation: source, turn: msg.TurnID}]
		}
		var first, last string
		for _, x := range candidates {
			if x.p["msg_id"] == bubble["start_item_id"] {
				first = number(x.p["position"])
			}
			if x.p["msg_id"] == bubble["end_item_id"] {
				last = number(x.p["position"])
			}
		}
		if first != "" && last != "" {
			for _, x := range candidates {
				p := x.p
				position := number(p["position"])
				if compare(position, first) < 0 || compare(position, last) > 0 || p["op"] == "delete" || number(p["deleted_at"]) != "0" {
					continue
				}
				if p["kind"] != "assistant_message" && p["kind"] != "user_message" {
					continue
				}
				v.Items[msg.MessageID] = append(v.Items[msg.MessageID], m.Item{ItemID: text(p["msg_id"]), TurnID: msg.TurnID, MessageID: msg.MessageID, Blocks: Blocks(p["data_json"]), State: str(p["status"], "unknown"), Position: position, Revision: string(x.row.ID)})
			}
		}
		// 同 messageID 的另一会话不能覆盖本消息详情；切片仅属于当前投影快照。
		v.itemsByMessage[messageIdentity{msg.ConversationID, msg.MessageID}] = v.Items[msg.MessageID]
	}
	projectHub(runtime, raw, &v)
	enrichWebProjection(runtime, raw, &v)
	v.Interactions = interactions(runtime, raw)
	sort.Slice(v.Messages, func(i, j int) bool {
		a, b := v.Messages[i], v.Messages[j]
		if a.ConversationID != b.ConversationID {
			return a.ConversationID < b.ConversationID
		}
		return compare(a.Position, b.Position) < 0
	})
	return v, nil
}
func isItem(t string) bool {
	return t == "turn_item" || t == "text_delta" || t == "text_final" || t == "user_message" || t == "reasoning" || t == "interaction_card" || t == "error" || t == "interjection"
}
func projectHub(runtime string, raw []entry, v *View) {
	groups := map[string][]entry{}
	blocked := map[string]bool{}
	for _, x := range raw {
		if x.row.DataType == "conversation_message" {
			p := x.p
			var summary any
			if s, ok := p["summary_output_json"].(string); ok {
				_ = decode([]byte(s), &summary)
			}
			if p["op"] == "delete" || number(p["deleted_at"]) != "0" || obj(summary)["contentRedacted"] == true {
				blocked[str(p["source_conversation_id"], text(p["conversation_id"]))+"/"+text(p["turn_id"])] = true
			}
		}
	}
	// Apply whole-run redaction and whole-message user suppression before text projection.
	users := map[string]bool{}
	for _, x := range raw {
		if x.row.Source != "hub" || x.row.DataType != "hub_frame" {
			continue
		}
		p := x.p
		b := obj(p["body"])
		run := str(p["run_id"], str(b["runId"], x.row.TurnID))
		child := text(p["conversation_id"])
		if b["contentRedacted"] == true {
			blocked[child+"/"+run] = true
		}
		if b["role"] == "user" || p["user_input"] == true {
			users[child+"/"+run+"/"+str(p["message_id"], text(b["messageId"]))] = true
		}
	}
	for _, x := range raw {
		p := x.p
		if x.row.Source != "hub" || x.row.DataType != "hub_frame" || p["visibility"] != "public" {
			continue
		}
		child := text(p["conversation_id"])
		root := text(p["presentation_conversation_id"])
		if root == "" && child == x.row.RootConversationID {
			root = child
		}
		run := str(p["run_id"], str(obj(p["body"])["runId"], x.row.TurnID))
		if root == "" || root != x.row.RootConversationID || run == "" || blocked[child+"/"+run] {
			continue
		}
		body := obj(p["body"])
		if users[child+"/"+run+"/"+str(p["message_id"], text(body["messageId"]))] || (text(body["runId"]) != "" && body["runId"] != run) || (x.row.TurnID != "" && x.row.TurnID != run) || (text(p["message_id"]) != "" && text(body["messageId"]) != "" && p["message_id"] != body["messageId"]) || body["type"] != p["frame_type"] || body["role"] == "user" || p["user_input"] == true || body["contentRedacted"] == true {
			continue
		}
		if _, e := uintText(p["sequence"]); e != nil {
			continue
		}
		p2 := map[string]any{}
		for k, v := range p {
			p2[k] = v
		}
		p2["run_id"] = run
		x.p = p2
		key := root + "/" + child + "/" + run
		groups[key] = append(groups[key], x)
	}
	for _, events := range groups {
		sort.Slice(events, func(i, j int) bool {
			if c := compare(number(events[i].p["sequence"]), number(events[j].p["sequence"])); c != 0 {
				return c < 0
			}
			return compare(string(events[i].row.ID), string(events[j].row.ID)) > 0
		})
		seen := map[string]string{}
		conflict := false
		ordered := []entry{}
		for _, x := range events {
			seq := number(x.p["sequence"])
			raw, _ := json.Marshal(x.p)
			if old, ok := seen[seq]; ok {
				if old != string(raw) {
					conflict = true
				}
				continue
			}
			seen[seq] = string(raw)
			ordered = append(ordered, x)
		}
		if conflict {
			continue
		}
		events = ordered
		activities := map[string]*m.ExecutionActivity{}
		textGroups := map[string][]entry{}
		terminal := ""
		for _, x := range events {
			p := x.p
			body := obj(p["body"])
			typ := text(p["frame_type"])
			root := str(p["presentation_conversation_id"], text(p["conversation_id"]))
			run := text(p["run_id"])
			seq := number(p["sequence"])
			kind := "status"
			switch {
			case strings.HasPrefix(typ, "TEXT_MESSAGE_"):
				kind = "text"
			case strings.HasPrefix(typ, "REASONING_"):
				kind = "reasoning"
			case strings.HasPrefix(typ, "TOOL_CALL_"):
				kind = "tool"
			case typ == "RUN_ERROR":
				kind = "error"
			}
			id := str(p["message_id"], text(body["messageId"]))
			if kind == "tool" {
				id = text(body["toolCallId"])
			}
			if kind == "status" || kind == "error" {
				id = seq
			}
			if id == "" {
				continue
			}
			key := kind + "/" + id
			a := activities[key]
			if a == nil {
				a = &m.ExecutionActivity{ConversationRef: ref(runtime, root), ActivityID: text(p["conversation_id"]) + "/" + run + "/" + key, TurnID: run, Kind: kind, Name: typ, State: "running", Sequence: seq}
				if kind == "tool" {
					a.ToolCallID = id
				}
				activities[key] = a
			}
			a.FrameCount++
			a.Revision = seq
			if kind == "text" || kind == "reasoning" {
				if delta, ok := body["delta"].(string); ok {
					if body["replace"] == true {
						a.Text = delta
					} else {
						a.Text += delta
					}
				}
				if strings.HasSuffix(typ, "_END") {
					a.State = "completed"
				}
				if typ == "REASONING_MESSAGE_END" && text(body["content"]) != "" {
					a.Text = text(body["content"])
				}
			} else if kind == "tool" {
				a.Name = str(body["toolCallName"], a.Name)
				if typ == "TOOL_CALL_ARGS" {
					a.Text += text(body["delta"])
				}
				if typ == "TOOL_CALL_RESULT" {
					raw, _ := json.Marshal(body["content"])
					a.Result = string(raw)
					a.State = "completed"
					if body["isError"] == true {
						a.State = "failed"
					}
				}
				if typ == "TOOL_CALL_END" {
					a.State = "completed"
				}
			} else {
				a.Text = text(body["message"])
				a.State = "completed"
				if kind == "error" {
					a.State = "failed"
				}
			}
			if kind == "text" {
				textGroups[id] = append(textGroups[id], x)
			}
			if typ == "RUN_FINISHED" {
				terminal = "completed"
			}
			if typ == "RUN_ERROR" {
				terminal = "failed"
			}
		}
		for _, a := range activities {
			if terminal != "" && a.State == "running" {
				a.State = terminal
			}
			v.Activities = append(v.Activities, *a)
		}
		for native, frames := range textGroups {
			var start *entry
			content := ""
			ended := false
			for i := range frames {
				x := &frames[i]
				body := obj(x.p["body"])
				switch x.p["frame_type"] {
				case "TEXT_MESSAGE_START":
					if body["role"] == "assistant" {
						start = x
					}
				case "TEXT_MESSAGE_CONTENT":
					if body["replace"] == true {
						content = text(body["delta"])
					} else {
						content += text(body["delta"])
					}
				case "TEXT_MESSAGE_END":
					ended = true
				}
			}
			if start == nil || content == "" {
				continue
			}
			p := start.p
			child := text(p["conversation_id"])
			root := str(p["presentation_conversation_id"], child)
			run := text(p["run_id"])
			item := child + ":" + native
			if !strings.HasPrefix(native, "msg_") {
				item = child + ":msg_" + native
			}
			owners := []int{}
			candidates := false
			for i := range v.Messages {
				msg := &v.Messages[i]
				if msg.ConversationID != root || msg.TurnID != run || msg.Sender.MemberID == "__user__" {
					continue
				}
				for _, x := range raw {
					if x.row.DataType != "conversation_message" || x.p["id"] != msg.MessageID || x.p["source_conversation_id"] != child {
						continue
					}
					candidates = true
					if x.p["start_item_id"] == item || x.p["end_item_id"] == item || text(x.p["start_item_id"]) == "" && text(x.p["end_item_id"]) == "" && len(msg.Blocks) == 0 && (msg.State == "streaming" || msg.State == "pending") {
						owners = append(owners, i)
					}
				}
			}
			revision := "0"
			for _, frame := range frames {
				if compare(string(frame.row.ID), revision) > 0 {
					revision = string(frame.row.ID)
				}
			}
			if len(owners) == 1 {
				msg := &v.Messages[owners[0]]
				if len(msg.Blocks) == 0 && (msg.State == "streaming" || msg.State == "pending") {
					msg.Blocks = []m.Block{{Kind: "text", Text: content}}
					msg.Revision = revision
				}
				continue
			}
			if candidates {
				continue
			}
			state := "streaming"
			if ended {
				state = "completed"
			}
			id := "live:" + child + ":" + run + ":" + native
			v.Messages = append(v.Messages, m.Message{ConversationRef: ref(runtime, root), MessageID: id, TurnID: run, Sender: m.Sender{Actor: m.Actor{Kind: "unresolved"}, DisplayName: "Agent"}, Blocks: []m.Block{{Kind: "text", Text: content}}, State: state, Position: number(p["sequence"]), CreatedAt: number(p["timestamp"]), Revision: revision})
			v.Items[id] = []m.Item{{ItemID: item, TurnID: run, MessageID: id, Blocks: []m.Block{{Kind: "text", Text: content}}, State: state, Position: number(p["sequence"]), Revision: revision}}
			v.itemsByMessage[messageIdentity{root, id}] = v.Items[id]
		}
	}
}

// replicaVersion identifies the complete visible replica, including source domains
// and visibility removals. Row IDs from different sources are not comparable clocks.
func replicaVersion(rows []ArchivedRow) string {
	encoded := make([]string, 0, len(rows))
	for _, row := range rows {
		b, _ := json.Marshal(row)
		encoded = append(encoded, string(b))
	}
	sort.Strings(encoded)
	b, _ := json.Marshal(encoded)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
