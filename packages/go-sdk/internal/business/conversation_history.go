package business

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	sdk "github.com/aliyun/wuying-sdk-go/internal/integrate/agentim/agmessage"
	m "github.com/aliyun/wuying-sdk-go/model"
	"sort"
	"strconv"
	"time"
)

type historyAPI interface {
	ResolveVirtualGroupV1(context.Context, string, string) (*sdk.VirtualGroup, error)
	GetVirtualGroupsV1(context.Context, []string) (*sdk.VirtualGroupBatch, error)
	ReadHistoryPage(context.Context, string, uint64, int) (sdk.ReadHistoryPage, error)
}
type historySnapshot struct {
	snapshots map[uint64]*historySnapshot
	draft     *historySnapshot
	binding   m.ConversationReadBinding
	after     uint64
	rows      map[string]ArchivedRow
	chunks    map[string]map[int]Envelope
	records   int
	bytes     int
	complete  bool
}
type historyReader struct {
	gate   chan struct{}
	caches map[string]*historySnapshot
}

func (s *Service) historyClient(ctx context.Context) (historyAPI, error) {
	historyDiagnosticResolveStep(ctx, "client")
	if s.historyTransport != nil {
		return s.historyTransport, nil
	}
	return s.directoryClient(ctx)
}
func (s *Service) resolveRead(ctx context.Context, q m.ConversationReadQuery, c historyAPI) (m.ConversationReadBinding, error) {
	var out m.ConversationReadBinding
	if q.ConversationID == "" || len(q.ConversationID) > 1024 {
		return out, failure("INVALID_ARGUMENT")
	}
	controller := ""
	if q.RuntimeID != "" {
		historyDiagnosticResolveStep(ctx, "resource_list")
		t, e := s.directoryTarget(ctx, q.RuntimeID)
		if e != nil {
			return out, e
		}
		controller = t.Machine
	}
	historyDiagnosticResolveStep(ctx, "lookup")
	historyDiagnosticLookup(ctx)
	group, err := c.ResolveVirtualGroupV1(ctx, q.ConversationID, controller)
	if err != nil {
		mapped := historyGroupSyncError(ctx, "resolve", err)
		var transport *sdk.AGMessageError
		if errors.As(err, &transport) && transport.Code == sdk.CodeUnsupportedVersion {
			return out, failure("UNSUPPORTED")
		}
		return out, mapped
	}
	historyDiagnosticResolveStep(ctx, "binding")
	if group == nil {
		return out, failure("PROTOCOL_ERROR")
	}

	return s.readBinding(q, *group)
}
func (s *Service) readBinding(q m.ConversationReadQuery, g sdk.VirtualGroup) (m.ConversationReadBinding, error) {
	out := m.ConversationReadBinding{ConversationReadQuery: m.ConversationReadQuery{ConversationID: q.ConversationID}, GroupID: g.GroupID, ControllerUserID: g.ControllerUserID, MembershipGeneration: g.MembershipGeneration, JoinedAfterSeq: strconv.FormatUint(g.JoinedAfterSeq, 10), Name: g.GroupName}
	if g.GroupID == "" || g.ConversationID != q.ConversationID || g.Status != "ready" || g.ControllerUserID == "" || g.MembershipGeneration == 0 {
		return out, failure("FORBIDDEN")
	}
	s.mu.Lock()
	for _, t := range s.directory {
		if t.Machine == g.ControllerUserID {
			if out.RuntimeID != "" && out.RuntimeID != t.RuntimeID {
				out.RuntimeID = ""
				break
			}
			out.RuntimeID = t.RuntimeID
		}
	}
	s.mu.Unlock()
	if q.RuntimeID != "" && q.RuntimeID != out.RuntimeID {
		return out, failure("FORBIDDEN")
	}
	return out, nil
}
func (s *Service) ResolveConversationRead(ctx context.Context, q m.ConversationReadQuery) (m.ConversationReadBinding, error) {
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return m.ConversationReadBinding{}, e
	}
	defer cancel()
	if e = s.list(c); e != nil {
		return m.ConversationReadBinding{}, e
	}
	client, e := s.historyClient(c)
	if e != nil {
		return m.ConversationReadBinding{}, e
	}
	return s.resolveRead(c, q, client)
}
func (s *Service) verifyRead(ctx context.Context, c historyAPI, b m.ConversationReadBinding) error {
	historyDiagnosticStage(ctx, "verify", -1)
	if e := s.Check(); e != nil {
		return e
	}
	p, e := c.GetVirtualGroupsV1(ctx, []string{b.GroupID})
	if e != nil {
		return historyGroupSyncError(ctx, "verify", e)
	}
	if p == nil || len(p.Groups) != 1 {
		return failure("FORBIDDEN")
	}
	g := p.Groups[0]
	if g.GroupID != b.GroupID || g.ConversationID != b.ConversationID || g.ControllerUserID != b.ControllerUserID || g.MembershipGeneration != b.MembershipGeneration || g.Status != "ready" || strconv.FormatUint(g.JoinedAfterSeq, 10) != b.JoinedAfterSeq {
		return failure("FORBIDDEN")
	}
	if b.RuntimeID != "" {
		t, e := s.directoryTarget(ctx, b.RuntimeID)
		if e != nil || t.Machine != b.ControllerUserID {
			return failure("FORBIDDEN")
		}
	}
	return s.Check()
}

type historyCursor struct {
	Binding string
	After   uint64
	Offset  int
}

func (s *Service) ListConversationHistory(ctx context.Context, q m.ConversationHistoryQuery) (result m.Snapshot[m.ConversationHistory], finalError error) {
	var out m.Snapshot[m.ConversationHistory]
	c, cancel, e := s.Context(ctx)
	if e != nil {
		return out, e
	}
	defer cancel()
	c, diagnostic := s.beginHistoryReadDiagnostic(c, q)
	defer func() { s.finishHistoryReadDiagnostic(c, diagnostic, finalError) }()
	if e = s.list(c); e != nil {
		return out, e
	}
	api, e := s.historyClient(c)
	if e != nil {
		return out, e
	}
	binding, e := s.resolveRead(c, q.ConversationReadQuery, api)
	if e != nil {
		return out, e
	}
	historyDiagnosticBinding(c, binding)
	if q.GroupID != "" && q.GroupID != binding.GroupID {
		return out, failure("CONFLICT")
	}
	if e = s.verifyRead(c, api, binding); e != nil {
		return out, e
	}
	s.mu.Lock()
	if s.history == nil {
		s.history = &historyReader{gate: make(chan struct{}, 1), caches: map[string]*historySnapshot{}}
	}
	reader := s.history
	s.mu.Unlock()
	select {
	case reader.gate <- struct{}{}:
	case <-c.Done():
		return out, contextError(c.Err(), false)
	}
	defer func() { <-reader.gate }()
	// Resolve/verify once more after waiting for the bounded read slot.
	if e = s.verifyRead(c, api, binding); e != nil {
		delete(reader.caches, binding.GroupID)
		return out, e
	}
	b, _ := CanonicalJSON(binding)
	identity := string(b)
	offset := 0
	var cursorAfter uint64
	cache := reader.caches[binding.GroupID]
	if cache != nil {
		old, _ := CanonicalJSON(cache.binding)
		if string(old) != identity {
			delete(reader.caches, binding.GroupID)
			cache = nil
		}
	}
	if q.Cursor != "" {
		var cur historyCursor
		raw, e := base64.RawURLEncoding.DecodeString(q.Cursor)
		if e != nil || len(q.Cursor) > 4096 || decode(raw, &cur) != nil || cur.Binding != identity || cur.Offset < 0 {
			return out, failure("INVALID_ARGUMENT")
		}
		if cache == nil || !cache.complete || cur.After != cache.after && cache.snapshots[cur.After] == nil {
			return out, failure("CURSOR_EXPIRED")
		}
		offset = cur.Offset
		cursorAfter = cur.After
	}
	if cache == nil {
		if len(reader.caches) >= 4 {
			for key := range reader.caches {
				delete(reader.caches, key)
				break
			}
		}
		after, _ := strconv.ParseUint(binding.JoinedAfterSeq, 10, 64)
		cache = &historySnapshot{binding: binding, after: after, rows: map[string]ArchivedRow{}, chunks: map[string]map[int]Envelope{}}
		reader.caches[binding.GroupID] = cache
	}
	if q.Cursor == "" {
		if e = s.loadHistory(c, api, cache, reader); e != nil {
			return out, e
		}
	}
	if e = s.verifyRead(c, api, binding); e != nil {
		delete(reader.caches, binding.GroupID)
		return out, e
	}
	if q.Cursor != "" && cursorAfter != cache.after {
		cache = cache.snapshots[cursorAfter]
	}
	rows := make([]ArchivedRow, 0, len(cache.rows))
	for _, r := range cache.rows {
		rows = append(rows, r)
	}
	v, e := Project(binding.RuntimeID, rows)
	if e != nil {
		return out, e
	}
	limit := q.Limit
	if limit == 0 {
		limit = 50
	}
	if limit < 1 || limit > 100 || offset > len(v.Messages) {
		return out, failure("INVALID_ARGUMENT")
	}
	sort.SliceStable(v.Messages, func(i, j int) bool {
		if v.Messages[i].Position != v.Messages[j].Position {
			return compare(v.Messages[i].Position, v.Messages[j].Position) < 0
		}
		return v.Messages[i].MessageID < v.Messages[j].MessageID
	})
	end := min(offset+limit, len(v.Messages))
	data := m.ConversationHistory{Page: m.Page[m.Message]{Items: v.Messages[offset:end]}, Members: []m.Member{}, TurnItems: []m.Item{}, Turns: v.Turns, Activities: v.Activities, Presentations: append([]m.MessagePresentation{}, v.Presentations...)}
	for i := range v.Conversations {
		if v.Conversations[i].ConversationID == binding.ConversationID {
			data.Conversation = &v.Conversations[i]
			break
		}
	}
	data.Members = append(data.Members, v.Members[binding.ConversationID]...)
	for _, items := range v.Items {
		data.TurnItems = append(data.TurnItems, items...)
	}
	sort.Slice(data.TurnItems, func(i, j int) bool { return compare(data.TurnItems[i].Position, data.TurnItems[j].Position) < 0 })
	if end < len(v.Messages) {
		b, _ := json.Marshal(historyCursor{identity, cache.after, end})
		v := base64.RawURLEncoding.EncodeToString(b)
		data.NextCursor = &v
	}
	out.Data = data
	out.Projection = m.Projection{Phase: "ready", Coverage: "complete", ReadinessDomain: "conversation", Generation: fmt.Sprint(binding.GroupID, "/", binding.MembershipGeneration), ViewVersion: strconv.FormatUint(cache.after, 10), StatusVersion: "0"}
	return out, nil
}
func (s *Service) fillHistory(ctx context.Context, c historyAPI, cache *historySnapshot, reader *historyReader) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var target uint64
	fixed := false
	for page := 0; page < 256; page++ {
		if e := s.verifyRead(ctx, c, cache.binding); e != nil {
			delete(reader.caches, cache.binding.GroupID)
			return e
		}
		historyDiagnosticStage(ctx, "history_get", page)
		reply, e := c.ReadHistoryPage(ctx, cache.binding.GroupID, cache.after, 500)
		if e != nil {
			return historyGroupSyncError(ctx, "history_get", e)
		}
		if reply.GroupID != cache.binding.GroupID || reply.NextAfterSeq < cache.after || reply.NextAfterSeq > reply.SnapshotMaxSeq || len(reply.Records) > 500 {
			return failure("PROTOCOL_ERROR")
		}
		if !fixed {
			target = reply.SnapshotMaxSeq
			fixed = true
		}
		prior := cache.after
		for _, r := range reply.Records {
			if r.Seq != prior+1 || r.Seq > reply.NextAfterSeq {
				return failure("PROTOCOL_ERROR")
			}
			prior = r.Seq
		}
		if prior != reply.NextAfterSeq {
			return failure("PROTOCOL_ERROR")
		}
		staged := *cache
		staged.rows = map[string]ArchivedRow{}
		for k, v := range cache.rows {
			staged.rows[k] = v
		}
		staged.chunks = map[string]map[int]Envelope{}
		for k, parts := range cache.chunks {
			copy := map[int]Envelope{}
			for i, v := range parts {
				copy[i] = v
			}
			staged.chunks[k] = copy
		}
		historyDiagnosticStage(ctx, "chunk_completion", page)
		for _, r := range reply.Records {
			if r.Seq > target {
				break
			}
			staged.records++
			if staged.records > 200000 {
				return failure("SYNC_NOT_READY")
			}
			if e = staged.consume(r); e != nil {
				return e
			}
		}
		bytes := staged.bytes
		for _, v := range reader.caches {
			if v != cache {
				bytes += v.bytes
				for _, old := range v.snapshots {
					bytes += old.bytes
				}
			}
		}
		if bytes > 64*1024*1024 {
			return failure("SYNC_NOT_READY")
		}
		staged.after = min(reply.NextAfterSeq, target)
		*cache = staged
		if cache.after >= target {
			if len(cache.chunks) > 0 {
				return failure("SYNC_NOT_READY")
			}
			cache.complete = true
			return nil
		}
		if !reply.More || reply.NextAfterSeq <= prior && len(reply.Records) == 0 {
			return failure("PROTOCOL_ERROR")
		}
	}
	return failure("SYNC_NOT_READY")
}
func (h *historySnapshot) consume(r sdk.DurableMessage) error {
	var e Envelope
	if decode(r.Data, &e) != nil || e.Type != outboxType && e.Type != outboxType+".batch" && e.Type != outboxType+".chunk" {
		return nil
	}
	b := h.binding
	if e.Root != b.ConversationID || e.Machine != b.ControllerUserID || r.SenderUserID != b.ControllerUserID {
		return failure("FORBIDDEN")
	}
	if e.Type == outboxType+".chunk" {
		if e.Count < 2 || e.Count > 64 || e.Index < 0 || e.Index >= e.Count || e.Encoding != "base64" || len(e.SHA256) != 64 {
			return failure("PROTOCOL_ERROR")
		}
		part, err := base64.StdEncoding.Strict().DecodeString(e.Data)
		if err != nil || len(part) == 0 || len(part) > 18*1024 {
			return failure("PROTOCOL_ERROR")
		}
		key := e.Source + "/" + e.OutboxID + "/" + e.SHA256
		parts := h.chunks[key]
		if parts == nil {
			if len(h.chunks) >= 16 {
				return failure("SYNC_NOT_READY")
			}
			parts = map[int]Envelope{}
			h.chunks[key] = parts
		}
		if old, ok := parts[e.Index]; ok {
			a, _ := CanonicalJSON(old)
			b, _ := CanonicalJSON(e)
			if string(a) != string(b) {
				return failure("PROTOCOL_ERROR")
			}
		}
		parts[e.Index] = e
		bytes := 0
		for _, set := range h.chunks {
			for _, v := range set {
				bytes += len(v.Data)
			}
		}
		if bytes > 4*1024*1024 {
			return failure("SYNC_NOT_READY")
		}
		if len(parts) < e.Count {
			return nil
		}
		var full []byte
		for i := 0; i < e.Count; i++ {
			p, ok := parts[i]
			if !ok || p.Count != e.Count || p.Machine != e.Machine || p.Root != e.Root {
				return failure("PROTOCOL_ERROR")
			}
			b, _ := base64.StdEncoding.Strict().DecodeString(p.Data)
			full = append(full, b...)
		}
		sum := sha256.Sum256(full)
		var assembled Envelope
		if len(full) > 1000000 || hex.EncodeToString(sum[:]) != e.SHA256 || decode(full, &assembled) != nil || assembled.Type != outboxType || assembled.Root != e.Root || assembled.Machine != e.Machine || string(assembled.Row.ID) != e.OutboxID || assembled.Row.Source != e.Source {
			return failure("PROTOCOL_ERROR")
		}
		delete(h.chunks, key)
		e = assembled
	}
	rows := e.Rows
	if e.Type == outboxType {
		rows = []Row{e.Row}
	}
	if len(rows) == 0 || len(rows) > 50 {
		return failure("PROTOCOL_ERROR")
	}
	prior, source := "0", ""
	for _, row := range rows {
		id, err := uintText(row.ID)
		if err != nil || compare(id, prior) <= 0 || source != "" && source != row.Source || row.RootConversationID != b.ConversationID || row.GroupID != "" && row.GroupID != b.GroupID {
			return failure("PROTOCOL_ERROR")
		}
		p, err := payload(row)
		if err != nil {
			return err
		}
		if root := text(p["root_conversation_id"]); root != "" && root != b.ConversationID {
			return failure("FORBIDDEN")
		}
		prior = id
		source = row.Source
		key := rowKey(row)
		old, exists := h.rows[key]
		if exists && compare(string(old.Row.ID), id) > 0 {
			continue
		}
		if exists && old.Row.ID == row.ID {
			a, _ := CanonicalJSON(old.Row)
			b, _ := CanonicalJSON(row)
			if string(a) != string(b) {
				return failure("PROTOCOL_ERROR")
			}
			continue
		}
		h.bytes += len(row.Payload) - len(old.Row.Payload)
		h.rows[key] = ArchivedRow{Row: row, Group: b.GroupID}
		if len(h.rows) > 100000 {
			return failure("SYNC_NOT_READY")
		}
	}
	return nil
}

// A refresh is transactional: failed loads retain the last complete display snapshot.
func (s *Service) loadHistory(ctx context.Context, c historyAPI, owner *historySnapshot, reader *historyReader) error {
	draft := owner.draft
	if draft == nil {
		copy := *owner
		copy.complete = false
		copy.draft = nil
		copy.snapshots = nil
		draft = &copy
		owner.draft = draft
	}
	if e := s.fillHistory(ctx, c, draft, reader); e != nil {
		return e
	}
	previous := owner.snapshots
	if previous == nil {
		previous = map[uint64]*historySnapshot{}
	}
	if owner.complete && owner.after != draft.after {
		old := *owner
		old.snapshots = nil
		old.draft = nil
		previous[old.after] = &old
	}
	for len(previous) > 2 {
		var lowest uint64 = ^uint64(0)
		for k := range previous {
			if k < lowest {
				lowest = k
			}
		}
		delete(previous, lowest)
	}
	*owner = *draft
	owner.draft = nil
	owner.snapshots = previous
	return nil
}
