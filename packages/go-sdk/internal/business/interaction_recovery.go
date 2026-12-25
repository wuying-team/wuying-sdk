package business

import (
	"context"
	"encoding/json"
	m "github.com/aliyun/wuying-sdk-go/model"
	"github.com/google/uuid"
	bolt "go.etcd.io/bbolt"
	"strconv"
	"time"
)

type interactionPreview struct {
	Root     string
	Owner    string
	Turn     string
	Agent    string
	ID       string
	Kind     string
	Props    map[string]any
	Revision string
}

func (s *Service) RefreshInteractions(ctx context.Context, r m.ConversationRef) (m.RecoveredInteractions, error) {
	out := m.RecoveredInteractions{ConversationRef: r}
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	t, e := s.Runtime(c, r.RuntimeID)
	if e != nil {
		return out, e
	}
	rows, e := s.rows(c, t)
	if e != nil {
		return out, e
	}
	facts := []entry{}
	owners := map[string]bool{}
	for _, raw := range rows {
		p, e := payload(raw.Row)
		if e != nil {
			return out, e
		}
		facts = append(facts, entry{row: raw.Row, p: p})
		if raw.Row.Source == "store" && raw.Row.DataType == "permission" && p["op"] != "delete" && p["lifecycle_status"] == "pending" && str(p["root_conversation_id"], str(raw.Row.RootConversationID, text(p["conversation_id"]))) == r.ConversationID {
			owners[text(p["conversation_id"])] = true
		}
	}
	if len(owners) > 32 {
		return out, failure("UNSUPPORTED")
	}
	previews := []interactionPreview{}
	for owner := range owners {
		value, e := s.rpc(c, t, "gateway.listPendingInteractions", map[string]any{"conversationId": owner}, uuid.NewString())
		if e != nil {
			return out, e
		}
		if !s.targetCurrent(t) {
			return out, failure("FORBIDDEN")
		}
		items := array(value)
		if items == nil || len(items) > 512 {
			return out, failure("PROTOCOL_ERROR")
		}
		for _, raw := range items {
			d := obj(raw)
			id := text(d["id"])
			kind := ""
			if d["interactionType"] == "question" {
				kind = "question"
			} else if d["interactionType"] == "approval" {
				kind = "permission"
			}
			if id == "" || kind == "" || d["conversationId"] != owner {
				continue
			}
			matches := []entry{}
			for _, x := range facts {
				p := x.p
				if x.row.Source == "store" && x.row.DataType == "permission" && p["op"] != "delete" && p["lifecycle_status"] == "pending" && p["conversation_id"] == owner && p["permission_id"] == id && p["kind"] == kind && str(p["root_conversation_id"], str(x.row.RootConversationID, text(p["conversation_id"]))) == r.ConversationID {
					matches = append(matches, x)
				}
			}
			if len(matches) != 1 {
				continue
			}
			turn := text(matches[0].p["turn_id"])
			if turn == "" || text(d["turnId"]) != "" && d["turnId"] != turn {
				continue
			}
			agents := map[string]bool{}
			for _, x := range facts {
				if x.row.Source == "store" && x.row.DataType == "turn" && x.p["op"] != "delete" && x.p["conversation_id"] == owner && x.p["turn_id"] == turn && text(x.p["agent_id"]) != "" {
					agents[text(x.p["agent_id"])] = true
				}
			}
			if len(agents) != 1 {
				continue
			}
			agent := ""
			for id := range agents {
				agent = id
			}
			props := map[string]any{}
			for k, v := range d {
				props[k] = v
			}
			for k, v := range parseObject(d["metadata"]) {
				props[k] = v
			}
			props["requestId"] = id
			props["kind"] = kind
			if d["expiresAtMs"] != nil {
				props["expiresAtMs"] = d["expiresAtMs"]
			}
			item := interactionPreview{Root: r.ConversationID, Owner: owner, Turn: turn, Agent: agent, ID: id, Kind: kind, Props: props, Revision: strconv.FormatInt(time.Now().UnixMilli(), 10)}
			b, _ := json.Marshal(item)
			if len(b) <= 262144 {
				previews = append(previews, item)
			}
		}
	}
	if !s.targetCurrent(t) {
		return out, failure("FORBIDDEN")
	}
	if e = s.Scope(t).save(c, "interaction-details/"+r.ConversationID, previews); e != nil {
		return out, failure("STORAGE_UNAVAILABLE")
	}
	out.Recovered = len(previews)
	s.signal()
	return out, nil
}
func (s *Service) hydrateInteractions(ctx context.Context, t *Target, rows []ArchivedRow, v *View) error {
	details := []interactionPreview{}
	e := s.Scope(t).view(ctx, func(b *bolt.Bucket) error {
		if b == nil {
			return nil
		}
		c := b.Cursor()
		for k, raw := c.Seek([]byte("interaction-details/")); k != nil && len(k) >= 20 && string(k[:20]) == "interaction-details/"; k, raw = c.Next() {
			var values []interactionPreview
			if decode(raw, &values) != nil {
				return failure("STORAGE_UNAVAILABLE")
			}
			details = append(details, values...)
		}
		return nil
	})
	if e != nil {
		return e
	}

	entries := []entry{}
	for _, r := range rows {
		p, e := payload(r.Row)
		if e != nil {
			return e
		}
		entries = append(entries, entry{row: r.Row, p: p})
	}
	deleted := map[string]bool{}
	for _, x := range entries {
		if x.row.Source == "store" && x.row.DataType == "conversation" && (x.p["op"] == "delete" || number(x.p["deleted_at"]) != "0") {
			deleted[text(x.p["conversation_id"])] = true
		}
	}
	filtered := entries[:0]
	for _, x := range entries {
		blocked := false
		for _, id := range []string{text(x.p["conversation_id"]), text(x.p["root_conversation_id"]), text(x.p["presentation_conversation_id"]), x.row.RootConversationID} {
			blocked = blocked || deleted[id]
		}
		if !blocked {
			filtered = append(filtered, x)
		}
	}
	entries = filtered
	for _, d := range details {
		if deleted[d.Root] || deleted[d.Owner] {
			continue
		}
		entries = append(entries, entry{row: Row{ID: json.Number(d.Revision), Source: "query", DataType: "interaction_detail", RootConversationID: d.Root}, p: map[string]any{"visibility": "public", "conversation_id": d.Owner, "presentation_conversation_id": d.Root, "run_id": d.Turn, "agent_id": d.Agent, "frame_type": "CUSTOM", "body": map[string]any{"type": "CUSTOM", "name": "agent-gateway.interaction.requested.v1", "value": d.Props}}})
	}
	v.Interactions = interactions(t.RuntimeID, entries, s.targetAgents(t))
	return nil
}
