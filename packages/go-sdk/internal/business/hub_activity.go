package business

import (
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strings"
)

// hubActivities is a read-only projection. Hub frames never become Store facts.
func hubActivities(runtime string, rows []entry) []m.ExecutionActivity {
	key := func(v ...string) string { b, _ := json.Marshal(v); return string(b) }
	blocked, users := map[string]bool{}, map[string]bool{}
	for _, x := range rows {
		p := x.p
		if x.row.Source == "store" && x.row.DataType == "conversation_message" && text(p["turn_id"]) != "" && text(p["conversation_id"]) != "" {
			if p["op"] == "delete" || number(p["deleted_at"]) != "0" || looseObject(p["summary_output_json"])["contentRedacted"] == true {
				blocked[key(text(p["conversation_id"]), str(p["source_conversation_id"], text(p["conversation_id"])), text(p["turn_id"]))] = true
			}
		}
	}
	type frame struct {
		p                     map[string]any
		root, run, child, seq string
	}
	events := map[string]frame{}
	conflicts := map[string]bool{}
	for _, x := range rows {
		p := x.p
		w := x.row
		if w.Source != "hub" || w.DataType != "hub_frame" {
			continue
		}
		b := obj(p["body"])
		run := str(p["run_id"], str(b["runId"], w.TurnID))
		child := text(p["conversation_id"])
		root := text(p["presentation_conversation_id"])
		if root == "" && w.RootConversationID == child {
			root = child
		}
		typ := text(p["frame_type"])
		seq, seqErr := uintText(p["sequence"])
		if root == "" || child == "" || run == "" || typ == "" || b["type"] != typ || p["visibility"] != "public" || (w.RootConversationID != "" && w.RootConversationID != root) || (text(b["runId"]) != "" && b["runId"] != run) || (w.TurnID != "" && w.TurnID != run) || (text(p["message_id"]) != "" && text(b["messageId"]) != "" && p["message_id"] != b["messageId"]) || seqErr != nil {
			continue
		}
		// Normalize the optional run before checking duplicate identity, as JS does.
		copyP := map[string]any{}
		for k, v := range p {
			copyP[k] = v
		}
		copyP["run_id"] = run
		p = copyP
		rk := key(root, child, run)
		if b["contentRedacted"] == true {
			blocked[rk] = true
		}
		if p["user_input"] == true || b["role"] == "user" {
			users[key(rk, str(p["message_id"], text(b["messageId"])))] = true
		}
		ek := key(root, child, run, seq)
		if old, ok := events[ek]; ok {
			a, _ := CanonicalJSON(old.p)
			z, _ := CanonicalJSON(p)
			if string(a) != string(z) {
				conflicts[ek] = true
			}
		} else {
			events[ek] = frame{p, root, run, child, seq}
		}
	}
	ordered := []frame{}
	for k, f := range events {
		if !conflicts[k] {
			ordered = append(ordered, f)
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool { return compare(ordered[i].seq, ordered[j].seq) < 0 })
	groups := map[string]*m.ExecutionActivity{}
	unprovenToolState := map[string]bool{}
	order := []string{}
	args := map[string]string{}
	completed := map[string]string{}
	value := func(v any) string {
		if s, ok := v.(string); ok {
			return s
		}
		if v == nil {
			return ""
		}
		b, _ := json.MarshalIndent(v, "", "  ")
		return string(b)
	}
	for _, f := range ordered {
		p := f.p
		b := obj(p["body"])
		typ := text(p["frame_type"])
		snapshot := false
		if typ == "ACTIVITY_SNAPSHOT" {
			snapshot = b["activityType"] == "agent-gateway.tool-activity.v1" || b["activity_type"] == "agent-gateway.tool-activity.v1"
			for _, v := range []map[string]any{b, obj(b["metadata"]), obj(b["content"]), obj(b["activity"]), obj(obj(b["activity"])["metadata"])} {
				if v["activityType"] == "agent-gateway.tool.v1" || v["activity_type"] == "agent-gateway.tool.v1" {
					snapshot = true
				}
			}
		}
		custom := typ == "CUSTOM" && b["name"] == "agent-gateway.tool.v1"
		data := b
		if snapshot {
			for _, v := range []map[string]any{obj(b["content"]), obj(b["snapshot"]), obj(obj(b["activity"])["content"]), obj(obj(b["activity"])["snapshot"]), obj(b["activity"])} {
				if v != nil {
					data = v
					break
				}
			}
		} else if custom {
			data = obj(b["value"])
		}
		toolID := str(b["toolCallId"], str(data["toolCallId"], text(data["tool_call_id"])))
		if snapshot || custom {
			valid := toolID != "" && len(toolID) <= 256
			for _, c := range toolID {
				if c < 32 || c == 127 {
					valid = false
				}
			}
			for _, field := range []struct {
				values map[string]any
				key    string
			}{{b, "toolCallId"}, {data, "toolCallId"}, {data, "tool_call_id"}} {
				if id, present := field.values[field.key]; present && (text(id) != toolID || text(id) == "") {
					valid = false
				}
			}
			if !valid {
				continue
			}
		}
		state := obj(data["state"])
		if partState := obj(obj(data["part"])["state"]); partState != nil {
			state = partState
		}
		rawStatus, statusPresent := data["status"]
		if !statusPresent {
			rawStatus, statusPresent = data["toolStatus"]
		}
		if !statusPresent {
			rawStatus, statusPresent = data["tool_status"]
		}
		if !statusPresent {
			rawStatus, statusPresent = state["status"]
		}
		status := liveToolStatus(text(rawStatus))
		if status == "cancelled" || status == "interrupted" {
			status = "failed"
		}
		if status != "running" && status != "completed" && status != "failed" {
			status = ""
		}
		rk := key(f.root, f.child, f.run)
		if blocked[rk] || users[key(rk, str(p["message_id"], text(b["messageId"])))] {
			continue
		}
		kind := "status"
		switch {
		case strings.HasPrefix(typ, "REASONING_"):
			kind = "reasoning"
		case strings.HasPrefix(typ, "TEXT_MESSAGE_"):
			kind = "text"
		case strings.HasPrefix(typ, "TOOL_CALL_") || snapshot || custom:
			kind = "tool"
		case typ == "RUN_ERROR":
			kind = "error"
		}
		id := f.seq
		if kind == "tool" {
			id = toolID
		} else if kind == "text" || kind == "reasoning" {
			id = str(p["message_id"], text(b["messageId"]))
		}
		if id == "" {
			continue
		}
		k := key(f.root, f.child, f.run, kind, id)
		a := groups[k]
		if snapshot || custom {
			if status == "" {
				unprovenToolState[k] = true
			} else if status != "" {
				delete(unprovenToolState, k)
			}
			if a == nil && status == "" {
				continue
			}
		}
		if a == nil {
			a = &m.ExecutionActivity{ConversationRef: ref(runtime, f.root), ActivityID: k, TurnID: f.run, Kind: kind, Scope: "turn", Name: typ, State: "running", Sequence: f.seq}
			if kind == "tool" {
				a.ToolCallID = id
				if snapshot || custom {
					a.Name = text(b["toolCallName"])
				} else {
					a.Name = str(b["toolCallName"], "工具调用")
				}
			}
			groups[k] = a
			order = append(order, k)
		}
		a.FrameCount++
		a.Revision = f.seq
		switch kind {
		case "text", "reasoning":
			if delta, ok := b["delta"].(string); ok {
				if b["replace"] == true {
					a.Text = delta
				} else {
					a.Text += delta
				}
			}
			if typ == "REASONING_MESSAGE_END" {
				if content, ok := b["content"].(string); ok {
					a.Text = content
				}
			}
			if strings.HasSuffix(typ, "_END") {
				a.State = "completed"
			}
		case "tool":
			if snapshot || custom {
				if name := str(data["toolCallName"], str(data["toolName"], str(data["tool_name"], text(data["name"])))); name != "" {
					a.Name = name
				}
				input, ok := data["input"]
				if !ok {
					input, ok = data["args"]
				}
				if !ok {
					input, ok = state["input"]
				}
				if ok {
					a.Text = value(input)
				}
				output, ok := data["output"]
				if !ok {
					output, ok = state["output"]
				}
				if ok {
					a.Result = value(output)
				}
				failure, failed := data["error"]
				if !failed {
					failure, failed = state["error"]
				}
				if failed {
					a.Result = value(failure)
					a.State = "failed"
				} else if status != "" && (a.State == "running" || status != "running") {
					a.State = status
				}
			}
			if name := text(b["toolCallName"]); name != "" {
				a.Name = name
			}
			if typ == "TOOL_CALL_START" {
				if _, ok := args[k]; !ok {
					if input, exists := obj(obj(b["part"])["state"])["input"]; exists {
						a.Text = value(input)
					}
				}
			}
			if typ == "TOOL_CALL_ARGS" {
				args[k] += text(b["delta"])
				a.Text = args[k]
			}
			if typ == "TOOL_CALL_RESULT" {
				v := b["content"]
				if v == nil {
					v = b["result"]
				}
				a.Result = value(v)
				a.State = "completed"
				if b["isError"] == true {
					a.State = "failed"
				}
			}
			if typ == "TOOL_CALL_END" {
				a.State = "completed"
			}
		default:
			a.Name = str(b["name"], typ)
			a.Text = text(b["message"])
			a.State = "completed"
			if kind == "error" {
				a.State = "failed"
			}
		}
		if typ == "RUN_FINISHED" {
			completed[rk] = "completed"
		}
		if typ == "RUN_ERROR" {
			completed[rk] = "failed"
		}
	}
	out := []m.ExecutionActivity{}
	for _, k := range order {
		a := groups[k]
		if unprovenToolState[k] {
			continue
		}
		var ids []string
		_ = json.Unmarshal([]byte(k), &ids)
		if state := completed[key(ids[0], ids[1], ids[2])]; state != "" && a.State == "running" {
			a.State = state
		}
		out = append(out, *a)
	}
	return out
}
