package business

import (
	"context"
	"encoding/json"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type liveEntry struct {
	item              m.LiveProcessItem
	wire, alias, args string
	seq               string
	size              int
	baseline          bool
	changed           uint64
	boundary          toolBoundary
}
type liveAnchor struct {
	source, turn, member string
	blocked              bool
}
type liveRecovery struct {
	key      string
	at       time.Time
	attempts int
	verified bool
}
type liveRoot struct {
	streamBuffer               *historySnapshot
	runProgress                map[string]uint64
	clock                      uint64
	mu                         sync.Mutex
	target                     *Target
	ref                        m.ConversationRef
	binding                    m.ConversationReadBinding
	refs                       int
	entries                    map[string]*liveEntry
	order                      []string
	seen                       map[string]string
	seenOrder                  []string
	seenBytes                  int
	floors                     map[string]string
	streams                    map[string]uint64
	anchors                    map[string]liveAnchor
	blocked, users, assistants map[string]bool
	revision, progress         uint64
	generation                 string
	reason                     string
	bytes                      int
	denied                     bool
	diagnostics                m.LiveProcessDiagnostics
	recovery                   map[string]liveRecovery
	window                     time.Time
	recoveries                 int
}

func newLiveRoot(t *Target, r m.ConversationRef, b m.ConversationReadBinding) *liveRoot {
	return &liveRoot{runProgress: map[string]uint64{}, target: t, ref: r, binding: b, entries: map[string]*liveEntry{}, seen: map[string]string{}, floors: map[string]string{}, streams: map[string]uint64{}, anchors: map[string]liveAnchor{}, blocked: map[string]bool{}, users: map[string]bool{}, assistants: map[string]bool{}, generation: uuid.NewString(), reason: "LIVE_OBSERVATION", recovery: map[string]liveRecovery{}}
}
func liveKey(v ...string) string { b, _ := CanonicalJSON(v); return string(b) }
func liveTerminal(v string) bool {
	return v == "completed" || v == "failed" || v == "cancelled" || v == "interrupted"
}
func livePartial(reason string) m.Coverage { return m.Coverage{State: "partial", ReasonCode: reason} }
func liveID(v any) string {
	s, ok := v.(string)
	if !ok || s == "" || len([]rune(s)) > 256 || strings.ContainsAny(s, "\x00\n\r\t\x7f") {
		return ""
	}
	for _, r := range s {
		if r < 32 {
			return ""
		}
	}
	return s
}
func (r *liveRoot) gap(reason string) {
	r.revision++
	r.generation = uuid.NewString()
	r.progress = 0
	r.reason = reason
	r.diagnostics.Gaps = min(1000000, r.diagnostics.Gaps+1)
	for _, e := range r.entries {
		if !liveTerminal(e.item.State) {
			e.baseline = true
		}
	}
}
func (r *liveRoot) limit() { r.diagnostics.Limited = true; r.reason = "DISPLAY_BUDGET"; r.revision++ }
func (r *liveRoot) deny() {
	r.entries = map[string]*liveEntry{}
	r.order = nil
	r.bytes = 0
	r.denied = true
	r.reason = "CONTENT_UNAVAILABLE"
	r.revision++
}
func (r *liveRoot) block(source, run string) {
	if len(r.blocked) >= 1024 {
		r.deny()
		return
	}
	r.blocked[liveKey(source, run)] = true
	for key, e := range r.entries {
		if e.item.SourceConversationID == source && (e.item.RunID == run || e.item.TurnID == run || e.alias == run) {
			r.bytes -= e.size
			delete(r.entries, key)
		}
	}
	r.reason = "CONTENT_UNAVAILABLE"
	r.revision++
}
func (r *liveRoot) store(rows []Row) {
	for _, row := range rows {
		if row.Source != "store" {
			continue
		}
		var p map[string]any
		err := decode([]byte(row.Payload), &p)
		if err != nil || p == nil {
			continue
		}
		if row.DataType == "conversation" && p["conversation_id"] == r.ref.ConversationID && (p["op"] == "delete" || number(p["deleted_at"]) != "0") {
			r.deny()
			return
		}
		if row.DataType != "conversation_message" || p["conversation_id"] != r.ref.ConversationID {
			continue
		}
		id := text(p["id"])
		a := r.anchors[id]
		source := str(p["source_conversation_id"], a.source)
		turn := str(p["turn_id"], a.turn)
		blocked := p["op"] == "delete" || number(p["deleted_at"]) != "0" || looseObject(p["summary_output_json"])["contentRedacted"] == true
		if source == "" || turn == "" {
			if blocked {
				r.deny()
				return
			}
			continue
		}
		r.anchors[id] = liveAnchor{source, turn, str(p["member_id"], a.member), blocked}
		if blocked {
			r.block(source, turn)
		}
	}
	if len(r.anchors) > 1152 {
		for k := range r.anchors {
			retained := false
			for _, e := range r.entries {
				if e.item.MessageID == k {
					retained = true
					break
				}
			}
			if !retained {
				delete(r.anchors, k)
			}
			if len(r.anchors) <= 1152 {
				break
			}
		}
	}
}
func (r *liveRoot) consume(row Row, live bool) {
	r.diagnostics.Received = min(1000000, r.diagnostics.Received+1)
	reject := func() { r.diagnostics.Rejected = min(1000000, r.diagnostics.Rejected+1) }
	if r.denied || row.Source != "hub" || row.DataType != "hub_frame" || row.RootConversationID != r.ref.ConversationID || len(row.Payload) > 1000000 {
		reject()
		return
	}
	var f map[string]any
	if decode([]byte(row.Payload), &f) != nil {
		reject()
		return
	}
	b := obj(f["body"])
	source, run := liveID(f["conversation_id"]), str(f["run_id"], str(b["runId"], row.TurnID))
	root := text(f["presentation_conversation_id"])
	if root == "" && source == r.ref.ConversationID {
		root = source
	}
	typ := text(f["frame_type"])
	if len(b) == 0 || source == "" || liveID(run) == "" || f["visibility"] != "public" || root != r.ref.ConversationID || typ == "" || b["type"] != typ || b["runId"] != nil && b["runId"] != "" && b["runId"] != run || row.TurnID != "" && row.TurnID != run {
		reject()
		return
	}
	alias := str(b["clientRunId"], str(b["client_run_id"], str(obj(b["value"])["clientRunId"], text(obj(b["value"])["client_run_id"]))))
	if b["contentRedacted"] == true {
		r.block(source, run)
		if alias != "" {
			r.block(source, alias)
		}
		return
	}
	wire := str(f["message_id"], text(b["messageId"]))
	userKey := liveKey(source, run, wire)
	if f["user_input"] == true || b["role"] == "user" {
		if len(r.users) >= 4096 {
			r.limit()
			return
		}
		r.users[userKey] = true
		return
	}
	if r.blocked[liveKey(source, run)] || r.blocked[liveKey(source, alias)] || r.users[userKey] {
		return
	}
	if typ == "TEXT_MESSAGE_START" && b["role"] == "assistant" {
		if len(r.assistants) >= 4096 {
			r.limit()
			return
		}
		r.assistants[userKey] = true
	}
	if strings.HasPrefix(typ, "TEXT_MESSAGE_") && !r.assistants[userKey] {
		reject()
		return
	}
	seq, e := uintText(f["sequence"])
	if e != nil {
		reject()
		return
	}
	owner, event := liveKey(source, run), liveKey(source, run, seq)
	if floor, ok := r.floors[owner]; ok && compare(seq, floor) <= 0 {
		r.diagnostics.Duplicates++
		return
	}
	if old, ok := r.seen[event]; ok {
		if old != row.Payload {
			r.gap("CONFLICTING_EVENT")
		} else {
			r.diagnostics.Duplicates++
		}
		return
	}
	r.seen[event] = row.Payload
	r.seenOrder = append(r.seenOrder, event)
	r.seenBytes += len(row.Payload)
	for len(r.seenOrder) > 4096 || r.seenBytes > 1048576 {
		k := r.seenOrder[0]
		r.seenOrder = r.seenOrder[1:]
		r.seenBytes -= len(r.seen[k])
		delete(r.seen, k)
		var parts []string
		_ = json.Unmarshal([]byte(k), &parts)
		if len(parts) == 3 {
			key := liveKey(parts[0], parts[1])
			if compare(parts[2], r.floors[key]) > 0 {
				r.floors[key] = parts[2]
			}
		}
		if len(r.floors) > 64 {
			for k := range r.floors {
				delete(r.floors, k)
				break
			}
		}
	}
	data := b
	snapshot := false
	if typ == "ACTIVITY_SNAPSHOT" {
		snapshot = b["activityType"] == "agent-gateway.tool-activity.v1" || b["activity_type"] == "agent-gateway.tool-activity.v1"
		for _, v := range []map[string]any{b, obj(b["metadata"]), obj(b["content"]), obj(b["activity"]), obj(obj(b["activity"])["metadata"])} {
			if v["activityType"] == "agent-gateway.tool.v1" || v["activity_type"] == "agent-gateway.tool.v1" {
				snapshot = true
			}
		}
		if snapshot {
			for _, v := range []map[string]any{obj(b["content"]), obj(b["snapshot"]), obj(obj(b["activity"])["content"]), obj(obj(b["activity"])["snapshot"]), obj(b["activity"])} {
				if len(v) > 0 {
					data = v
					break
				}
			}
		}
	}
	toolID := str(b["toolCallId"], str(data["toolCallId"], str(data["tool_call_id"], str(data["entityId"], str(data["entity_id"], text(b["entityId"]))))))
	if text(f["message_id"]) != "" && text(b["messageId"]) != "" && f["message_id"] != b["messageId"] {
		r.gap("CONFLICTING_IDENTITY")
		return
	}
	kind := ""
	switch {
	case strings.HasPrefix(typ, "REASONING_MESSAGE_"):
		kind = "reasoning"
	case strings.HasPrefix(typ, "TEXT_MESSAGE_"):
		kind = "progress_text"
	case strings.HasPrefix(typ, "TOOL_CALL_") || snapshot:
		kind = "tool"
	case typ == "RUN_ERROR":
		kind = "error"
	}
	if kind == "" {
		return
	}
	identity := wire
	if kind == "tool" {
		identity = toolID
	} else if kind == "error" {
		identity = seq
	}
	if liveID(identity) == "" {
		reject()
		return
	}
	key := liveKey(source, run, kind, identity)
	entry := r.entries[key]
	if entry == nil {
		matches := []string{}
		for k, e := range r.entries {
			if e.item.CanonicalItemID != "" && e.item.Kind == kind && e.item.SourceConversationID == source && (e.item.TurnID == run || e.item.TurnID == alias) && (liveMatches(e.item.CanonicalItemID, source, identity, run) || kind == "tool" && e.item.ToolCallID == toolID) {
				matches = append(matches, k)
			}
		}
		if len(matches) == 1 {
			key = matches[0]
			entry = r.entries[key]
			entry.wire = identity
			entry.baseline = true
		}
	}

	if entry != nil && entry.baseline && strings.HasSuffix(typ, "_START") && !liveTerminal(entry.item.State) {
		entry.baseline = false
		entry.args = ""
		entry.boundary = toolBoundary{}
		entry.item.State = "running"
		entry.item.Payload = m.ProcessPayload{Kind: kind}
	}
	if entry != nil && entry.baseline && (strings.HasSuffix(typ, "_CONTENT") || typ == "TOOL_CALL_ARGS" || typ == "TOOL_CALL_CHUNK") && b["replace"] != true {
		reject()
		return
	}
	if entry != nil && compare(seq, entry.seq) <= 0 {
		r.diagnostics.Duplicates++
		return
	}
	if entry == nil {
		runs := map[string]bool{}
		for _, x := range r.entries {
			if !liveTerminal(x.item.State) {
				runs[liveKey(x.item.SourceConversationID, x.item.RunID)] = true
			}
		}
		if len(r.entries) >= 1024 || len(runs) >= 8 && !runs[owner] {
			r.limit()
			return
		}
		entry = &liveEntry{wire: identity, item: m.LiveProcessItem{ProcessID: key, SourceConversationID: source, RunID: run, Scope: "unknown", Kind: kind, Payload: m.ProcessPayload{Kind: kind}, Order: seq, OrderDomain: "hub", State: "running", Coverage: livePartial("LIVE_OBSERVATION")}}
		if kind == "tool" {
			entry.item.ToolCallID = toolID
			r.diagnostics.Tools++
		}
		if kind == "reasoning" {
			r.diagnostics.Reasoning++
		}
	}
	item := entry.item
	item.Revision = strconv.FormatUint(r.revision+1, 10)
	item.Coverage = livePartial("LIVE_OBSERVATION")
	legacyKind := kind
	if kind == "progress_text" {
		legacyKind = "text"
	}
	item.LegacyActivityID = liveKey(r.ref.ConversationID, source, run, legacyKind, identity)
	if alias != "" {
		if item.Scope == "message" && item.TurnID != alias {
			r.gap("CONFLICTING_IDENTITY")
			return
		}
		entry.alias = alias
	}
	switch kind {
	case "reasoning", "progress_text":
		if liveTerminal(item.State) && !strings.HasSuffix(typ, "_END") {
			return
		}
		previous := item.Payload.Text
		if kind == "progress_text" {
			previous = ""
			for _, b := range item.Payload.Blocks {
				if b.Kind == "text" {
					previous += b.Text
				}
			}
		}
		next := previous
		if delta, ok := b["delta"].(string); ok {
			if b["replace"] == true {
				next = delta
			} else {
				next += delta
			}
		}
		if strings.HasSuffix(typ, "_END") {
			if content, ok := b["content"].(string); ok && len(content) >= len(next) {
				next = content
			}
			item.State = "completed"
		}
		item.Payload = m.ProcessPayload{Kind: kind}
		if kind == "reasoning" {
			item.Payload.SetText(next)
		} else {
			item.Payload.Blocks = []m.Block{}
			if next != "" {
				item.Payload.Blocks = append(item.Payload.Blocks, m.Block{Kind: "text", Text: next})
			}
		}
	case "tool":
		p := item.Payload
		state := obj(data["state"])
		if st := obj(obj(data["part"])["state"]); len(st) > 0 {
			state = st
		}
		if name := str(data["toolCallName"], str(data["toolName"], str(data["tool"], text(data["name"])))); liveID(name) != "" {
			p.Name = name
		}
		input := data["input"]
		if input == nil {
			input = data["args"]
		}
		if input == nil {
			input = state["input"]
		}
		if input != nil {
			p.Input = input
		}
		if typ == "TOOL_CALL_ARGS" || typ == "TOOL_CALL_CHUNK" {
			if delta, ok := b["delta"].(string); ok {
				if b["replace"] == true {
					entry.args = ""
					entry.boundary = toolBoundary{}
				}
				entry.args += delta
				if len(entry.args) > 262144 {
					entry.args = ""
					r.limit()
					return
				}
				p.Input = entry.args
				if entry.boundary.push(delta) {
					var parsed any
					if decode([]byte(entry.args), &parsed) == nil {
						p.Input = parsed
					}
				}
			}
		}
		status := liveToolStatus(str(data["status"], str(data["toolStatus"], str(data["tool_status"], text(state["status"])))))
		if snapshot && status != "unknown" {
			item.State = status
		}
		if typ == "TOOL_CALL_START" && !liveTerminal(item.State) {
			item.State = "running"
		}
		if typ == "TOOL_CALL_RESULT" {
			result := b["result"]
			if result == nil {
				result = b["content"]
			}
			if result == nil {
				result = state["output"]
			}
			if result != nil {
				p.Output = result
			}
			if item.State != "failed" && item.State != "cancelled" {
				item.State = status
				if status == "unknown" {
					item.State = "completed"
				}
				if b["isError"] == true || state["error"] != nil || data["error"] != nil {
					item.State = "failed"
				}
			}
		} else if output := state["output"]; output != nil {
			p.Output = output
		} else if data["output"] != nil {
			p.Output = data["output"]
		}
		if state["error"] != nil {
			p.Error = state["error"]
			item.State = "failed"
		} else if data["error"] != nil {
			p.Error = data["error"]
			item.State = "failed"
		}
		p.Truncated = data["isOutputTruncated"] == true || data["is_output_truncated"] == true
		timing := obj(state["time"])
		if len(timing) == 0 {
			timing = obj(data["timing"])
		}
		if len(timing) == 0 {
			timing = obj(data["time"])
		}
		item.Timing = Timing(timing)
		item.Payload = p
		if snapshot || typ == "TOOL_CALL_RESULT" {
			entry.args = ""
			entry.boundary = toolBoundary{}
		}
	case "error":
		item.State = "failed"
		item.Payload = m.ProcessPayload{Kind: "error", Text: text(b["message"])}
	}
	bytes, _ := json.Marshal(item.Payload)
	size := len(bytes) + len(entry.args)
	if len(bytes) > 262144 || size > 524288 || r.bytes-entry.size+size > 7340032 {
		entry.args = ""
		r.limit()
		return
	}
	if live && (kind == "tool" || kind == "progress_text") {
		r.progress++
		item.LiveProgress = &m.LiveProgress{Generation: r.generation, Revision: strconv.FormatUint(r.progress, 10)}
	}
	r.bytes += size - entry.size
	entry.size = size
	entry.seq = seq
	entry.item = item
	entry.changed = r.revision + 1
	if _, ok := r.entries[key]; !ok {
		r.order = append(r.order, key)
	}
	r.entries[key] = entry
	r.clock++
	r.runProgress[liveKey(source, run)] = r.clock
	if alias != "" {
		r.runProgress[liveKey(source, alias)] = r.clock
	}
	if len(r.runProgress) > 256 {
		for k := range r.runProgress {
			delete(r.runProgress, k)
			break
		}
	}
	r.revision++
	r.diagnostics.Accepted = min(1000000, r.diagnostics.Accepted+1)
}
func liveToolStatus(v string) string {
	switch strings.ToLower(v) {
	case "complete", "completed", "done", "success", "succeeded", "ok":
		return "completed"
	case "error", "failed", "failure", "errored":
		return "failed"
	case "cancelled", "canceled", "aborted", "cancel", "abort":
		return "cancelled"
	case "pending":
		return "pending"
	case "running", "streaming":
		return "running"
	case "interrupted":
		return "interrupted"
	}
	return "unknown"
}
func liveMatches(item, source, wire, run string) bool {
	normalized := wire
	if !strings.HasPrefix(wire, "msg_") && !strings.HasPrefix(wire, "tool_") && !strings.HasPrefix(wire, "perm_") && !strings.HasPrefix(wire, "ques_") {
		normalized = "msg_" + wire
	}
	return item == normalized || item == source+":"+normalized || run != "" && item == source+":"+normalized+"~"+run
}
func (r *liveRoot) reconcile(v View, fresh uint64) {
	if r.denied {
		return
	}
	for _, e := range r.entries {
		for _, t := range v.Turns {
			if t.ConversationID == r.ref.ConversationID && (t.TurnID == e.alias || t.TurnID == e.item.RunID) {
				if e.item.Scope == "message" && e.item.TurnID != t.TurnID {
					r.gap("CONFLICTING_IDENTITY")
					continue
				}
				if e.item.TurnID != t.TurnID {
					e.item.TurnID = t.TurnID
					e.item.Scope = "turn"
					r.revision++
				}
				if liveTerminal(t.State) && (e.item.State == "running" || e.item.State == "pending") {
					e.item.State = "unknown"
					e.item.Coverage = livePartial("ITEM_OUTCOME_UNREPORTED")
					r.revision++
				}
			}
		}
	}
	for _, p := range v.Presentations {
		a, ok := r.anchors[p.Message.MessageID]
		if !ok || a.blocked || p.Message.ConversationID != r.ref.ConversationID || p.Message.TurnID != a.turn {
			continue
		}
		if p.Answer.Coverage.ReasonCode == "CONTENT_REDACTED" || p.Process.Coverage.ReasonCode == "CONTENT_REDACTED" {
			r.block(a.source, a.turn)
			continue
		}
		for _, i := range p.Process.Items {
			matches := []*liveEntry{}
			for _, e := range r.entries {
				if e.item.Kind == i.Kind && e.item.SourceConversationID == a.source && (e.item.TurnID == a.turn || e.item.RunID == a.turn || e.alias == a.turn) && (liveMatches(i.ItemID, a.source, e.wire, e.item.RunID) || i.ToolCallID != "" && i.ToolCallID == e.item.ToolCallID) {
					matches = append(matches, e)
				}
			}
			if len(matches) != 1 {
				continue
			}
			e := matches[0]
			if e.item.CanonicalRevision != "" && compare(i.Revision, e.item.CanonicalRevision) < 0 {
				continue
			}
			next := e.item
			next.Scope = "message"
			next.MessageID = p.Message.MessageID
			next.TurnID = a.turn
			next.MemberID = a.member
			next.CanonicalItemID = i.ItemID
			next.CanonicalRevision = i.Revision
			next.Order = i.Order
			next.OrderDomain = "canonical"
			if fresh > 0 && e.changed <= fresh && p.Process.Coverage.State == "complete" {
				next.State = i.State
				next.Payload = i.Payload
				next.Timing = i.Timing
				next.Coverage = p.Process.Coverage
				e.baseline = false
			}
			old, _ := CanonicalJSON(e.item)
			new, _ := CanonicalJSON(next)
			if string(old) != string(new) {
				bytes, _ := json.Marshal(next.Payload)
				if len(bytes) > 262144 || r.bytes-e.size+len(bytes) > 7340032 {
					r.limit()
					continue
				}
				r.bytes += len(bytes) - e.size
				e.size = len(bytes)
				e.item = next
				r.revision++
			}
		}
		if fresh > 0 && p.Answer.State == "final" && p.Answer.Coverage.State == "complete" && (liveTerminal(p.Message.State) || p.Message.State == "folded") {
			for key, e := range r.entries {
				if e.item.Kind != "progress_text" || e.item.SourceConversationID != a.source || e.changed > fresh || e.item.TurnID != a.turn && e.item.RunID != a.turn && e.alias != a.turn {
					continue
				}
				for _, id := range p.Answer.ItemIDs {
					if liveMatches(id, a.source, e.wire, e.item.RunID) {
						delete(r.entries, key)
						r.bytes -= e.size
						r.revision++
						break
					}
				}
			}
		}
	}
}
func (r *liveRoot) recovered(p m.MessagePresentation, source string, at uint64) {
	if r.denied || p.Message.ConversationID != r.ref.ConversationID || p.Message.RuntimeID != r.ref.RuntimeID {
		return
	}
	r.anchors[p.Message.MessageID] = liveAnchor{source, p.Message.TurnID, p.Message.Sender.MemberID, false}
	r.reconcile(View{Presentations: []m.MessagePresentation{p}}, at)
	for _, i := range p.Process.Items {
		if i.Kind != "reasoning" && i.Kind != "tool" && i.Kind != "progress_text" && i.Kind != "error" {
			continue
		}
		found := false
		for _, e := range r.entries {
			if e.item.MessageID == p.Message.MessageID && e.item.CanonicalItemID == i.ItemID {
				found = true
				break
			}
		}
		if found || r.blocked[liveKey(source, p.Message.TurnID)] {
			continue
		}
		key := liveKey("canonical", p.Message.MessageID, i.ItemID)
		b, _ := json.Marshal(i.Payload)
		if len(r.entries) >= 1024 || len(b) > 262144 || r.bytes+len(b) > 7340032 {
			r.limit()
			continue
		}
		r.entries[key] = &liveEntry{wire: i.ItemID, size: len(b), item: m.LiveProcessItem{ProcessID: key, SourceConversationID: source, TurnID: p.Message.TurnID, Scope: "message", MessageID: p.Message.MessageID, MemberID: i.MemberID, CanonicalItemID: i.ItemID, CanonicalRevision: i.Revision, ToolCallID: i.ToolCallID, Kind: i.Kind, Payload: i.Payload, Order: i.Order, OrderDomain: "canonical", Revision: i.Revision, State: i.State, Timing: i.Timing, Coverage: p.Process.Coverage}}
		r.order = append(r.order, key)
		r.bytes += len(b)
	}
	r.diagnostics.Recoveries++
	r.revision++
}
func (r *liveRoot) snapshot() m.LiveProcessSnapshot {
	items := []m.LiveProcessItem{}
	order := r.order[:0]
	for _, key := range r.order {
		if e := r.entries[key]; e != nil {
			items = append(items, e.item)
			order = append(order, key)
		}
	}
	r.order = order
	out := m.LiveProcessSnapshot{ConversationRef: r.ref, SchemaVersion: "1", LiveProgress: &m.LiveProgress{Generation: r.generation, Revision: strconv.FormatUint(r.progress, 10)}, Revision: strconv.FormatUint(r.revision, 10), Items: items, Coverage: livePartial(r.reason), Diagnostics: r.diagnostics}
	var copy m.LiveProcessSnapshot
	raw, _ := json.Marshal(out)
	_ = decode(raw, &copy)
	return copy
}

type toolBoundary struct {
	started, scalar, quoted, escaped, complete bool
	depth                                      int
}

func (b *toolBoundary) push(s string) bool {
	old := b.complete
	for _, c := range s {
		if !b.started {
			if strings.ContainsRune(" \r\n\t", c) {
				continue
			}
			b.started = true
			b.scalar = c != '{' && c != '[' && c != '"'
		}
		if b.scalar {
			continue
		}
		if b.quoted {
			if b.escaped {
				b.escaped = false
			} else if c == '\\' {
				b.escaped = true
			} else if c == '"' {
				b.quoted = false
				if b.depth == 0 {
					b.complete = true
				}
			}
		} else if c == '"' {
			b.quoted = true
		} else if c == '{' || c == '[' {
			b.depth++
		} else if c == '}' || c == ']' {
			b.depth = max(0, b.depth-1)
			if b.depth == 0 {
				b.complete = true
			}
		}
	}
	return b.scalar || b.complete && !old
}

func (s *Service) liveRoots(t *Target, root string) []*liveRoot {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	out := []*liveRoot{}
	for _, r := range s.live {
		if r.target == t && r.ref.ConversationID == root {
			out = append(out, r)
		}
	}
	return out
}
func (s *Service) publishLiveRows(t *Target, root string, rows []Row) {
	for _, r := range s.liveRoots(t, root) {
		r.mu.Lock()
		r.store(rows)
		for _, row := range rows {
			if row.Source == "hub" {
				r.consume(row, false)
			}
		}
		r.mu.Unlock()
	}
}
func (s *Service) liveStream(client *sdk.Client, event sdk.StreamEvent) {
	s.liveMu.Lock()
	roots := []*liveRoot{}
	for _, r := range s.live {
		if r.binding.GroupID == event.GroupID && r.target.Machine == event.SenderUserID {
			roots = append(roots, r)
		}
	}
	s.liveMu.Unlock()
	for _, r := range roots {
		if !s.targetCurrent(r.target) {
			continue
		}
		g, ok := client.GetGroupSyncState(event.GroupID)
		r.mu.Lock()
		if !ok || g.MembershipGeneration != r.binding.MembershipGeneration || g.ControllerUserID != r.binding.ControllerUserID {
			r.deny()
			r.mu.Unlock()
			continue
		}
		if event.Type != "packet" {
			delete(r.streams, liveKey(event.SenderUserID, event.Stream.ID))
			if event.Status != "closed" {
				r.gap("STREAM_GAP")
			}
			r.mu.Unlock()
			continue
		}
		key := liveKey(event.SenderUserID, event.Stream.ID)
		prior := r.streams[key]
		seq := event.Stream.Seq
		if seq <= prior {
			r.mu.Unlock()
			continue
		}
		if prior != 0 && seq != prior+1 {
			r.gap("STREAM_GAP")
			delete(r.streams, key)
			r.mu.Unlock()
			continue
		}
		if prior == 0 && seq != 1 {
			r.gap("MISSING_STREAM_START")
		}
		if len(r.streams) >= 64 && prior == 0 {
			r.limit()
			r.mu.Unlock()
			continue
		}

		if event.Stream.Phase == "end" {
			delete(r.streams, key)
		} else {
			r.streams[key] = seq
		}
		if r.streamBuffer == nil {
			r.streamBuffer = &historySnapshot{binding: r.binding, rows: map[string]ArchivedRow{}, chunks: map[string]map[int]Envelope{}}
		}
		if err := r.streamBuffer.consume(sdk.DurableMessage{GroupID: event.GroupID, SenderUserID: event.SenderUserID, Data: event.Data}); err != nil {
			r.gap("CONFLICTING_EVENT")
		} else {
			rows := []Row{}
			for _, v := range r.streamBuffer.rows {
				if v.Row.Source == "hub" {
					rows = append(rows, v.Row)
				}
			}
			sort.SliceStable(rows, func(i, j int) bool { return compare(string(rows[i].ID), string(rows[j].ID)) < 0 })
			for _, row := range rows {
				r.consume(row, true)
			}
			r.streamBuffer.rows = map[string]ArchivedRow{}
			r.streamBuffer.bytes = 0
		}

		r.mu.Unlock()
	}
	if len(roots) > 0 {
		s.signal()
	}
}
func (s *Service) SubscribeLiveProcess(ctx context.Context, ref m.ConversationRef, o m.SubscriptionListener[m.LiveProcessSnapshot]) (m.Subscription, error) {
	if ctx == nil || o.OnSnapshot == nil || o.OnError == nil {
		return nil, failure("INVALID_ARGUMENT")
	}
	t, e := s.Runtime(ctx, ref.RuntimeID)
	if e != nil {
		return nil, e
	}
	binding, e := s.ResolveConversationRead(ctx, m.ConversationReadQuery{RuntimeID: ref.RuntimeID, ConversationID: ref.ConversationID})
	if e != nil {
		return nil, e
	}
	key := liveKey(t.Tenant, t.RuntimeID, t.Installation, t.Session, ref.ConversationID)
	s.liveMu.Lock()
	if s.live == nil {
		s.live = map[string]*liveRoot{}
	}
	root := s.live[key]
	if root == nil {
		if len(s.live) >= 4 {
			s.liveMu.Unlock()
			return nil, failure("UNSUPPORTED")
		}
		root = newLiveRoot(t, ref, binding)
		s.live[key] = root
	}
	root.refs++
	s.liveMu.Unlock()
	life, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(s.life, cancel)
	var once sync.Once
	release := func() {
		once.Do(func() {
			cancel()
			stop()
			s.liveMu.Lock()
			root.refs--
			if root.refs == 0 {
				delete(s.live, key)
				root.mu.Lock()
				root.deny()
				root.seen = nil
				root.order = nil
				root.mu.Unlock()
			}
			s.liveMu.Unlock()
		})
	}
	sub := &groupSyncSubscription{stop: release}
	go func() {
		defer release()
		ticker := time.NewTicker(50 * time.Millisecond)
		defer ticker.Stop()
		last, version := "", ""
		seeded := false
		dirty := true
		var currentView View
		var recoveryAt time.Time
		var recoveryRevision uint64
		for {
			change := s.Changed()
			if life.Err() != nil {
				return
			}
			if !s.targetCurrent(t) {
				root.mu.Lock()
				root.deny()
				data := root.snapshot()
				root.mu.Unlock()
				safeLiveCall(func() {
					o.OnSnapshot(m.Snapshot[m.LiveProcessSnapshot]{Data: data, Projection: m.Projection{Phase: "unavailable", Coverage: "partial", Generation: t.Installation}})
				})
				safeLiveCall(func() { o.OnError(failure("FORBIDDEN")) })
				return
			}
			headerChanged := dirty
			if dirty {
				dirty = false
				v, err := s.ConversationView(life, ref.RuntimeID, ref.ConversationID)
				if err != nil {
					if life.Err() != nil {
						return
					}
					safeLiveCall(func() { o.OnError(err) })
					return
				}
				currentView = v
				if !seeded || version != v.Projection.ViewVersion {
					rows, err := s.rowsForConversation(life, t, ref.ConversationID)
					if err != nil {
						if life.Err() != nil {
							return
						}
						safeLiveCall(func() { o.OnError(err) })
						return
					}
					root.mu.Lock()
					all := []Row{}
					for _, r := range rows {
						all = append(all, r.Row)
					}
					root.store(all)
					sort.SliceStable(all, func(i, j int) bool { return compare(string(all[i].ID), string(all[j].ID)) < 0 })
					if !seeded {
						for _, row := range all {
							if row.Source == "hub" {
								root.consume(row, false)
							}
						}
					}
					root.reconcile(v, 0)
					root.mu.Unlock()
					version = v.Projection.ViewVersion
					seeded = true

				}
			}

			root.mu.Lock()
			revision := root.revision
			root.mu.Unlock()
			if headerChanged || revision != recoveryRevision || time.Since(recoveryAt) >= 5*time.Second {
				s.recoverLive(life, root, currentView)
				recoveryAt = time.Now()
				recoveryRevision = revision
			}
			if life.Err() != nil {
				return
			}
			root.mu.Lock()
			revision = root.revision
			root.mu.Unlock()
			if headerChanged || strconv.FormatUint(revision, 10) != last {
				projection := s.scopedProjection(t, ref.ConversationID, "conversation", m.Projection{Generation: t.Installation, ViewVersion: version + ":process:" + strconv.FormatUint(revision, 10), StatusVersion: "0"})
				root.mu.Lock()
				data := root.snapshot()
				root.mu.Unlock()
				last = strconv.FormatUint(revision, 10)
				safeLiveCall(func() { o.OnSnapshot(m.Snapshot[m.LiveProcessSnapshot]{Data: data, Projection: projection}) })
			}

			select {
			case <-life.Done():
				return
			case <-change:
				dirty = true
			case <-ticker.C:
			}
		}
	}()
	return sub, nil
}
func safeLiveCall(f func()) { defer func() { _ = recover() }(); f() }
func (s *Service) recoverLive(ctx context.Context, r *liveRoot, v View) {
	messages := v.Messages
	if len(messages) > 8 {
		messages = messages[len(messages)-8:]
	}
	for _, message := range messages {
		if message.TurnID == "" || message.Sender.Actor.Kind == "user" || message.Sender.MemberID == "__user__" {
			continue
		}
		r.mu.Lock()
		has := false
		for _, e := range r.entries {
			if e.item.TurnID == message.TurnID || e.item.RunID == message.TurnID || e.alias == message.TurnID {
				has = true
			}
		}
		if !has && message.State != "pending" && message.State != "streaming" {
			r.mu.Unlock()
			continue
		}
		now := time.Now()
		if now.Sub(r.window) >= time.Minute {
			r.window = now
			r.recoveries = 0
		}
		progress := uint64(0)
		for _, a := range r.anchors {
			if a.turn == message.TurnID {
				progress = max(progress, r.runProgress[liveKey(a.source, a.turn)])
			}
		}
		for _, e := range r.entries {
			if e.item.TurnID == message.TurnID || e.item.RunID == message.TurnID || e.alias == message.TurnID {
				progress = max(progress, r.runProgress[liveKey(e.item.SourceConversationID, e.item.RunID)])
			}
		}
		key := liveKey(message.Revision, message.State, strconv.Itoa(r.diagnostics.Gaps), strconv.FormatUint(progress, 10))
		prior := r.recovery[message.MessageID]
		if prior.key == key && (prior.verified || prior.attempts >= 3) || now.Sub(prior.at) < 5*time.Second || r.recoveries >= 12 {
			r.mu.Unlock()
			continue
		}
		if prior.key != key {
			prior = liveRecovery{key: key}
		}
		prior.at = now
		prior.attempts++
		r.recovery[message.MessageID] = prior
		if len(r.recovery) > 128 {
			for key := range r.recovery {
				if key != message.MessageID {
					delete(r.recovery, key)
					break
				}
			}
		}
		r.recoveries++
		at := r.revision
		r.mu.Unlock()
		raw, e := s.RemoteRead(ctx, r.ref, "presentation", map[string]any{"messageId": message.MessageID})
		r.mu.Lock()
		if e == nil {
			p, err := Remarshal[m.MessagePresentation](raw)
			if err == nil {
				source := ""
				for _, a := range r.anchors {
					if a.turn == message.TurnID {
						source = a.source
						break
					}
				}
				if source != "" {
					r.recovered(p, source, at)
					prior.verified = p.Process.Coverage.State == "complete"
					r.recovery[message.MessageID] = prior
				}
			}
		} else if b, ok := e.(*m.BusinessError); ok && (b.Code == "FORBIDDEN" || b.Code == "UNAUTHENTICATED") {
			r.deny()
		} else {
			r.reason = "DETAIL_UNAVAILABLE"
			r.revision++
		}
		r.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
	}
}
