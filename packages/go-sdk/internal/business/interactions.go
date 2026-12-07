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
	"time"
)

type NativeInteraction struct {
	Value       m.Interaction
	NativeID    string
	Replies     map[string]string
	Values      map[string]map[string]string
	Fingerprint string
}
type interactionReceipt struct {
	hash   string
	result m.InteractionResponse
	err    error
}

func decision(v string) string {
	v = strings.ToLower(strings.ReplaceAll(v, "_", "-"))
	switch v {
	case "allow", "allow-once", "allowonce", "once", "proceed", "proceed-once":
		return "allow-once"
	case "allow-session", "allowsession", "session", "proceed-session":
		return "allow-session"
	case "allow-persistent", "allowpersistent", "persistent":
		return "allow-persistent"
	case "allow-always", "allowalways", "always", "proceed-always", "proceed-always-and-save":
		return "allow-always"
	case "allow-global", "allowglobal", "global", "proceed-global":
		return "allow-global"
	case "deny", "reject", "reject-once", "rejectonce", "reject-always", "rejectalways", "cancel", "cancelled":
		return "deny"
	}
	return ""
}
func first(p map[string]any, keys ...string) string {
	for _, k := range keys {
		if s := text(p[k]); s != "" {
			return s
		}
	}
	return ""
}
func lifecycle(status, outcome string) (string, string) {
	v := outcome
	if v == "" {
		v = status
	}
	switch v {
	case "approved", "denied", "replied", "dismissed", "cancelled", "auto_approved", "auto_denied":
		return "resolved", v
	case "expired":
		return "expired", v
	case "rejected":
		return "resolved", "denied"
	case "pending", "resolving", "resolved", "orphaned":
		return v, ""
	}
	return "unknown", ""
}
func equivalent(a, b, kind string) bool {
	prefix := "perm_"
	if kind == "question" {
		prefix = "ques_"
	}
	return strings.TrimPrefix(a, prefix) == strings.TrimPrefix(b, prefix)
}
func parseObject(v any) map[string]any {
	if encoded, ok := v.(string); ok {
		var out map[string]any
		if decode([]byte(encoded), &out) == nil {
			return out
		}
		return map[string]any{}
	}
	return obj(v)
}
func interactions(runtime string, rows []entry, catalogs ...[]any) []NativeInteraction {
	out := []NativeInteraction{}
	for _, frame := range rows {
		p := frame.p
		if !(frame.row.Source == "hub" && frame.row.DataType == "hub_frame" && p["visibility"] == "public" || frame.row.Source == "query" && frame.row.DataType == "interaction_detail") {
			continue
		}
		owner, run := text(p["conversation_id"]), text(p["run_id"])
		root := str(p["presentation_conversation_id"], owner)
		if owner == "" || run == "" || root != frame.row.RootConversationID {
			continue
		}
		b := obj(p["body"])
		if b["type"] != p["frame_type"] {
			continue
		}
		requests := []map[string]any{}
		if p["frame_type"] == "CUSTOM" && (b["name"] == "agent-gateway.interaction.requested.v1" || b["name"] == "interaction.requested") {
			requests = append(requests, obj(b["value"]))
		}
		interrupts := []any{}
		if p["frame_type"] == "RUN_FINISHED" && obj(b["outcome"])["type"] == "interrupt" {
			interrupts = array(obj(b["outcome"])["interrupts"])
		}
		if p["frame_type"] == "STATE_SNAPSHOT" {
			interrupts = array(obj(b["snapshot"])["pendingInterrupts"])
		}
		for _, raw := range interrupts {
			interrupt := obj(raw)
			props := parseObject(interrupt["metadata"])
			if len(props) == 0 {
				props = map[string]any{}
			}
			for k, v := range interrupt {
				if _, ok := props[k]; !ok {
					props[k] = v
				}
			}
			switch interrupt["reason"] {
			case "input_required", "question.asked":
				props["kind"] = "question"
			case "confirmation":
				props["kind"] = "permission"
			default:
				continue
			}
			requests = append(requests, props)
		}
		for _, props := range requests {
			id := first(props, "requestId", "requestID", "id")
			if id == "" {
				continue
			}
			kind := "permission"
			if props["kind"] == "question" {
				kind = "question"
			}
			if c := first(props, "conversationId", "conversation_id"); c != "" && c != owner {
				continue
			}
			if t := first(props, "runId", "turnId"); t != "" && t != run {
				continue
			}
			i := m.Interaction{ConversationRef: ref(runtime, root), InteractionID: id, TurnID: run, Kind: kind, State: "pending", DeliveryState: "unknown", Title: first(props, "title", "message", "permission"), Revision: string(frame.row.ID), OwnerConversationID: owner, AgentID: text(p["agent_id"]), AllowSkip: props["allowSkip"] != false}
			n := NativeInteraction{Value: i, NativeID: id, Replies: map[string]string{}, Values: map[string]map[string]string{}}
			persisted := false
			identityConflict := false
			metadata := obj(props["metadata"])
			request := obj(metadata["request"])
			if len(request) == 0 {
				request = obj(obj(props["lookup"])["request"])
			}
			if len(request) == 0 {
				request = obj(props["request"])
			}
			source := array(metadata["allowedDecisions"])
			if source == nil {
				source = array(request["availableDecisions"])
			}
			if source == nil {
				source = array(metadata["options"])
			}
			if source == nil {
				source = array(request["allowedDecisions"])
			}
			if source == nil {
				source = array(props["options"])
			}
			if source == nil {
				source = array(props["allowedDecisions"])
			}
			for _, raw := range source {
				o := obj(raw)
				id := text(raw)
				if id == "" {
					id = first(o, "id", "optionId", "value", "kind")
				}
				reply := decision(text(o["kind"]))
				byID := decision(id)
				if reply != "" && byID != "" && reply != byID {
					continue
				}
				if reply == "" {
					reply = byID
				}
				if id == "" || reply == "" || strings.HasPrefix(id, "host:") || n.Replies[id] != "" {
					continue
				}
				n.Replies[id] = reply
				n.Value.Options = append(n.Value.Options, m.InteractionOption{OptionID: id, Label: str(o["label"], str(o["name"], id)), Kind: text(o["kind"])})
			}
			questions := array(props["questions"])
			if questions == nil {
				questions = array(metadata["questions"])
			}
			validQuestions := true
			for index, raw := range questions {
				o := obj(raw)
				qid := first(o, "id", "questionId", "questionID")
				if qid == "" {
					qid = "question-" + strconv.Itoa(index+1)
				}
				if n.Values[qid] != nil {
					validQuestions = false
					break
				}
				values := map[string]string{}
				n.Values[qid] = values
				one := 1
				noMixed := false
				q := m.Question{MaxSelections: &one, AllowTextWithSelection: &noMixed, QuestionID: qid, Title: str(raw, first(o, "question", "text", "title", "label")), AllowText: true, AllowMultiple: o["multiple"] == true, Required: o["required"] != false}
				for _, key := range []string{"allowCustom", "allow_custom", "custom"} {
					if b, ok := o[key].(bool); ok {
						q.AllowText = b
						break
					}
				}
				answers := map[string]bool{}
				for _, option := range array(o["options"]) {
					v := obj(option)
					answer := str(option, first(v, "value", "label", "text", "title", "name", "id", "optionId"))
					if answer == "" || answers[answer] {
						continue
					}
					answers[answer] = true
					oid := str(option, first(v, "id", "optionId", "value"))
					if oid == "" {
						oid = answer
					}
					base := oid
					for suffix := 2; values[oid] != ""; suffix++ {
						oid = base + "-" + strconv.Itoa(suffix)
					}
					values[oid] = answer
					q.Options = append(q.Options, m.InteractionOption{OptionID: oid, Label: str(v["label"], str(v["text"], answer))})
				}
				n.Value.Questions = append(n.Value.Questions, q)
			}
			if !validQuestions {
				n.Value.Questions = nil
			}
			if n.Value.Title == "" {
				n.Value.Title = "Permission requested"
				if len(n.Value.Questions) > 0 {
					n.Value.Title = n.Value.Questions[0].Title
				}
			}
			removed := false
			for _, x := range rows {
				v := x.p
				if x.row.Source == "store" && x.row.DataType == "permission" && v["conversation_id"] == owner && (text(v["turn_id"]) == "" || v["turn_id"] == run) && equivalent(text(v["permission_id"]), id, kind) {
					if v["op"] == "delete" {
						removed = true
						break
					}
					n.NativeID = text(v["permission_id"])
					persisted = true
					if agent := text(v["agent_id"]); agent != "" {
						if n.Value.AgentID != "" && agent != n.Value.AgentID {
							aliasOK := false
							turnAgents := map[string]bool{}
							for _, x := range rows {
								if x.row.Source == "store" && x.row.DataType == "turn" && x.p["op"] != "delete" && x.p["conversation_id"] == owner && x.p["turn_id"] == run && text(x.p["agent_id"]) != "" {
									turnAgents[text(x.p["agent_id"])] = true
								}
							}
							aliases := map[string]bool{}
							for _, catalog := range catalogs {
								for _, raw := range catalog {
									a := obj(raw)
									if str(a["id"], text(a["agentInstanceId"])) == n.Value.AgentID {
										if kind := str(a["type"], text(a["adapterType"])); kind != "" {
											aliases[kind] = true
										}
									}
								}
							}
							aliasOK = len(turnAgents) == 1 && turnAgents[n.Value.AgentID] && len(aliases) == 1 && aliases[agent] && v["turn_id"] == run
							if !aliasOK {
								identityConflict = true
								n.Value.AgentID = agent
							}
						} else {
							n.Value.AgentID = agent
						}
					}
					n.Value.State, n.Value.Outcome = lifecycle(text(v["lifecycle_status"]), text(v["action"]))
					n.Value.DeliveryState = str(v["delivery_status"], "unknown")
					if compare(string(x.row.ID), n.Value.Revision) > 0 {
						n.Value.Revision = string(x.row.ID)
					}
				}
			}
			if removed {
				continue
			}
			actionable := persisted && !identityConflict && n.Value.AgentID != "" && (kind == "permission" && len(n.Value.Options) > 0 || kind == "question" && len(n.Value.Questions) > 0)
			for _, x := range rows {
				v := x.p
				if x.row.Source == "store" && x.row.DataType == "turn" && v["conversation_id"] == owner && v["turn_id"] == run && v["status"] != "active" {
					actionable = false
				}
				if x.row.DataType == "conversation_member" && v["agent_identity_id"] == n.Value.AgentID && v["conversation_id"] == root && (v["op"] == "delete" || number(v["removed_at"]) != "0" || v["status"] == "suspended") {
					actionable = false
				}
				if x.row.Source == "hub" && x.p["visibility"] == "public" && x.p["conversation_id"] == owner && x.p["run_id"] == run {
					body := obj(v["body"])
					if body["name"] == "agent-gateway.interaction.resolved.v1" || body["name"] == "interaction.resolved" {
						resolution := obj(body["value"])
						if equivalent(first(resolution, "requestId", "requestID", "id", "permissionId", "questionId"), id, kind) {
							state, outcome := lifecycle(text(resolution["status"]), text(resolution["outcome"]))
							if state != "unknown" {
								n.Value.State = state
								n.Value.Outcome = outcome
							}
						}
					}
				}
			}
			expiry := first(props, "expiresAtMs", "expiresAt")
			if expiry != "" {
				if _, e := strconv.ParseUint(expiry, 10, 64); e != nil {
					if t, e := time.Parse(time.RFC3339, expiry); e == nil {
						expiry = strconv.FormatInt(t.UnixMilli(), 10)
					} else {
						actionable = false
					}
				}
				n.Value.ExpiresAt = expiry
			}
			raw, _ := CanonicalJSON(map[string]any{"owner": owner, "turn": run, "id": n.NativeID, "agent": n.Value.AgentID, "kind": kind, "title": n.Value.Title, "options": n.Value.Options, "questions": n.Value.Questions, "values": n.Values, "operation": map[string]any{"command": props["command"], "toolCallId": props["toolCallId"], "approvalArguments": props["approvalArguments"], "approvalAccesses": props["approvalAccesses"]}})
			n.Fingerprint = string(raw)
			sum := sha256.Sum256(raw)
			if !persisted {
				n.Value.UnavailableReason = "DETAIL_NOT_SYNCHRONIZED"
			} else if identityConflict {
				n.Value.UnavailableReason = "IDENTITY_CONFLICT"
			} else if n.Value.AgentID == "" {
				n.Value.UnavailableReason = "MISSING_AGENT"
			} else if !actionable {
				n.Value.UnavailableReason = "EXECUTION_UNAVAILABLE"
			}
			if actionable {
				n.Value.WriteVersion = "interaction:" + hex.EncodeToString(sum[:])
			}
			duplicate := false
			for j := range out {
				old := &out[j]
				if old.Value.OwnerConversationID == owner && old.Value.TurnID == run && old.Value.Kind == kind && equivalent(old.NativeID, n.NativeID, kind) {
					duplicate = true
					if old.Fingerprint != n.Fingerprint {
						old.Value.State = "unknown"
						old.Value.WriteVersion = ""
					} else if compare(n.Value.Revision, old.Value.Revision) > 0 {
						*old = n
					}
				}
			}
			if !duplicate {
				out = append(out, n)
			}
		}
	}
	for _, x := range rows {
		p := x.p
		if x.row.Source != "store" || x.row.DataType != "permission" || p["op"] == "delete" {
			continue
		}
		owner, turn, id, kind := text(p["conversation_id"]), text(p["turn_id"]), text(p["permission_id"]), text(p["kind"])
		root := str(p["root_conversation_id"], str(x.row.RootConversationID, owner))
		if owner == "" || root == "" || turn == "" || id == "" || kind != "permission" && kind != "question" {
			continue
		}
		found := false
		for _, n := range out {
			if n.Value.OwnerConversationID == owner && n.Value.TurnID == turn && n.Value.Kind == kind && equivalent(n.NativeID, id, kind) {
				found = true
			}
		}
		if found {
			continue
		}
		state, outcome := lifecycle(text(p["lifecycle_status"]), text(p["action"]))
		title := "Permission requested"
		if kind == "question" {
			title = "Agent question"
		}
		out = append(out, NativeInteraction{NativeID: id, Value: m.Interaction{ConversationRef: ref(runtime, root), InteractionID: id, TurnID: turn, Kind: kind, State: state, Outcome: outcome, AgentID: text(p["agent_id"]), OwnerConversationID: owner, Title: title, Revision: string(x.row.ID), DeliveryState: str(p["delivery_status"], "unknown"), UnavailableReason: "DETAIL_NOT_SYNCHRONIZED"}})
	}

	return out
}
func (s *Service) ListInteractions(ctx context.Context, r m.InteractionQuery) (m.Snapshot[[]m.Interaction], error) {
	out := m.Snapshot[[]m.Interaction]{Data: []m.Interaction{}}
	if r.State != "" && r.State != "pending" && r.State != "all" {
		return out, failure("INVALID_ARGUMENT")
	}
	v, e := s.ConversationView(ctx, r.RuntimeID, r.ConversationID)
	if e != nil {
		return out, e
	}
	out.Projection = v.Projection
	for _, n := range v.Interactions {
		if n.Value.ConversationID == r.ConversationID && (r.State == "all" || n.Value.State == "pending") {
			out.Data = append(out.Data, n.Value)
		}
	}
	return out, nil
}
func (s *Service) RespondInteraction(ctx context.Context, r m.ConversationRef, id, version, kind, option string, answer *m.QuestionRequest) (m.InteractionResponse, error) {
	return s.respondInteraction(ctx, r, id, version, kind, option, answer, nil)
}
func (s *Service) respondInteraction(ctx context.Context, r m.ConversationRef, id, version, kind, option string, answer *m.QuestionRequest, prepare func(NativeInteraction, map[string]any)) (m.InteractionResponse, error) {
	out := m.InteractionResponse{}
	s.interactionMu.Lock()
	defer s.interactionMu.Unlock()
	v, e := s.ConversationView(ctx, r.RuntimeID, r.ConversationID)
	if e != nil {
		return out, e
	}
	matches := []NativeInteraction{}
	for _, n := range v.Interactions {
		if n.Value.ConversationID == r.ConversationID && n.Value.InteractionID == id {
			matches = append(matches, n)
		}
	}
	if len(matches) == 0 {
		return out, failure("SYNC_NOT_READY")
	}
	if len(matches) != 1 {
		return out, failure("CONFLICT")
	}
	n := matches[0]
	i := n.Value
	if i.State != "pending" || i.WriteVersion == "" || version != i.WriteVersion {
		return out, failure("CONFLICT")
	}
	if i.Kind != kind {
		return out, failure("INVALID_ARGUMENT")
	}
	if i.ExpiresAt != "" && compare(i.ExpiresAt, strconv.FormatInt(time.Now().UnixMilli(), 10)) <= 0 {
		return out, failure("CONFLICT")
	}
	p := map[string]any{"agentId": i.AgentID, "conversationId": i.OwnerConversationID, "turnId": i.TurnID}
	method := "gateway.respondPermission"
	if kind == "permission" {
		reply := n.Replies[option]
		if reply == "" {
			return out, failure("INVALID_ARGUMENT")
		}
		p["permissionId"] = n.NativeID
		p["reply"] = reply
	} else {
		method = "gateway.respondInteraction"
		p["questionId"] = n.NativeID
		if answer == nil {
			return out, failure("INVALID_ARGUMENT")
		}
		if answer.Answer.Skip {
			if !i.AllowSkip || len(answer.Answer.Answers) > 0 {
				return out, failure("INVALID_ARGUMENT")
			}
			p["rejected"] = true
		} else {
			answers := []string{}
			given := map[string]m.QuestionAnswer{}
			for _, a := range answer.Answer.Answers {
				if a.QuestionID == "" || given[a.QuestionID].QuestionID != "" || n.Values[a.QuestionID] == nil {
					return out, failure("INVALID_ARGUMENT")
				}
				given[a.QuestionID] = a
			}
			nonempty := false
			for _, q := range i.Questions {
				a, ok := given[q.QuestionID]
				if !ok && q.Required {
					return out, failure("INVALID_ARGUMENT")
				}
				values := []string{}
				seen := map[string]bool{}
				for _, oid := range a.OptionIDs {
					value, ok := n.Values[q.QuestionID][oid]
					if !ok || seen[oid] {
						return out, failure("INVALID_ARGUMENT")
					}
					seen[oid] = true
					values = append(values, value)
				}
				if len(values) > 1 && !q.AllowMultiple {
					return out, failure("INVALID_ARGUMENT")
				}
				if strings.TrimSpace(a.Text) != "" {
					if !q.AllowText {
						return out, failure("INVALID_ARGUMENT")
					}
					values = append(values, strings.TrimSpace(a.Text))
				}
				if len(values) > 1 {
					return out, failure("UNSUPPORTED")
				}
				if len(values) == 0 {
					if q.Required {
						return out, failure("INVALID_ARGUMENT")
					}
					answers = append(answers, "")
				} else {
					answers = append(answers, values[0])
					nonempty = true
				}
			}
			if !nonempty {
				return out, failure("INVALID_ARGUMENT")
			}
			p["answers"] = answers
			p["rejected"] = false
		}
	}
	if prepare != nil {
		prepare(n, p)
		return out, nil
	}
	gate := r.RuntimeID + "/" + i.OwnerConversationID + "/" + i.TurnID + "/" + n.NativeID + "/" + version
	raw, _ := json.Marshal(p)
	sum := sha256.Sum256(raw)
	hash := hex.EncodeToString(sum[:])
	if s.interactionReceipts == nil {
		s.interactionReceipts = map[string]*interactionReceipt{}
	}
	if old := s.interactionReceipts[gate]; old != nil {
		if old.hash != hash {
			return out, failure("CONFLICT")
		}
		return old.result, old.err
	}
	if len(s.interactionReceipts) >= 1000 {
		return out, failure("UNSUPPORTED")
	}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return out, e
	}
	receipt := &interactionReceipt{hash: hash}
	s.interactionReceipts[gate] = receipt
	result, e := s.rpc(c, t, method, p, uuid.NewString())
	if e != nil {
		receipt.err = e
		return out, e
	}
	o := obj(result)
	if o["interactionId"] != n.NativeID || text(o["status"]) == "" {
		receipt.err = m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		return out, receipt.err
	}
	state, outcome := lifecycle(text(o["status"]), text(o["outcome"]))
	if state == "unknown" {
		receipt.err = m.NewBusinessError("PROTOCOL_ERROR", "unknown")
		return out, receipt.err
	}
	if kind == "permission" && o["status"] == "replied" {
		if decision(text(o["selectedOptionId"])) == "deny" {
			outcome = "denied"
		} else {
			outcome = "approved"
		}
	}
	status := "applied"
	if state == "pending" || state == "resolving" {
		status = "pending"
	}
	out = m.InteractionResponse{InteractionID: id, State: status, Status: text(o["status"]), Outcome: outcome, SelectedOptionID: text(o["selectedOptionId"]), ResolvedAt: text(o["resolvedAt"]), IsAuto: o["isAuto"] == true}
	receipt.result = out
	return out, nil
}
