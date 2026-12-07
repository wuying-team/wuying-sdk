package business

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	bolt "go.etcd.io/bbolt"
	"strconv"
	"strings"
)

const outboxType = "gateway.outbox.agmessage.v1"

type Row struct {
	TurnID             string
	ID                 json.Number
	Source             string
	DataType           string
	EntityKey          string
	Payload            string
	RootConversationID string
	GroupID            string
}
type ArchivedRow struct {
	Row   Row
	Group string
}
type Envelope struct {
	Type     string `json:"type"`
	Machine  string `json:"machineId"`
	Root     string `json:"rootConversationId"`
	Row      Row    `json:"row"`
	Rows     []Row  `json:"rows"`
	Source   string `json:"source"`
	OutboxID string `json:"outboxId"`
	SHA256   string `json:"sha256"`
	Index    int    `json:"index"`
	Count    int    `json:"count"`
	Encoding string `json:"encoding"`
	Data     string `json:"data"`
}

func uintText(v any) (string, error) {
	s := text(v)
	if s == "" {
		return "", failure("PROTOCOL_ERROR")
	}
	n, e := strconv.ParseUint(s, 10, 64)
	if e != nil || n > 9223372036854775807 || strconv.FormatUint(n, 10) != s {
		return "", failure("PROTOCOL_ERROR")
	}
	return s, nil
}
func number(v any) string {
	s, e := uintText(v)
	if e != nil {
		return "0"
	}
	return s
}
func compare(a, b string) int {
	if len(a) < len(b) {
		return -1
	}
	if len(a) > len(b) {
		return 1
	}
	return strings.Compare(a, b)
}
func rowKey(r Row) string {
	typ := r.DataType
	if isItem(typ) {
		typ = "turn_item"
	}
	parts := []string{r.Source, typ, r.EntityKey}
	if r.Source == "hub" {
		parts = append(parts, r.RootConversationID, string(r.ID))
	}
	v, _ := json.Marshal(parts)
	return "row/" + string(v)
}
func payload(r Row) (map[string]any, error) {
	if r.Source != "store" && r.Source != "hub" && r.Source != "agent" {
		return nil, failure("PROTOCOL_ERROR")
	}
	if r.Payload == "" || r.DataType == "" || r.EntityKey == "" {
		return nil, failure("PROTOCOL_ERROR")
	}
	known := r.DataType == "attachment" || r.DataType == "conversation" || r.DataType == "conversation_member" || r.DataType == "conversation_message" || r.DataType == "permission" || r.DataType == "turn" || isItem(r.DataType)
	if !(r.Source == "store" && known || r.Source == "hub" && r.DataType == "hub_frame") {
		return map[string]any{}, nil
	}
	var p map[string]any
	if decode([]byte(r.Payload), &p) != nil || p == nil {
		return nil, failure("PROTOCOL_ERROR")
	}
	if r.Source == "store" {
		if r.DataType == "conversation_message" && p["op"] == nil {
			p["op"] = "upsert"
		}
		if p["op"] != "upsert" && p["op"] != "delete" {
			return nil, failure("PROTOCOL_ERROR")
		}
		keys := []string{"conversation_id"}
		if p["op"] != "delete" {
			switch r.DataType {
			case "attachment":
				keys = append(keys, "attachment_id")
			case "conversation_message":
				keys = append(keys, "id", "member_id")
			case "conversation_member":
				keys = append(keys, "member_id")
			case "permission":
				keys = append(keys, "permission_id")
			case "turn":
				keys = append(keys, "turn_id")
			case "conversation":
			default:
				keys = append(keys, "turn_id", "msg_id")
			}
		}
		for _, k := range keys {
			if text(p[k]) == "" {
				return nil, failure("PROTOCOL_ERROR")
			}
		}
		for _, k := range []string{"deleted_at", "removed_at", "created_at", "updated_at", "last_activity_at", "position", "revision", "message_sequence", "group_config_revision"} {
			if p[k] != nil {
				if _, e := uintText(p[k]); e != nil {
					return nil, e
				}
			}
		}
	}
	return p, nil
}

func (s *Service) receive(ctx context.Context, msg sdk.DurableMessage) error {
	if err := s.Check(); err != nil {
		return err
	}
	var e Envelope
	if decode(msg.Data, &e) != nil {
		return failure("PROTOCOL_ERROR")
	}
	if e.Machine != msg.SenderUserID {
		return failure("FORBIDDEN")
	}
	t, state, err := s.receiveTarget(ctx, msg.SenderUserID)
	if err != nil {
		return err
	}
	g, ok, err := state.LoadGroupState(ctx, msg.GroupID)
	if err != nil {
		return err
	}
	if !ok || !g.Visible || g.Status != "ready" || g.ConversationID == "" || g.ConversationID != e.Root {
		return failure("FORBIDDEN")
	}
	if e.Type == outboxType+".chunk" {
		return s.chunk(ctx, t, msg.GroupID, e)
	}
	return s.apply(ctx, t, msg.GroupID, e, nil)
}
func (s *Service) apply(ctx context.Context, t *Target, group string, e Envelope, cleanup []string) error {
	rows := e.Rows
	if e.Type == outboxType {
		rows = []Row{e.Row}
	} else if e.Type != outboxType+".batch" || len(rows) < 2 || len(rows) > 50 {
		return failure("PROTOCOL_ERROR")
	}
	if e.Machine != t.Machine || e.Root == "" {
		return failure("FORBIDDEN")
	}
	prior := "0"
	source := ""
	for _, row := range rows {
		id, err := uintText(row.ID)
		if err != nil {
			return err
		}
		if compare(id, prior) <= 0 || source != "" && row.Source != source {
			return failure("PROTOCOL_ERROR")
		}
		prior = id
		source = row.Source
		if row.RootConversationID != e.Root || row.GroupID != "" && row.GroupID != group {
			return failure("FORBIDDEN")
		}
		p, err := payload(row)
		if err != nil {
			return err
		}
		if row.Source == "store" {
			if c := text(p["root_conversation_id"]); c != "" && c != e.Root {
				return failure("FORBIDDEN")
			}
		}
	}
	state := s.Scope(t)
	err := state.update(ctx, func(b *bolt.Bucket) error {
		s.mu.Lock()
		valid := !s.closed && s.targets[t.RuntimeID] == t
		s.mu.Unlock()
		if !valid {
			return failure("FORBIDDEN")
		}
		checkpoint := "checkpoint/" + group + "/" + source
		var applied string
		_, err := read(b, checkpoint, &applied)
		if err != nil {
			return err
		}
		for _, row := range rows {
			key := rowKey(row)
			var old ArchivedRow
			ok, err := read(b, key, &old)
			if err != nil {
				return err
			}
			if ok {
				cmp := compare(string(old.Row.ID), string(row.ID))
				if cmp > 0 {
					continue
				}
				if cmp == 0 {
					a, _ := json.Marshal(old.Row)
					v, _ := json.Marshal(row)
					if string(a) != string(v) {
						return failure("PROTOCOL_ERROR")
					}
					continue
				}
			}
			if compare(string(row.ID), applied) <= 0 {
				continue
			}
			if len(row.Payload) > 2*1024*1024 {
				return failure("PROTOCOL_ERROR")
			}
			if err = put(b, key, ArchivedRow{Row: row, Group: group}); err != nil {
				return err
			}
		}
		for _, key := range cleanup {
			if err = b.Delete([]byte(key)); err != nil {
				return err
			}
		}
		if compare(prior, applied) > 0 {
			return put(b, checkpoint, prior)
		}
		return nil
	})
	if err == nil {
		s.publishLiveRows(t, e.Root, rows)
		s.signal()
	}
	return err
}
func (s *Service) chunk(ctx context.Context, t *Target, group string, e Envelope) error {
	if e.Count < 2 || e.Count > 64 || e.Index < 0 || e.Index >= e.Count || e.Encoding != "base64" || len(e.SHA256) != 64 {
		return failure("PROTOCOL_ERROR")
	}
	if _, err := uintText(e.OutboxID); err != nil {
		return err
	}
	if e.Source != "store" && e.Source != "hub" && e.Source != "agent" {
		return failure("PROTOCOL_ERROR")
	}
	part, err := base64.StdEncoding.Strict().DecodeString(e.Data)
	if err != nil || len(part) > 18*1024 || len(part) == 0 {
		return failure("PROTOCOL_ERROR")
	}
	prefix := fmt.Sprintf("chunk/%s/%s/%s/%s/", group, e.Source, e.OutboxID, e.SHA256)
	key := prefix + fmt.Sprintf("%03d", e.Index)
	state := s.Scope(t)
	var full []byte
	var cleanup []string
	err = state.update(ctx, func(b *bolt.Bucket) error {
		var old Envelope
		ok, err := read(b, key, &old)
		if err != nil {
			return err
		}
		if ok {
			a, _ := json.Marshal(old)
			v, _ := json.Marshal(e)
			if string(a) != string(v) {
				return failure("PROTOCOL_ERROR")
			}
		}
		if err = put(b, key, e); err != nil {
			return err
		}
		for i := 0; i < e.Count; i++ {
			k := prefix + fmt.Sprintf("%03d", i)
			var p Envelope
			ok, err = read(b, k, &p)
			if err != nil {
				return err
			}
			if !ok {
				full = nil
				return nil
			}
			if p.Machine != e.Machine || p.Root != e.Root || p.Source != e.Source || p.Count != e.Count || p.Index != i {
				return failure("PROTOCOL_ERROR")
			}
			raw, err := base64.StdEncoding.Strict().DecodeString(p.Data)
			if err != nil {
				return failure("PROTOCOL_ERROR")
			}
			full = append(full, raw...)
			cleanup = append(cleanup, k)
			if len(full) > 1000000 {
				return failure("PROTOCOL_ERROR")
			}
		}
		return nil
	})
	if err != nil || full == nil {
		return err
	}
	sum := sha256.Sum256(full)
	if hex.EncodeToString(sum[:]) != e.SHA256 {
		return failure("PROTOCOL_ERROR")
	}
	var assembled Envelope
	if decode(full, &assembled) != nil || assembled.Type != outboxType || assembled.Machine != e.Machine || assembled.Root != e.Root || string(assembled.Row.ID) != e.OutboxID || assembled.Row.Source != e.Source {
		return failure("PROTOCOL_ERROR")
	}
	return s.apply(ctx, t, group, assembled, cleanup)
}

// receiveTarget 只等待调用方已选择的目标；等待期间不重读 Inbox，也不自动连接设备。
// changed 与状态在同一把锁下读取，避免目标就绪事件发生在检查与订阅之间。
func (s *Service) receiveTarget(ctx context.Context, machine string) (*Target, *State, error) {
	s.mu.Lock()
	account := s.state
	// 绑定进入回调时的目录身份；同机 ID 被另一租户/运行时接管时退出旧等待。
	identities := map[string]string{}
	for id, target := range s.directory {
		if target.Machine == machine {
			identities[id] = target.Tenant
		}
	}
	s.mu.Unlock()
	for {
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return nil, nil, failure("CLIENT_CLOSED")
		}
		if s.state != account {
			s.mu.Unlock()
			return nil, nil, failure("FORBIDDEN")
		}
		// 目录已经确认撤权后立即退出，不能等待另一账号/安装接手旧消息。
		if !s.directoryAt.IsZero() {
			authorized := false
			for id, target := range s.directory {
				if target.Machine == machine && (len(identities) == 0 || identities[id] == target.Tenant) {
					authorized = true
				}
			}
			if !authorized {
				s.mu.Unlock()
				return nil, nil, failure("FORBIDDEN")
			}
		}
		for _, target := range s.targets {
			if target.Machine == machine && (len(identities) == 0 || identities[target.RuntimeID] == target.Tenant) {
				s.mu.Unlock()
				return target, account, nil
			}
		}
		changed := s.changed
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, nil, ctx.Err()
		case <-s.life.Done():
			return nil, nil, failure("CLIENT_CLOSED")
		case <-changed:
		}
	}
}

func (s *Service) rows(ctx context.Context, t *Target) ([]ArchivedRow, error) {
	return s.rowsForConversation(ctx, t, "")
}

// rowsForConversation 仍遍历现有 row 键；只解码目标根会话的完整归档，保留其全部历史、子会话和 tombstone。
// 行与群权限在同一只读事务内读取，每群只读取一次，不保留跨查询权限缓存。
func (s *Service) rowsForConversation(ctx context.Context, t *Target, conversation string) (rows []ArchivedRow, err error) {
	s.mu.Lock()
	account := s.state
	s.mu.Unlock()
	if account == nil {
		return nil, failure("SYNC_NOT_READY")
	}
	scope := s.db.State(fmt.Sprintf("%s/business/%s/%s", account.scope, t.RuntimeID, t.Installation))
	err = s.db.db.View(func(tx *bolt.Tx) error {
		b, e := scope.bucket(tx, false)
		if e != nil || b == nil {
			return e
		}
		groups, e := account.bucket(tx, false)
		if e != nil {
			return e
		}
		root := conversation
		if root != "" {
			// 子会话的已有 conversation 行可直接定位所属根，不新增持久索引。
			var owner ArchivedRow
			ok, e := read(b, rowKey(Row{Source: "store", DataType: "conversation", EntityKey: conversation}), &owner)
			if e != nil {
				return e
			}
			if ok && owner.Row.RootConversationID != "" {
				root = owner.Row.RootConversationID
			}
		}
		states := map[string]sdk.GroupState{}
		known := map[string]bool{}
		c := b.Cursor()
		prefix := []byte("row/")
		for k, v := c.Seek(prefix); k != nil && bytes.HasPrefix(k, prefix); k, v = c.Next() {
			if e := ctx.Err(); e != nil {
				return e
			}
			// 先读归属信息，跳过其他会话的 Payload 字符串分配及后续业务 JSON 解析。
			var header struct {
				Row   struct{ RootConversationID string }
				Group string
			}
			if e := json.Unmarshal(v, &header); e != nil {
				return e
			}
			if root != "" && header.Row.RootConversationID != root {
				continue
			}
			if !known[header.Group] {
				var g sdk.GroupState
				_, e := read(groups, "group/"+header.Group, &g)
				if e != nil {
					return e
				}
				states[header.Group] = g
				known[header.Group] = true
			}
			g := states[header.Group]
			if !g.Visible || g.Status != "ready" || g.ConversationID != header.Row.RootConversationID {
				continue
			}
			var r ArchivedRow
			if e := decode(v, &r); e != nil {
				return e
			}
			rows = append(rows, r)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	current := !s.closed && s.state == account
	s.mu.Unlock()
	if !current {
		return nil, failure("FORBIDDEN")
	}
	return rows, nil
}
